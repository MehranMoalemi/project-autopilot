import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {contextPlan} from '../src/context-plan.js';
function fixture(t) {
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'context-plan-')));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const roots={sourceRoot:path.join(base,'source'),stateRoot:path.join(base,'state')};
 const save=(root,rel,data)=>{const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));};
 fs.mkdirSync(roots.sourceRoot);fs.mkdirSync(roots.stateRoot,{mode:0o700});
 const tasks=[{id:'A',title:'Synthetic feature',status:'NOT_STARTED',priority:'P2',mvp:'REQUIRED',source_refs:['src/a.js'],optional_refs:['notes.md']},{id:'B',title:'Other task',status:'NOT_STARTED',priority:'P1',mvp:'OPTIONAL'}];
 const registry=()=>save(roots.stateRoot,'docs/FEATURE_REGISTRY.json',{schema_version:3,features:tasks});registry();
 save(roots.stateRoot,'.agent/state.json',{active_task:'A'});save(roots.stateRoot,'.autopilot/config.json',{});
 save(roots.sourceRoot,'AGENTS.md','Mandatory synthetic policy');save(roots.sourceRoot,'src/AGENTS.md','Scoped synthetic policy');save(roots.sourceRoot,'src/a.js','do not print this synthetic content');save(roots.sourceRoot,'notes.md','optional');
 return {base,roots,save,tasks,registry,plan:options=>contextPlan(roots,options)};
}
function snapshot(root) {
 const output=[];function visit(dir){for(const name of fs.readdirSync(dir).sort()){const file=path.join(dir,name),s=fs.lstatSync(file);output.push([path.relative(root,file),s.mode,s.mtimeMs,s.isFile()?fs.readFileSync(file,'hex'):null]);if(s.isDirectory())visit(file);}}visit(root);return output;
}
test('selection preserves legacy active exclusion, priority and MVP behavior; explicit lookup does not mutate',t=>{
 const f=fixture(t),before=snapshot(f.base);
 assert.equal(f.plan().task.id,'B');assert.equal(f.plan({taskId:'A'}).task.id,'A');assert.equal(f.plan({taskId:'missing'}).ready,false);
 assert.deepEqual(snapshot(f.base),before);
 f.save(f.roots.stateRoot,'.autopilot/config.json',{selection:{mode:'priority'}});assert.equal(f.plan().task.id,'A');
 f.save(f.roots.stateRoot,'.agent/state.json',{});assert.equal(f.plan().task.id,'B');
 f.save(f.roots.stateRoot,'.autopilot/config.json',{selection:{mode:'mvp-first'}});assert.equal(f.plan().task.id,'A');
});
test('required context, optional ordering, exact budgets and deterministic read-only preview',t=>{
 const f=fixture(t),before=snapshot(f.base),p=f.plan({taskId:'A'});
 assert.equal(p.ready,true);assert.ok(p.required.some(e=>e.resource==='source:src/AGENTS.md'));
 assert.equal(p.optional.length,1);assert.equal(p.required.find(e=>e.classification==='reference').contentRead,false);
 assert.deepEqual(f.plan({taskId:'A'}),p);assert.deepEqual(snapshot(f.base),before);
 const bytes=p.required.reduce((n,e)=>n+e.bytes,0),files=p.required.length;
 const exact=f.plan({taskId:'A',maxFiles:files,maxBytes:bytes});assert.equal(exact.ready,true);assert.equal(exact.optional[0].included,false);
 const small=f.plan({taskId:'A',maxBytes:bytes-1});assert.equal(small.ready,false);assert.equal(small.additionalCapacity.bytes,1);
 for(const value of ['0','-1','1.5','NaN','999999999999999999'])assert.throws(()=>f.plan({maxFiles:value}),/budget/);
});
test('dependencies supply references, missing/cyclic dependencies block and unsafe references are redacted',t=>{
 const f=fixture(t);f.tasks[0].dependencies=['B'];f.tasks[1].adr_refs=['decision.md'];f.save(f.roots.sourceRoot,'decision.md','synthetic ADR');f.registry();
 assert.ok(f.plan({taskId:'A'}).required.some(e=>e.classification==='adr'));
 f.tasks[1].dependencies=['A'];f.registry();assert.equal(f.plan({taskId:'A'}).ready,false);
 f.tasks[1].dependencies=['MISSING'];f.registry();assert.equal(f.plan({taskId:'A'}).ready,false);
 delete f.tasks[1].dependencies;delete f.tasks[0].dependencies;
 for(const ref of ['../secret',f.base+'/private-secret','C:\\private\\secret','https://invalid.test/x','missing.md',{root:'wrong',path:'x'}]) {
 f.tasks[0].source_refs=[ref];f.registry();const p=f.plan({taskId:'A'});assert.equal(p.ready,false);assert.ok(!JSON.stringify(p).includes(f.base));assert.ok(!JSON.stringify(p).includes('private-secret'));
 }
});
test('symlink ancestors and authoritative symlinks are refused; split roots never fall back',t=>{
 const f=fixture(t);fs.symlinkSync(f.roots.stateRoot,path.join(f.roots.sourceRoot,'linked'),process.platform==='win32'?'junction':'dir');
 f.tasks[0].source_refs=['linked/.agent/state.json'];f.registry();assert.equal(f.plan({taskId:'A'}).ready,false);
 f.tasks[0].source_refs=['state-only.md'];f.save(f.roots.stateRoot,'state-only.md','private');f.registry();assert.equal(f.plan({taskId:'A'}).ready,false);
 f.tasks[0].source_refs=[{root:'state',path:'state-only.md'}];f.registry();assert.equal(f.plan({taskId:'A'}).ready,true);
 const reg=path.join(f.roots.stateRoot,'docs/FEATURE_REGISTRY.json');fs.renameSync(reg,reg+'.real');fs.symlinkSync(reg+'.real',reg);assert.equal(f.plan().ready,false);
});
test('CLI JSON is content-free and invalid budgets fail without writes',t=>{
 const f=fixture(t),cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
 const args=[cli,'context-plan','--project',f.roots.sourceRoot,'--state-dir',f.roots.stateRoot,'--task-id','A','--json'];
 const env={...process.env,AUTOPILOT_CONFIG_HOME:path.join(f.base,'mapping')};
 const before=snapshot(f.base),out=execFileSync(process.execPath,args,{env,encoding:'utf8'});
 assert.equal(JSON.parse(out).ready,true);assert.ok(!out.includes(f.base));assert.ok(!out.includes('do not print'));assert.deepEqual(snapshot(f.base),before);
 assert.throws(()=>execFileSync(process.execPath,[...args,'--max-files','oops'],{env,stdio:'pipe'}));assert.deepEqual(snapshot(f.base),before);
});
test('controlled broad-read benchmark records real reads separately from planned metadata',t=>{
 const f=fixture(t);for(let i=0;i<60;i++)f.save(f.roots.sourceRoot,`unused-${i}.md`,'x'.repeat(2048));
 const files=[];function walk(dir){for(const item of fs.readdirSync(dir)){const file=path.join(dir,item);if(fs.statSync(file).isDirectory())walk(file);else files.push(file);}}walk(f.base);
 const read=fs.readFileSync,stat=fs.statSync,lstat=fs.lstatSync;let reads=0,bytes=0,metadataOps=0;
 fs.statSync=function(...args){metadataOps++;return stat.apply(this,args);};
 fs.lstatSync=function(...args){metadataOps++;return lstat.apply(this,args);};
 fs.readFileSync=function(...args){const result=read.apply(this,args);reads++;bytes+=Buffer.byteLength(result);return result;};
 try {
 let start=performance.now();const broadOutput=Buffer.concat(files.map(file=>fs.readFileSync(file)));const broad={reads,bytes,metadataOps,elapsedMs:performance.now()-start,outputBytes:broadOutput.length};
 reads=0;bytes=0;metadataOps=0;start=performance.now();const plan=f.plan({taskId:'A'}),narrow={reads,bytes,metadataOps,elapsedMs:performance.now()-start,outputBytes:Buffer.byteLength(JSON.stringify(plan)),plannedFiles:plan.total.files};
 assert.ok(narrow.reads<broad.reads);assert.ok(narrow.bytes<broad.bytes);
 t.diagnostic(JSON.stringify({baseline:'controlled synthetic broad read, not a measured existing Agent workflow',broad,contextPlan:narrow}));
 } finally {fs.readFileSync=read;fs.statSync=stat;fs.lstatSync=lstat;}
});
test('legacy map, identity conflicts and bounded reference expansion',t=>{
 const f=fixture(t);
 f.save(f.roots.stateRoot,'docs/FEATURE_REGISTRY.json',{A:{title:'Legacy',status:'READY'}});
 assert.equal(f.plan({taskId:'A'}).task.id,'A');
 f.tasks[0].task_id='OTHER';f.registry();assert.equal(f.plan({taskId:'A'}).ready,false);delete f.tasks[0].task_id;
 f.tasks[0].source_refs=Array.from({length:129},(_,i)=>`absent-${i}.md`);f.registry();
 const plan=f.plan({taskId:'A'});assert.equal(plan.ready,false);assert.ok(plan.blockers.includes('Context reference limit exceeded'));
 assert.ok(JSON.stringify(plan).length<5000);
});
test('references remain metadata-only and network calls are forbidden',t=>{
 const f=fixture(t),read=fs.readFileSync,fetch=globalThis.fetch;
 fs.readFileSync=function(file,...args){if(file===path.join(f.roots.sourceRoot,'src/a.js'))throw new Error('Reference content must not be read');return read.call(this,file,...args);};
 globalThis.fetch=()=>{throw new Error('Network forbidden');};
 try {assert.equal(f.plan({taskId:'A'}).ready,true);}finally{fs.readFileSync=read;globalThis.fetch=fetch;}
});
test('duplicate resources do not consume budget twice and unreadable required files block',t=>{
 const f=fixture(t),before=f.plan({taskId:'A'});
 f.tasks[0].source_refs.push('src/a.js');f.registry();
 const after=f.plan({taskId:'A'});assert.equal(after.total.files,before.total.files);
 assert.equal(after.required.filter(e=>e.resource==='source:src/a.js').length,1);
 const access=fs.accessSync;fs.accessSync=function(file,...args){if(file===path.join(f.roots.sourceRoot,'src/a.js'))throw Object.assign(new Error('synthetic denial'),{code:'EACCES'});return access.call(this,file,...args);};
 try {const p=f.plan({taskId:'A'});assert.equal(p.ready,false);assert.ok(p.missing.some(e=>e.reason==='inaccessible'));}finally{fs.accessSync=access;}
});
