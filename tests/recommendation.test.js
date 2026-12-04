import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {recommend} from '../src/index.js';

const now=Date.parse('2026-03-01T00:00:00Z');
const model=(provider, capability, level, overrides={})=>({
  provider, capability, environment:'fixture', id:`synthetic-${provider}-${capability}`,
  efforts:provider==='Codex'?['minimal','high']:['low','max'],
  cost:{level,source:'synthetic cost evidence'},
  availability:{kind:'account',source:'synthetic account evidence'},verifiedOn:'2026-02-20',...overrides,
});
const targets={Codex:'fixture',Claude:'fixture'};
const catalog={targets,models:[
  model('Codex','basic','low'),model('Codex','balanced','medium'),model('Codex','strong','high'),
  model('Claude','basic','low'),model('Claude','balanced','medium'),model('Claude','strong','high'),
]};
const assessed=(task, models=catalog)=>recommend(task,{catalog:models,now});

test('paired tiers adapt to task evidence without using priority or MVP',()=>{
  const docs={title:'Fix README typo',type:'DOCUMENTATION',scope:'One sentence',priority:'P0',mvp:'REQUIRED'};
  const low=assessed(docs);
  assert.equal(low.model,'Codex');
  assert.equal(typeof low.reason,'string');
  assert.equal(low.assessment.complexity,'LOW');
  assert.equal(low.tiers.ECONOMICAL.Codex.capability,'basic');
  assert.equal(low.tiers.ECONOMICAL.Codex.effort,'minimal');
  assert.equal(low.tiers.HIGHER_ACCURACY.Claude.effort,'max');
  assert.equal(low.tiers.HIGHER_ACCURACY.Claude.capability,'balanced');
  const moderate=assessed({title:'Implement feature',scope:'One route',testRequirements:['Unit test']});
  assert.equal(moderate.assessment.complexity,'MODERATE');
  assert.equal(moderate.tiers.ECONOMICAL.Claude.capability,'balanced');
  for(const signal of ['Privacy review','Database migration','Architecture decision','Integration tests']){
    const high=assessed({...docs,acceptance_criteria:[signal]});
    assert.equal(high.assessment.complexity,'HIGH');
    assert.equal(high.tiers.ECONOMICAL.Codex.capability,'strong');
  }
  const unknown=assessed({title:'Investigate',scope:'TBD'});
  assert.equal(unknown.assessment.complexity,'UNKNOWN');
  assert.equal(unknown.tiers.ECONOMICAL.Claude.capability,'strong');
  assert.equal(assessed({title:'Review policy',type:'SECURITY_REVIEW'}).assessment.complexity,'HIGH');
  assert.equal(assessed({title:'Migration'},{targets,models:[model('Codex','basic','low')]}).tiers.ECONOMICAL.Codex.status,'NO_SUITABLE_MODEL');
});

test('catalog evidence, availability and effort fail closed independently for each provider',()=>{
  assert.equal(recommend({title:'Investigate'}).tiers.ECONOMICAL.Codex.evidence,'NO_CATALOG');
  const task={title:'Fix README typo',scope:'One line'};
  const models=[
    model('Codex','basic','low',{verifiedOn:'2025-12-01'}),
    model('Codex','balanced','medium',{availability:{kind:'documentation',source:'synthetic docs'}}),
    model('Claude','strong','high',{efforts:['minimal']}),
  ];
  assert.equal(assessed(task,{targets,models}).tiers.ECONOMICAL.Codex.status,'CONDITIONAL');
  assert.equal(assessed(task,{targets,models:[models[0]]}).tiers.ECONOMICAL.Codex.evidence,'STALE_EVIDENCE');
  assert.equal(assessed(task,{targets,models:[models[1]]}).tiers.ECONOMICAL.Claude.status,'NO_SUITABLE_MODEL');
  assert.equal(assessed(task,{targets,models}).tiers.ECONOMICAL.Claude.evidence,'INCOMPLETE_EVIDENCE');
  const verified=model('Codex','balanced','medium',{id:'synthetic-account'});
  assert.equal(assessed(task,{targets,models:[models[1],verified]}).tiers.ECONOMICAL.Codex.id,verified.id);
  assert.equal(assessed(task,{targets:{Codex:'different'},models}).tiers.ECONOMICAL.Codex.status,'NO_SUITABLE_MODEL');
  const single=model('Codex','strong','high',{efforts:['default']});
  const pair=assessed({title:'Migration'},{targets,models:[single]}).tiers;
  assert.equal(pair.ECONOMICAL.Codex.id,single.id);
  assert.equal(pair.HIGHER_ACCURACY.Codex.status,'NO_SUITABLE_MODEL');
});

