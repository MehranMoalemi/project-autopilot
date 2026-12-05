import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {registryAdd} from '../src/registry-add.js';
import {acquireOperationLock} from '../src/operation-lock.js';
import {sha} from '../src/project.js';
function fixture(t,raw=[]) {
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registry-add-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'docs'));fs.mkdirSync(path.join(root,'.autopilot'));
 const file=path.join(root,'docs/FEATURE_REGISTRY.json'),from=path.join(root,'input.json');
 fs.writeFileSync(file,JSON.stringify(raw));
 const entry={id:'X-1',title:'Synthetic task',status:'NOT_STARTED',priority:'P1',mvp:'REQUIRED',dependencies:[],custom:{retained:true}};
 const save=entries=>fs.writeFileSync(from,JSON.stringify(entries));save([entry]);return {root,file,from,entry,save};
}
test('add preserves arrays, wrappers and original bytes on undo; preview writes nothing',t=>{
 for(const raw of [[],{schema_version:3,features:[],custom:{kept:true}}]) {
 const f=fixture(t,raw),before=fs.readFileSync(f.file),listing=fs.readdirSync(path.join(f.root,'.autopilot'));
 assert.equal(registryAdd(f.root,{from:f.from,dryRun:true}).executed,false);
 assert.deepEqual(fs.readdirSync(path.join(f.root,'.autopilot')),listing);assert.deepEqual(fs.readFileSync(f.file),before);
 registryAdd(f.root,{from:f.from});assert.throws(()=>registryAdd(f.root,{from:f.from}),/duplicate/);
 const result=JSON.parse(fs.readFileSync(f.file));assert.deepEqual((Array.isArray(result)?result:result.features)[0],f.entry);
 if(!Array.isArray(result))assert.deepEqual(result.custom,raw.custom);
 registryAdd(f.root,{undo:true});assert.deepEqual(fs.readFileSync(f.file),before);
 }
});

