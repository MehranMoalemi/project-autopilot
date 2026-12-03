import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {apply,rollback,plan,inspect,sha,PACKAGE} from '../src/project.js';
import {findRegistry,selectNext,recommend,status,milestonePlan,milestoneApply} from '../src/registry.js';
import {report} from '../src/report.js';

const temp=(t)=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-npm-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const write=(root,rel,data)=>{const p=path.join(root,rel);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,typeof data==='string'?data:JSON.stringify(data,null,2));};
const read=(root,rel)=>fs.readFileSync(path.join(root,rel),'utf8');
function legacy(t) {const root=temp(t);
  write(root,'AGENTS.md','# user-owned old v2.4 rules\n');
  write(root,'docs/PROJECT_SPECIFICATION.md','# Spec\n## UI\n<script>alert(9)</script>\n');
  write(root,'docs/FEATURE_REGISTRY.json',{schema_version:'2.4',features:[
    {id:'F-001',title:'Visual Design Direction',status:'VERIFIED',evidence:['UI screenshots']},
    {id:'F-002',title:'Implement API integration',status:'NOT_STARTED',priority:'HIGH',dependencies:['F-001']},
    {id:'F-003',title:'Blocked private task',status:'BLOCKED'},
  ]});
  write(root,'docs/bugs/BUG_REGISTRY.json',{bugs:[{id:'B-001',title:'Missing error',status:'OPEN'}]});
  write(root,'.agent/state.json',{active_task:null,phase:'1'});
  write(root,'docs/intake/ORIGINAL_PROJECT_PROMPT.md','Some user data with private content');
  write(root,'docs/progress/PROMPT_REPORTS/REPORT_001.md','# Report\n- pytest 3 PASS\n- E2E NOT_RUN\nAPI_KEY=private_value_secret\n');
  write(root,'docs/decisions/ADR-001.md','# Decision\nImportant design tradeoff');
  write(root,'workspace-dirty.tsx','uncommitted source code');
  return root;
}