test('CLI retains legacy fields and reads only bounded project context without networking',t=>{
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'recommendation-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root=path.join(base,'project');
  for(const dir of ['docs','.agent','.autopilot'])fs.mkdirSync(path.join(root,dir),{recursive:true});
  const save=(file,data)=>fs.writeFileSync(path.join(root,file),JSON.stringify(data));
  save('docs/FEATURE_REGISTRY.json',{A:{title:'Fix README typo',scope:'One line'},B:{title:'Migration',status:'BLOCKED'}});
  save('.agent/state.json',{active_task:'B'});
  save('.autopilot/config.json',{model_catalog:{...catalog,models:catalog.models.map(entry=>({...entry,verifiedOn:new Date().toISOString().slice(0,10)}))}});
  save('docs/unrelated.json','x'.repeat(10000));
  const preload=path.join(base,'measure.mjs');
  fs.writeFileSync(preload,`
    import fs from 'node:fs';
    import path from 'node:path';
    import net from 'node:net';
    const read=fs.readFileSync, root=process.env.MEASURE_ROOT;
    const reads=[];
    fs.readFileSync=function(file,...args){
      const result=read.call(this,file,...args);
      if(typeof file==='string' && file.startsWith(root+path.sep)){
        reads.push([path.relative(root,file).split(path.sep).join('/'),Buffer.byteLength(result)]);
      }
      return result;
    };
    const refuse=()=>{throw new Error('unexpected network request');};
    globalThis.fetch=refuse;
    net.Socket.prototype.connect=refuse;
    process.on('exit',()=>fs.writeFileSync(process.env.MEASURE_OUTPUT,JSON.stringify(reads)));
  `);
  const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
  const instrumented=['--import',pathToFileURL(preload).href,cli];
  const output=path.join(base,'reads.json');
  for(const [command,args,count] of [['recommend',['--task-id','A'],2],['next',[],4]]){
    const env={...process.env,AUTOPILOT_CONFIG_HOME:path.join(base,'home'),MEASURE_ROOT:root,MEASURE_OUTPUT:output};
    delete env.AUTOPILOT_MODEL_CATALOG;
    delete env.AUTOPILOT_SELECTION;
    const bytes=execFileSync(process.execPath,[...instrumented,command,'--project',root,'--json',...args],{env});
    const reads=JSON.parse(fs.readFileSync(output,'utf8'));
    assert.equal(reads.length,count);
    assert.ok(reads.every(([name])=>['docs/FEATURE_REGISTRY.json','.agent/state.json','.autopilot/config.json'].includes(name)));
    const result=JSON.parse(bytes), advice=command==='next'?result.recommendation:result;
    assert.equal(result.task.id,'A');
    assert.equal(advice.model,'Codex');
    assert.equal(typeof advice.reason,'string');
    assert.equal(advice.tiers.ECONOMICAL.Codex.status,'VERIFIED');
    const human=execFileSync(process.execPath,[...instrumented,command,'--project',root,...args],{env});
    assert.match(human.toString(),/ECONOMICAL[\s\S]*HIGHER_ACCURACY/);
    t.diagnostic(`${command}: ${reads.length} reads, ${reads.reduce((sum,[,n])=>sum+n,0)} read bytes, ${bytes.length} JSON output bytes, ${human.length} text output bytes`);
  }
});
