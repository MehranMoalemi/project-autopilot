import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {taskTransition} from '../src/task-transition.js';
import {sha} from '../src/project.js';
import {acquireOperationLock} from '../src/operation-lock.js';
function fixture(t,raw) {
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'task-transition-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const save=(rel,value)=>{const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));};
 const task={id:'A',title:'Synthetic task',status:'NOT_STARTED',priority:'P1',mvp:'REQUIRED',acceptance_criteria:['Synthetic criterion'],custom:{kept:true}};
 save('docs/FEATURE_REGISTRY.json',raw??{schema_version:3,features:[task,{id:'B',status:'DONE',custom:123}],unknown:{keep:true}});save('.agent/state.json',{active_task:null,custom:123});
 const file=path.join(root,'docs/FEATURE_REGISTRY.json'),checkpoint=path.join(root,'.agent/state.json'),evidenceFile=path.join(root,'evidence.json');
 const evidence=(to='DONE',overrides={})=>{const e={schema:1,taskId:'A',from:'NOT_STARTED',to,registryHash:sha(fs.readFileSync(file)),provenance:'Synthetic human review',verification:'human-reviewed',approval:{approved:true,by:'Synthetic reviewer'},verifiedOn:new Date().toISOString(),commit:'a'.repeat(40),pr:'https://github.com/synthetic/project/pull/1',ci:{result:'PASS',source:'Synthetic CI'},acceptance:[{criterion:'Synthetic criterion',result:'PASS',source:'Synthetic test'}],...overrides};save('evidence.json',e);return e;};evidence();
 return {root,file,checkpoint,evidenceFile,evidence,save,run:options=>taskTransition(root,{id:'A',to:'DONE',evidenceFile,...options})};
}
test('historical DONE preserves unrelated records, classifications and checkpoint; preview and undo preserve exact bytes',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file),checkpoint=fs.readFileSync(f.checkpoint),mtime=fs.statSync(f.file).mtimeMs;
 assert.equal(f.run({dryRun:true}).executed,false);assert.equal(fs.statSync(f.file).mtimeMs,mtime);assert.ok(!fs.existsSync(path.join(f.root,'.autopilot')));
 f.run();const r=JSON.parse(fs.readFileSync(f.file));assert.equal(r.features[0].status,'DONE');assert.equal(r.features[0].priority,'P1');assert.equal(r.features[1].custom,123);assert.deepEqual(r.unknown,{keep:true});assert.deepEqual(fs.readFileSync(f.checkpoint),checkpoint);
 assert.equal(r.features[0].lifecycle_history[0].remoteVerified,false);assert.throws(()=>f.run());
 f.run({undo:true});assert.deepEqual(fs.readFileSync(f.file),before);assert.deepEqual(fs.readFileSync(f.checkpoint),checkpoint);
});
test('start and complete active task, and reject conflicting checkpoint',t=>{
 const f=fixture(t);f.evidence('IN_PROGRESS');f.run({to:'IN_PROGRESS'});assert.equal(JSON.parse(fs.readFileSync(f.checkpoint)).active_task,'A');
 f.evidence('DONE',{from:'IN_PROGRESS'});f.run();assert.equal(JSON.parse(fs.readFileSync(f.checkpoint)).active_task,null);
 f.run({undo:true});assert.equal(JSON.parse(fs.readFileSync(f.checkpoint)).active_task,'A');
 f.save('.agent/state.json',{active_task:'B'});f.evidence('DONE',{from:'IN_PROGRESS'});assert.throws(()=>f.run(),/Stale/);
});
test('false, insufficient, stale, conflicting and duplicate evidence never writes',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file);
 for(const overrides of [{taskId:'B'},{registryHash:'0'.repeat(64)},{approval:{approved:false}},{verifiedOn:'2000-01-01'},{acceptance:[]},{ci:{result:'FAIL'}},{commit:'text'}]) {f.evidence('DONE',overrides);assert.throws(()=>f.run());assert.deepEqual(fs.readFileSync(f.file),before);}
 f.evidence();assert.throws(()=>f.run({to:'UNKNOWN'}));assert.throws(()=>f.run({id:'MISSING'}));
});
test('lock, interrupted checkpoint replacement, pending blocking and conflict-aware undo',t=>{
 const f=fixture(t);f.evidence('IN_PROGRESS');const unlock=acquireOperationLock(f.root,'test');assert.throws(()=>f.run({to:'IN_PROGRESS'}),/lock/);unlock();
 const rename=fs.renameSync;fs.renameSync=function(from,to){if(to===f.checkpoint)throw new Error('injected interruption');return rename(from,to);};
 try{assert.throws(()=>f.run({to:'IN_PROGRESS'}),/injected/);}finally{fs.renameSync=rename;}
 assert.throws(()=>acquireOperationLock(f.root,'update'),/Pending/);assert.throws(()=>f.run(),/Pending/);
 fs.appendFileSync(f.checkpoint,' ');assert.throws(()=>f.run({undo:true}),/conflict/);
});
test('partial write recovery restores both original files without overwriting user edits',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file),check=fs.readFileSync(f.checkpoint);f.evidence('IN_PROGRESS');
 const rename=fs.renameSync;fs.renameSync=function(from,to){if(to===f.checkpoint)throw new Error('interrupted');return rename(from,to);};
 try{assert.throws(()=>f.run({to:'IN_PROGRESS'}));}finally{fs.renameSync=rename;}
 f.run({undo:true});assert.deepEqual(fs.readFileSync(f.file),before);assert.deepEqual(fs.readFileSync(f.checkpoint),check);
});
test('raw arrays supported; maps, symlinks, traversal and user edits rejected',t=>{
 const f=fixture(t,[{id:'A',status:'READY',priority:'HIGH',acceptance_criteria:['Synthetic criterion']}]);f.evidence('DONE',{from:'READY'});f.run();fs.appendFileSync(f.file,' ');assert.throws(()=>f.run({undo:true}),/conflict/);
 const map=fixture(t,{features:{A:{status:'READY'}}});assert.throws(()=>map.run(),/read-only/);
 const linked=fixture(t);fs.renameSync(linked.evidenceFile,linked.evidenceFile+'.real');fs.symlinkSync(linked.evidenceFile+'.real',linked.evidenceFile);assert.throws(()=>linked.run(),/Symlink/);assert.throws(()=>linked.run({evidenceFile:path.join(linked.root,'..','x.json')}));
});
test('concurrent checkpoint edits are retained with pending recovery; project scope is respected',t=>{
 const f=fixture(t);f.evidence('IN_PROGRESS');f.save('.autopilot/config.json',{selection:{mode:'priority',allowedIds:['B']}});assert.throws(()=>f.run({to:'IN_PROGRESS'}),/scope/);f.save('.autopilot/config.json',{});
 const rename=fs.renameSync;fs.renameSync=function(from,to){const out=rename(from,to);if(to===f.file)fs.appendFileSync(f.checkpoint,' ');return out;};
 try{assert.throws(()=>f.run({to:'IN_PROGRESS'}),/Concurrent/);}finally{fs.renameSync=rename;}
 assert.throws(()=>f.run({undo:true}),/conflict/);
});
test('single-task replacement preserves all bytes outside the selected object',t=>{
 const f=fixture(t);const original=fs.readFileSync(f.file,'utf8'),tail=original.slice(original.indexOf(',{"id":"B"'));
 f.run();const actual=fs.readFileSync(f.file,'utf8');assert.ok(actual.endsWith(tail));
});
test('synthetic historical Phase 7 reconciliation leaves the lifecycle task eligible',async t=>{
 const {selectNext}=await import('../src/registry.js');const f=fixture(t);
 const tasks=[4,5,6].map(n=>({id:`F-00${n}`,title:'Synthetic',status:'NOT_STARTED',priority:'P1',mvp:'REQUIRED',acceptance_criteria:['Synthetic criterion']}));
 f.save('docs/FEATURE_REGISTRY.json',{features:tasks});
 for(const id of ['F-004','F-005']){f.evidence('DONE',{taskId:id});f.run({id});}
 assert.equal(selectNext(f.root).task.id,'F-006');
 const other=fixture(t);fs.mkdirSync(path.join(other.root,'.autopilot/backups'),{recursive:true});fs.copyFileSync(path.join(f.root,'.autopilot/backups/task-transition.json'),path.join(other.root,'.autopilot/backups/task-transition.json'));assert.throws(()=>other.run({undo:true}),/journal/);
});