test('new project init creates canonical skeleton + management and validates',t=>{
  const root=temp(t);const r=apply(root,{init:true});assert.equal(r.changed,true);
  assert.ok(fs.existsSync(path.join(root,'docs/FEATURE_REGISTRY.json')));
  assert.equal(inspect(root).status,'PASS');
  assert.equal(JSON.parse(read(root,'docs/FEATURE_REGISTRY.json')).features.length,0);
  assert.match(read(root,'AGENTS.md'),/continue/);
});
test('init rejects existing legacy project; update safely adopts',t=>{
  const root=legacy(t);assert.throws(()=>apply(root,{init:true}),/Existing project detected/);
  const before=Object.fromEntries(['AGENTS.md','docs/PROJECT_SPECIFICATION.md','docs/FEATURE_REGISTRY.json','.agent/state.json','docs/intake/ORIGINAL_PROJECT_PROMPT.md','workspace-dirty.tsx'].map(p=>[p,sha(read(root,p))]));
  const dry=apply(root,{dryRun:true});assert.equal(dry.mode,'legacy');assert.equal(fs.existsSync(path.join(root,'.autopilot/install.json')),false);
  const applied=apply(root);assert.equal(applied.changed,true);assert.equal(inspect(root).status,'PASS');
  for(const [rel,hash] of Object.entries(before))if(rel!=='AGENTS.md')assert.equal(sha(read(root,rel)),hash,rel);
  assert.ok(read(root,'AGENTS.md').startsWith('# user-owned old v2.4 rules\n'));
  assert.equal(read(root,'workspace-dirty.tsx'),'uncommitted source code');
});
test('repeating update is idempotent and maintains manifest hash',t=>{
  const root=legacy(t);apply(root);const before=read(root,'.autopilot/install.json');
  assert.equal(apply(root).changed,false);assert.equal(read(root,'.autopilot/install.json'),before);
});
test('rollback restores original AGENTS exactly and canonical unaffected',t=>{
  const root=legacy(t);const original=read(root,'AGENTS.md');apply(root);
  const r=rollback(root);assert.equal(r.changed,true);
  assert.equal(read(root,'AGENTS.md'),original);assert.equal(fs.existsSync(path.join(root,'.autopilot/POLICY.md')),false);
  assert.equal(fs.existsSync(path.join(root,'.autopilot/install.json')),false);
  assert.equal(read(root,'workspace-dirty.tsx'),'uncommitted source code');
});
test('rollback refuses customized managed policy',t=>{
  const root=legacy(t);apply(root);write(root,'.autopilot/POLICY.md','new user custom policy');
  assert.throws(()=>rollback(root),/Rollback blocked/);
  assert.equal(read(root,'.autopilot/POLICY.md'),'new user custom policy');
});
test('update refuses customized AGENTS managed block',t=>{
  const root=legacy(t);apply(root);fs.appendFileSync(path.join(root,'AGENTS.md'),'\nUSER APPENDED NOTE\n');
  assert.equal(apply(root).changed,false);
  let agent=read(root,'AGENTS.md').replace('Project Autopilot npm — managed agent integration','User changed managed marker body');
  write(root,'AGENTS.md',agent);assert.throws(()=>apply(root),/managed block modified/);
});
test('adoption aborts if .autopilot policy already exists unmanaged',t=>{
  const root=legacy(t);write(root,'.autopilot/POLICY.md','custom policy');assert.throws(()=>apply(root),/Existing unmanaged/);
});
test('legacy map registry readable while milestone writes prohibited',t=>{
  const root=legacy(t);write(root,'docs/FEATURE_REGISTRY.json',{F_OLD:{title:'legacy',status:'READY'}});
  assert.equal(findRegistry(root).shape,'map:root');assert.equal(selectNext(root).task.id,'F_OLD');
  assert.throws(()=>milestonePlan(root,{milestone:'release-1'}),/unsupported/);
});
test('next selects eligible task and minimal model recommendation',t=>{
  const root=legacy(t);const n=selectNext(root);assert.equal(n.task.id,'F-002');assert.equal(recommend(n.task).model,'Codex');
  assert.equal(recommend({title:'Visual Design Direction',type:'design direction',description:''}).model,'Claude');
  assert.equal(status(root).features,3);
});
test('milestone plan uses new ID, only writes when explicitly applied, idempotent',t=>{
  const root=legacy(t);const original=read(root,'docs/FEATURE_REGISTRY.json');
  const p=milestoneApply(root,{milestone:'beta-1',evidence:'Known query hotspot'},{});
  assert.equal(p.tasks.length,2);assert.equal(read(root,'docs/FEATURE_REGISTRY.json'),original);
  assert.deepEqual(p.tasks.map(x=>x.id),['F-004','F-005']);
  assert.deepEqual(p.tasks[1].dependencies,['F-004']);
  assert.equal(milestoneApply(root,{milestone:'beta-1',evidence:'Known query hotspot'},{dryRun:false}).status,'applied');
  assert.equal(milestoneApply(root,{milestone:'beta-1'},{dryRun:false}).status,'already-scheduled');
  assert.equal(JSON.parse(read(root,'docs/FEATURE_REGISTRY.json')).features[0].id,'F-001');
});
test('milestone mismatched schema fails closed with no writing',t=>{
  const root=legacy(t);write(root,'docs/FEATURE_REGISTRY.json',{fields:'custom-object-schema'});
  const before=read(root,'docs/FEATURE_REGISTRY.json');
  assert.throws(()=>milestoneApply(root,{milestone:'beta-1'},{dryRun:false}),/unsupported/);
  assert.equal(read(root,'docs/FEATURE_REGISTRY.json'),before);
});
test('visual report outputs accessible pages, independent design system, sanitized input',t=>{
  const root=legacy(t);const source=read(root,'docs/PROJECT_SPECIFICATION.md');
  const output=report(root);assert.ok(output.changed>=12);
  const dest='docs/visual-report';
  for(const p of ['overview','specification','features','roadmap','releases','bugs','quality','architecture','decisions','history','sources'])assert.ok(fs.existsSync(path.join(root,dest,'pages',p+'.html')));
  const index=read(root,`${dest}/pages/specification.html`);
  assert.ok(!index.includes('<script>alert(9)</script>'));
  assert.match(index,/&lt;script&gt;alert\(9\)&lt;\/script&gt;/);
  assert.match(read(root,`${dest}/assets/report.css`),/prefers-reduced-motion/);
  assert.match(read(root,`${dest}/design-system/index.html`),/Design System/);
  assert.equal(source,read(root,'docs/PROJECT_SPECIFICATION.md'));
  assert.ok(!read(root,`${dest}/pages/history.html`).includes('private_value_secret'));
  assert.equal(read(root,`${dest}/pages/overview.html`).includes('cdnjs.cloudflare.com'),false);
});
test('visual report reuses unchanged outputs; source edits update affected pages',t=>{
  const root=legacy(t);report(root);const second=report(root);assert.equal(second.changed,0);
  write(root,'docs/FEATURE_REGISTRY.json',{features:[]});const third=report(root);
  assert.ok(third.changed>0);assert.ok(third.unchanged>0);
});
test('symlinked AGENTS rejected; refuses writing outside project',t=>{
  const root=temp(t),other=temp(t);write(other,'AGENTS.md','external');
  fs.symlinkSync(path.join(other,'AGENTS.md'),path.join(root,'AGENTS.md'));
  assert.throws(()=>apply(root),/Symlink not supported/);
  assert.equal(read(other,'AGENTS.md'),'external');
});
test('rollback after new init removes added skeleton and bridge',t=>{
  const root=temp(t);apply(root,{init:true});rollback(root);
  assert.equal(fs.existsSync(path.join(root,'docs/PROJECT_SPECIFICATION.md')),false);
  assert.equal(fs.existsSync(path.join(root,'AGENTS.md')),false);
});
test('rollback without installation leaves project filesystem untouched',t=>{
  const root=temp(t);
  assert.throws(()=>rollback(root),/No managed update/);
  assert.equal(fs.existsSync(path.join(root,'.autopilot')),false);
});
test('dry-run does not touch filesystem at all',t=>{
  const root=legacy(t);const prior=fs.readdirSync(root).sort().join(',');
  apply(root,{dryRun:true});assert.equal(fs.readdirSync(root).sort().join(','),prior);
});
test('visual report refuses symlinked destination folder to outside',t=>{
  const root=legacy(t),other=temp(t);fs.symlinkSync(other,path.join(root,'docs/visual-report'),'dir');
  assert.throws(()=>report(root),/Symlink not supported/);
  assert.equal(fs.readdirSync(other).length,0);
});
test('incomplete manifest is refused rather than overwriting unknown managed content',t=>{
  const root=legacy(t);apply(root);write(root,'.autopilot/install.json',{schemaVersion:1,packageVersion:PACKAGE.version});
  assert.throws(()=>apply(root),/Incomplete v3 managed manifest/);
});
test('future manifest schema is refused safely',t=>{
  const root=legacy(t);apply(root);const manifest=JSON.parse(read(root,'.autopilot/install.json'));
  write(root,'.autopilot/install.json',{...manifest,schemaVersion:9});
  assert.throws(()=>apply(root),/newer schema/);
});
test('rollback after unrelated AGENTS edit preserves user content outside managed block',t=>{
  const root=legacy(t);apply(root);fs.appendFileSync(path.join(root,'AGENTS.md'),'\n# Later user policy\n');
  rollback(root);const text=read(root,'AGENTS.md');
  assert.match(text,/# Later user policy/);
  assert.ok(!text.includes('PROJECT_AUTOPILOT_NPM_V3_START'));
});
test('version-only package upgrade records journal and can rollback manifest',t=>{
  const root=legacy(t);apply(root);const meta=JSON.parse(read(root,'.autopilot/install.json'));
  write(root,'.autopilot/install.json',{...meta,packageVersion:'3.0.0-beta.0'});
  const updated=apply(root);assert.equal(updated.changed,true);assert.deepEqual(updated.operations,[]);
  assert.equal(JSON.parse(read(root,'.autopilot/install.json')).packageVersion,PACKAGE.version);
  rollback(root);assert.equal(JSON.parse(read(root,'.autopilot/install.json')).packageVersion,'3.0.0-beta.0');
});
test('malformed managed markers produce clear refusal',t=>{
  const root=legacy(t);write(root,'AGENTS.md','# original\n<!-- PROJECT_AUTOPILOT_NPM_V3_START -->\ntruncated');
  assert.throws(()=>apply(root),/Malformed or duplicated/);
});
test('all generated internal page, stylesheet and script links resolve to files',t=>{
  const root=legacy(t);report(root);
  const base=path.join(root,'docs/visual-report');
  const htmlFiles=fs.readdirSync(path.join(base,'pages')).map(x=>path.join(base,'pages',x));
  htmlFiles.push(path.join(base,'design-system/index.html'));
  for(const file of htmlFiles){
    const text=fs.readFileSync(file,'utf8');
    for (const match of text.matchAll(/(?:href|src)="(\.{1,2}\/[^"#?]+)"/g)) {
      const target=path.resolve(path.dirname(file),match[1]);
      assert.equal(fs.existsSync(target),true,`broken ${match[1]} in ${file}`);
    }
  }
});
