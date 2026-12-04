import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {apply,rollback,PACKAGE} from '../src/project.js';
import {selectNext} from '../src/registry.js';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'priority-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  apply(root,{init:true});
  const file=path.join(root,'docs/FEATURE_REGISTRY.json');
  return {root,file,save:data=>fs.writeFileSync(file,JSON.stringify(data)),
    config:selection=>fs.writeFileSync(path.join(root,'.autopilot/config.json'),JSON.stringify({selection}))};
}
test('legacy order, opt-in ranks, ties and eligible active work',t=>{
  const f=fixture(t);
  f.save([{id:'A',priority:'future'},{id:'B',priority:'P0'},{id:'C',priority:'P0'}]);
  assert.equal(selectNext(f.root).task.priority,'UNCLASSIFIED');
  f.config({mode:'priority'});
  assert.equal(selectNext(f.root).task.id,'B');
  fs.writeFileSync(path.join(f.root,'.agent/state.json'),'{"active_task":"C"}');
  assert.equal(selectNext(f.root).task.id,'C');
});
test('MVP follows transitive prerequisites and explicit project restrictions',t=>{
  const f=fixture(t);
  const records=[{id:'D',priority:'P0',mvp:'POST_MVP'},{id:'A',mvp:'REQUIRED',dependencies:['B']},{id:'B',dependencies:['C']},{id:'C'}];
  f.save(records);f.config({mode:'mvp-first'});
  assert.equal(selectNext(f.root).task.id,'C');
  f.config({mode:'mvp-first',allowedIds:['A','B']});
  assert.match(selectNext(f.root).problem,/scope/);
  f.config({mode:'mvp-first'});
  for(const [changes,reason] of [[{dependencies:['A']},/cycle/],[{dependencies:['X']},/missing/],[{status:'BLOCKED'},/blocked/],[{mvp:'POST_MVP'},/scope/]]) {
    f.save([...records.slice(0,3),{id:'C',...changes}]);
    assert.match(selectNext(f.root).problem,reason);
  }
  f.save([records[0]]);assert.equal(selectNext(f.root).task,null);
});
test('split-root CLI migration preserves raw array, bytes and user edits',t=>{
  const f=fixture(t),source=fs.mkdtempSync(path.join(os.tmpdir(),'source-'));
  t.after(()=>fs.rmSync(source,{recursive:true,force:true}));
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('../bin/autopilot.js',import.meta.url)), 'update','--project',source,'--state-dir',f.root,'--json',...args]));
  const bytes='[ { "id":"A", "priority":"HIGH", "history":[1], "extra":true } ]\r\n';
  fs.writeFileSync(f.file,bytes);
  cli();assert.equal(fs.readFileSync(f.file,'utf8'),bytes);
  const snapshot=()=>fs.readdirSync(f.root,{recursive:true}).sort().map(p=>[p,fs.statSync(path.join(f.root,p)).mtimeMs]);
  const before=snapshot();
  assert.deepEqual(cli('--migrate-priorities','--dry-run').migration.affected,[{id:'A',missing:['mvp']}]);
  assert.deepEqual(snapshot(),before);
  cli('--migrate-priorities');
  const after=snapshot(), migrated=fs.readFileSync(f.file,'utf8');
  assert.deepEqual(JSON.parse(migrated),[{...JSON.parse(bytes)[0],mvp:'UNCLASSIFIED'}]);
  cli('--migrate-priorities');assert.deepEqual(snapshot(),after);
  fs.appendFileSync(f.file,' ');assert.throws(()=>rollback(f.root),/user changed/);
  fs.writeFileSync(f.file,migrated);rollback(f.root);assert.equal(fs.readFileSync(f.file,'utf8'),bytes);
  assert.deepEqual(fs.readdirSync(source),[]);
});
test('migration refuses ambiguous or unsupported data before mutation',t=>{
  const f=fixture(t);
  for(const data of [[{id:'A',priority:'future'}],[{id:'A',mvp:null}],[{id:'A',feature_id:'B'}],[{id:'A'},{id:'A'}],{features:{A:{}}},{schema_version:99,features:[]},{schemaVersion:'future',features:[]}]) {
    f.save(data);const plan=apply(f.root,{migratePriorities:true,dryRun:true});
    assert.ok(plan.migration.ambiguities.length);
    assert.throws(()=>apply(f.root,{migratePriorities:true}),/refused/);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file)),data);
  }
});
test('explicit migration still synchronizes a pending managed update',t=>{
  const f=fixture(t);
  f.save([{id:'A',priority:'UNCLASSIFIED',mvp:'UNCLASSIFIED'}]);
  const manifest=path.join(f.root,'.autopilot/install.json');
  fs.writeFileSync(manifest,JSON.stringify({...JSON.parse(fs.readFileSync(manifest)),packageVersion:'2.0.0'}));
  const result=apply(f.root,{migratePriorities:true});
  assert.equal(result.changed,true);
  assert.deepEqual(result.migration.affected,[]);
  assert.equal(JSON.parse(fs.readFileSync(manifest)).packageVersion,PACKAGE.version);
});
test('invalid selection scope fails explicitly',t=>{
  const f=fixture(t);
  f.save([{id:'A',status:'NOT_STARTED'}]);
  f.config({mode:'priority',allowedIds:'A'});
  assert.match(selectNext(f.root).problem,/invalid allowed task IDs/);
});
test('model advice must preserve legacy active exclusion and configured milestone boundaries',t=>{
  const f=fixture(t);
  fs.writeFileSync(path.join(f.root,'.agent/state.json'),' {"active_task":"A"}');
  f.save({features:{A:{status:'READY',priority:'HIGH',mvp:'REQUIRED',milestone:'one'},
    B:{status:'READY',priority:'LOW',mvp:'REQUIRED',milestone:'one'},
    C:{status:'BLOCKED',priority:'CRITICAL',milestone:'one'},
    D:{status:'READY',priority:'CRITICAL',dependencies:['C'],milestone:'two'}}});
  assert.equal(selectNext(f.root).task.id,'B');
  for(const mode of ['priority','mvp-first']){
    f.config({mode,milestone:'one'});
    assert.equal(selectNext(f.root).task.id,'A');
    f.config({mode,milestone:'one',allowedIds:['B','D']});
    assert.equal(selectNext(f.root).task.id,'B');
  }
});