function baselineFixture(t) {
 const f=fixture(t);
 const checkpoint=path.join(f.root,'.agent','state.json');
 fs.mkdirSync(path.dirname(checkpoint));
 fs.writeFileSync(checkpoint,'{"active_task":null}\n');
 const registryBytes=fs.readFileSync(f.file);
 const checkpointBytes=fs.readFileSync(checkpoint);
 return {...f,checkpoint,registryBytes,checkpointBytes,options:{
   from:f.from,expectRegistrySha256:sha(registryBytes),expectCheckpointSha256:sha(checkpointBytes),
 }};
}
function assertNoRegistrationWrites(f) {
 assert.deepEqual(fs.readdirSync(path.join(f.root,'.autopilot')),[]);
 assert.equal(fs.readdirSync(path.dirname(f.file)).length,1);
}
test('guarded preview is read-only and matching guards preserve journal, backup and undo',t=>{
 const f=baselineFixture(t);
 const options={...f.options,expectRegistrySha256:f.options.expectRegistrySha256.toUpperCase()};
 assert.equal(registryAdd(f.root,{...options,dryRun:true}).status,'preview');
 assertNoRegistrationWrites(f);
 assert.deepEqual(fs.readFileSync(f.file),f.registryBytes);
 assert.deepEqual(fs.readFileSync(f.checkpoint),f.checkpointBytes);
 assert.equal(registryAdd(f.root,options).status,'added');
 const journal=JSON.parse(fs.readFileSync(path.join(f.root,'.autopilot/backups/registry-add.json')));
 assert.equal(journal.status,'complete');
 assert.deepEqual(Buffer.from(journal.before,'base64'),f.registryBytes);
 assert.equal(journal.afterHash,sha(fs.readFileSync(f.file)));
 assert.deepEqual(fs.readFileSync(f.checkpoint),f.checkpointBytes);
 registryAdd(f.root,{undo:true});
 assert.deepEqual(fs.readFileSync(f.file),f.registryBytes);
});
test('byte-only Registry or checkpoint changes reject both preview and execution',t=>{
 for(const [field,label] of [['file','Registry'],['checkpoint','checkpoint']]){
   const f=baselineFixture(t);
   fs.appendFileSync(f[field],' ');
   const before=[fs.readFileSync(f.file),fs.readFileSync(f.checkpoint)];
   for(const dryRun of [true,false]){
     assert.throws(()=>registryAdd(f.root,{...f.options,dryRun}),new RegExp(`Stale Registry baseline: ${label}`));
     assertNoRegistrationWrites(f);
     assert.deepEqual([fs.readFileSync(f.file),fs.readFileSync(f.checkpoint)],before);
   }
 }
});
test('both guards detect changes at lock acquisition without overwriting concurrent bytes',t=>{
 for(const [field,label] of [['file','Registry'],['checkpoint','checkpoint']]){
   const f=baselineFixture(t);
   assert.equal(registryAdd(f.root,{...f.options,dryRun:true}).status,'preview');
   const write=fs.writeFileSync;
   const lock=path.join(f.root,'.autopilot','.update.lock');
   let changed=false;
   const modified=field==='file'?'[ ]':'{"active_task":"another-task"}';
   fs.writeFileSync=(target,...args)=>{
     // Simulate a cooperating writer that completed immediately before our lock.
     if(target===lock){write(f[field],modified);changed=true;}
     return write(target,...args);
   };
   try {
     assert.throws(()=>registryAdd(f.root,f.options),new RegExp(`Stale Registry baseline: ${label}`));
   } finally {fs.writeFileSync=write;}
   assert.equal(changed,true);
   assert.equal(fs.readFileSync(f[field],'utf8'),modified);
   const untouched=field==='file'?f.checkpoint:f.file;
   assert.deepEqual(fs.readFileSync(untouched),field==='file'?f.checkpointBytes:f.registryBytes);
   assertNoRegistrationWrites(f);
 }
});
test('malformed guards, guarded undo and a missing checkpoint fail safely',t=>{
 const f=baselineFixture(t);
 for(const field of ['expectRegistrySha256','expectCheckpointSha256']){
   for(const invalid of ['',null,'g'.repeat(64),'a'.repeat(63),'a'.repeat(64)+'\n']){
     assert.throws(()=>registryAdd(f.root,{...f.options,[field]:invalid}),/64 hexadecimal/);
   }
 }
 assert.throws(()=>registryAdd(f.root,{...f.options,undo:true}),/only for registry add/);
 fs.unlinkSync(f.checkpoint);
 fs.mkdirSync(f.checkpoint);
 assert.throws(()=>registryAdd(f.root,f.options),/checkpoint.*regular file/);
 fs.rmdirSync(f.checkpoint);
 assert.throws(()=>registryAdd(f.root,f.options),/checkpoint.*regular file/);
 assertNoRegistrationWrites(f);
 // A Registry-only guard does not require a checkpoint.
 assert.equal(registryAdd(f.root,{from:f.from,expectRegistrySha256:f.options.expectRegistrySha256}).status,'added');
});
test('CLI forwards guards, redacts private paths and rejects ambiguous options',t=>{
 const f=baselineFixture(t);
 const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
 const args=[cli,'registry','add','--from',f.from,'--state-dir',f.root,'--json','--dry-run'];
 const guard=['--expect-registry-sha256',f.options.expectRegistrySha256];
 const check=['--expect-checkpoint-sha256',f.options.expectCheckpointSha256];
 assert.equal(JSON.parse(execFileSync(process.execPath,[...args,...guard,...check])).status,'preview');
 for(const [command,message] of [
   [[...args,'--expect-checkpoint-sha256','bad'],/64 hexadecimal/],
   [[...args,'--expect-checkpoint-sha256','0'.repeat(64)],/Stale Registry baseline: checkpoint/],
   [[...args,...guard,...guard],/Duplicate Registry baseline option/],
   [[cli,'registry','undo','--state-dir',f.root,...guard],/only for registry add/],
 ]){
   const result=spawnSync(process.execPath,command,{encoding:'utf8'});
   assert.equal(result.status,1);
   assert.match(result.stderr,message);
   assert.ok(!result.stderr.includes(f.root));
 }
 assertNoRegistrationWrites(f);
});
test('invalid IDs, dependencies, cycles and classification never write',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file);
 for(const entries of [[{...f.entry,priority:'HIGH'}],[{...f.entry,mvp:'YES'}],[{...f.entry,dependencies:['MISSING']}],[{...f.entry,dependencies:['X-1']}],[f.entry,f.entry], [null]]) {
 f.save(entries);assert.throws(()=>registryAdd(f.root,{from:f.from}));assert.deepEqual(fs.readFileSync(f.file),before);
 }
});
test('lock contention and user edits block destructive recovery',t=>{
 const f=fixture(t),unlock=acquireOperationLock(f.root,'test');
 assert.throws(()=>registryAdd(f.root,{from:f.from}),/lock/);unlock();registryAdd(f.root,{from:f.from});
 fs.appendFileSync(f.file,' ');assert.throws(()=>registryAdd(f.root,{undo:true}),/conflict/);
});
test('pending journal blocks add and safely restores an interrupted operation',t=>{
 const f=fixture(t);registryAdd(f.root,{from:f.from});
 const journal=path.join(f.root,'.autopilot/backups/registry-add.json'),record=JSON.parse(fs.readFileSync(journal));
 record.status='pending';fs.writeFileSync(journal,JSON.stringify(record));
 assert.throws(()=>registryAdd(f.root,{from:f.from}),/Unresolved/);registryAdd(f.root,{undo:true});assert.equal(fs.readFileSync(f.file,'utf8'),'[]');
});
test('map and unknown schemas, symlinks and traversal are refused',t=>{
 for(const raw of [{features:{A:{status:'DONE'}}},{schema_version:99,features:[]}]){const f=fixture(t,raw);assert.throws(()=>registryAdd(f.root,{from:f.from}));}
 const f=fixture(t);assert.throws(()=>registryAdd(f.root,{from:path.join(f.root,'..','x.json')}));
 fs.renameSync(f.file,f.file+'.real');fs.symlinkSync(f.file+'.real',f.file);assert.throws(()=>registryAdd(f.root,{from:f.from}),/Symlink/);
});
test('rename interruption retains recovery bytes and concurrent edit is preserved',t=>{
 for(const concurrent of [false,true]) {
 const f=fixture(t),rename=fs.renameSync;
 fs.renameSync=function(from,to){
   if(to===f.file){if(concurrent)fs.writeFileSync(f.file,'[ {"id":"USER"} ]');throw new Error('injected rename failure');}
   return rename(from,to);
 };
 try {assert.throws(()=>registryAdd(f.root,{from:f.from}),/injected/);}finally{fs.renameSync=rename;}
 assert.throws(()=>registryAdd(f.root,{from:f.from}),/Unresolved/);
 if(concurrent)assert.throws(()=>registryAdd(f.root,{undo:true}),/conflict/);
 else {registryAdd(f.root,{undo:true});assert.equal(fs.readFileSync(f.file,'utf8'),'[]');}
 }
});
test('synthetic six-task roadmap preserves history and selects first task',async t=>{
 const {selectNext}=await import('../src/registry.js');
 const old=[1,2,3].map(n=>({id:`F-00${n}`,status:'DONE',evidence:{kept:true}}));
 const f=fixture(t,{schema_version:3,features:old});
 const tasks=[4,5,6,7,8,9].map(n=>({...f.entry,id:`F-00${n}`,priority:n<7?'P1':'P2',mvp:n<7?'REQUIRED':'OPTIONAL'}));
 f.save(tasks);registryAdd(f.root,{from:f.from});
 assert.deepEqual(JSON.parse(fs.readFileSync(f.file)).features.slice(0,3),old);
 assert.equal(selectNext(f.root).task.id,'F-004');
 const other=fixture(t);fs.mkdirSync(path.join(other.root,'.autopilot/backups'));
 fs.copyFileSync(path.join(f.root,'.autopilot/backups/registry-add.json'),path.join(other.root,'.autopilot/backups/registry-add.json'));
 assert.throws(()=>registryAdd(other.root,{undo:true}),/Invalid recovery journal/);
});
