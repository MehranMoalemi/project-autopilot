import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resumePlan} from '../src/resume-plan.js';
import {registryAdd} from '../src/registry-add.js';
import {selectNext} from '../src/registry.js';
import {sha} from '../src/project.js';
function fixture(t) {
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'resume-plan-')));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const roots={sourceRoot:path.join(base,'source'),stateRoot:path.join(base,'state')};
 const save=(root,rel,value)=>{const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));};
 fs.mkdirSync(roots.sourceRoot);fs.mkdirSync(roots.stateRoot,{mode:0o700});
 execFileSync('git',['init','-q',roots.sourceRoot]);save(roots.sourceRoot,'AGENTS.md','synthetic policy');
 execFileSync('git',['-C',roots.sourceRoot,'add','.']);execFileSync('git',['-C',roots.sourceRoot,'-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','-qm','fixture']);
 const tasks=[{id:'A',title:'Synthetic task',status:'IN_PROGRESS',priority:'P1',mvp:'REQUIRED',dependencies:[]}];
 const registry=()=>save(roots.stateRoot,'docs/FEATURE_REGISTRY.json',{features:tasks});registry();
 const state=value=>save(roots.stateRoot,'.agent/state.json',value);state({active_task:'A'});save(roots.stateRoot,'.autopilot/config.json',{});
 return {base,roots,save,tasks,registry,state,plan:options=>resumePlan(roots,options)};
}
function snapshot(root) {
 const entries=[];function visit(dir){for(const name of fs.readdirSync(dir).sort()){const file=path.join(dir,name),s=fs.lstatSync(file);entries.push([path.relative(root,file),s.mtimeMs,s.isFile()?fs.readFileSync(file,'hex'):null]);if(s.isDirectory())visit(file);}}visit(root);return entries;
}
test('valid active task is preferred without writes; no active task uses selector',t=>{
 const f=fixture(t),before=snapshot(f.base),plan=f.plan();assert.equal(plan.status,'SAFE_TO_RESUME');assert.equal(plan.task.id,'A');assert.deepEqual(f.plan(),plan);assert.deepEqual(snapshot(f.base),before);
 f.state({active_task:null});assert.equal(f.plan().task.id,'A');
});
test('stale, closed, conflicting or missing task evidence cannot authorize resume',t=>{
 const f=fixture(t);f.tasks[0].status='DONE';f.registry();assert.equal(f.plan().status,'NEEDS_REVIEW');
 f.state({active_task:'missing'});assert.equal(f.plan().status,'INSUFFICIENT_EVIDENCE');
 f.tasks[0].status='READY';f.registry();f.state({active_task:'A',activeTask:'other'});assert.equal(f.plan().status,'NEEDS_REVIEW');
 f.tasks[0].source_refs=['absent.md'];f.registry();assert.equal(f.plan().status,'INSUFFICIENT_EVIDENCE');
});
test('locks and pending or invalid recovery metadata block without leaking credentials',t=>{
 const f=fixture(t);f.save(f.roots.stateRoot,'.autopilot/.update.lock',{token:'synthetic-credential',ownerPid:123});
 let plan=f.plan();assert.equal(plan.status,'BLOCKED_RECOVERY');assert.ok(!JSON.stringify(plan).includes('synthetic-credential'));
 fs.unlinkSync(path.join(f.roots.stateRoot,'.autopilot/.update.lock'));f.save(f.roots.stateRoot,'.autopilot/upgrade/current.json',{phase:'installing'});assert.equal(f.plan().status,'BLOCKED_RECOVERY');
 fs.unlinkSync(path.join(f.roots.stateRoot,'.autopilot/upgrade/current.json'));assert.equal(f.plan().status,'SAFE_TO_RESUME');
 f.save(f.roots.stateRoot,'.autopilot/backups/registry-add.json',{status:'pending'});assert.equal(f.plan().status,'BLOCKED_RECOVERY');
});
test('dirty and unavailable Git are distinct and never repaired',t=>{
 const f=fixture(t);f.save(f.roots.sourceRoot,'AGENTS.md','synthetic edit');assert.equal(f.plan().status,'NEEDS_REVIEW');
 fs.rmSync(path.join(f.roots.sourceRoot,'.git'),{recursive:true});assert.equal(f.plan().status,'INSUFFICIENT_EVIDENCE');
});
test('unsafe journal references and symlinks fail closed with private-path redaction',t=>{
 const f=fixture(t);f.save(f.roots.stateRoot,'.autopilot/install.json',{lastOperation:'../outside'});const p=f.plan();assert.equal(p.status,'BLOCKED_RECOVERY');assert.ok(!JSON.stringify(p).includes(f.base));
 fs.unlinkSync(path.join(f.roots.stateRoot,'.autopilot/install.json'));fs.symlinkSync(f.roots.sourceRoot,path.join(f.roots.stateRoot,'.autopilot/upgrade'),process.platform==='win32'?'junction':'dir');assert.equal(f.plan().status,'BLOCKED_RECOVERY');
});
test('CLI explicit task diagnosis preserves all private files and emits no absolute paths',t=>{
 const f=fixture(t),cli=new URL('../bin/autopilot.js',import.meta.url);
 const before=snapshot(f.base);
 const output=execFileSync(process.execPath,[fileURLToPath(cli),'resume-plan','--task-id','A','--project',f.roots.sourceRoot,'--state-dir',f.roots.stateRoot,'--json'],{encoding:'utf8',env:{...process.env,AUTOPILOT_CONFIG_HOME:path.join(f.base,'mapping')}});
 assert.equal(JSON.parse(output).status,'SAFE_TO_RESUME');assert.ok(!output.includes(f.base));assert.deepEqual(snapshot(f.base),before);
});
test('null recovery records and ambiguous locks block; missing checkpoint lacks evidence; untracked is disclosed',t=>{
 const f=fixture(t);f.save(f.roots.sourceRoot,'untracked.txt','synthetic');assert.equal(f.plan().git,'CLEAN_TRACKED');assert.match(f.plan().warnings.join(' '),/untracked/);
 f.save(f.roots.stateRoot,'.autopilot/upgrade/current.json','null');assert.equal(f.plan().status,'BLOCKED_RECOVERY');fs.unlinkSync(path.join(f.roots.stateRoot,'.autopilot/upgrade/current.json'));
 f.save(f.roots.stateRoot,'.autopilot/.update.lock',{ownerPid:999999999});assert.equal(f.plan().status,'BLOCKED_RECOVERY');fs.unlinkSync(path.join(f.roots.stateRoot,'.autopilot/.update.lock'));
 fs.unlinkSync(path.join(f.roots.stateRoot,'.agent/state.json'));assert.equal(f.plan().status,'INSUFFICIENT_EVIDENCE');
});

test('continuation after official registration uses existing legacy, priority and MVP selectors',t=>{
 const f=fixture(t);
 f.tasks[0].status='DONE';
 f.registry();f.state({active_task:null});
 const input=path.join(f.roots.stateRoot,'batch.json');
 f.save(f.roots.stateRoot,'batch.json',[
  {id:'OPTIONAL',title:'Optional',status:'NOT_STARTED',priority:'P0',mvp:'OPTIONAL',dependencies:['A']},
  {id:'REQUIRED',title:'Required',status:'NOT_STARTED',priority:'P2',mvp:'REQUIRED',dependencies:['A']},
  {id:'LATER',title:'Later',status:'NOT_STARTED',priority:'P0',mvp:'REQUIRED',dependencies:['REQUIRED']},
 ]);
 assert.equal(registryAdd(f.roots.stateRoot,{from:input}).status,'added');
 const mode=(selection,expected)=>{
  f.save(f.roots.stateRoot,'.autopilot/config.json',{selection});
  const before=snapshot(f.base),plan=f.plan();
  assert.equal(plan.task?.id,expected);
  assert.equal(selectNext(f.roots.stateRoot).task?.id,expected);
  assert.equal(plan.canContinue,Boolean(expected));
  assert.equal(plan.status,expected?'SAFE_TO_RESUME':'NO_ELIGIBLE_TASK');
  assert.deepEqual(snapshot(f.base),before);
 };
 mode({mode:'legacy'},'OPTIONAL');
 mode({mode:'priority'},'OPTIONAL');
 mode({mode:'mvp-first'},'REQUIRED');
 mode({mode:'priority',allowedIds:[]},undefined);
});

test('valid transaction chains tolerate later official changes; pending or corrupted backups block',t=>{
 const f=fixture(t),root=f.roots.stateRoot,relative='docs/FEATURE_REGISTRY.json';
 const bytes=()=>fs.readFileSync(path.join(root,relative));
 const old=bytes();
 f.tasks[0].title='Updated task';f.registry();
 const middle=bytes();
 f.tasks[0].title='Latest task';f.registry();
 const row=(before,after)=>({path:relative,before:before.toString('base64'),after:after.toString('base64'),
  beforeHash:sha(before),afterHash:sha(after)});
 const journal=(status,entry)=>({schema:1,root,status,files:[entry]});
 const task='.autopilot/backups/task-transition.json';
 const registration='.autopilot/backups/registry-add.json';
 f.save(root,registration,{...row(old,middle),schema:1,root,status:'complete'});
 f.save(root,task,journal('complete',row(middle,bytes())));
 assert.equal(f.plan().status,'SAFE_TO_RESUME');
 f.save(root,task,journal('pending',row(middle,bytes())));
 assert.equal(f.plan().status,'BLOCKED_RECOVERY');
 assert.match(f.plan().reasons.join(' '),/Pending task transition/);
 f.save(root,task,journal('complete',{...row(middle,bytes()),before:undefined}));
 assert.equal(f.plan().status,'BLOCKED_RECOVERY');
 f.save(root,task,journal('complete',{...row(middle,bytes()),afterHash:'0'.repeat(64)}));
 assert.equal(f.plan().status,'BLOCKED_RECOVERY');
 f.save(root,task,journal('complete',row(middle,bytes())));
 f.tasks[0].title='External edit';f.registry();
 const conflict=f.plan();
 assert.equal(conflict.status,'NEEDS_REVIEW');
 assert.match(conflict.reasons.join(' '),/recorded recovery chain/);
});

test('missing managed backup and invalid checkpoint prevent continuation',t=>{
 const f=fixture(t);
 f.save(f.roots.stateRoot,'.autopilot/install.json',{schemaVersion:1,lastOperation:'.autopilot/backups/fixture/operation.json'});
 assert.equal(f.plan().status,'BLOCKED_RECOVERY');
 fs.unlinkSync(path.join(f.roots.stateRoot,'.autopilot/install.json'));
 for(const value of ['null',{active_task:42},{active_task:'A',next_task:'missing'}]) {
  f.state(value);
  assert.equal(f.plan().canContinue,false);
 }
});

test('context budgets cover both roots, and same-size approval or source edits invalidate resume digest',t=>{
 const f=fixture(t);
 f.save(f.roots.stateRoot,'AGENTS.md','private-policy-text');
 f.save(f.roots.sourceRoot,'src/known.js','// source A');
 f.save(f.roots.stateRoot,'approval.json','{"decision":"verify"}');
 f.tasks[0].source_refs=['src/known.js',{root:'state',path:'approval.json'}];f.registry();
 const limited=f.plan({maxFiles:1});
 assert.equal(limited.status,'INSUFFICIENT_EVIDENCE');
 assert.ok(limited.context.additionalCapacity.files>0);
 const first=f.plan();
 assert.equal(first.status,'SAFE_TO_RESUME');
 assert.equal(first.closeout.remote,'NO_GITHUB_REMOTE_OBSERVED');
 assert.match(first.warnings.join(' '),/GitHub PR, passing CI evidence and human approval/);
 assert.doesNotMatch(JSON.stringify(first),/private-policy-text|source A/);
 assert.equal(f.plan({expectResumeSha256:first.resumeSha256}).canContinue,true);
 f.save(f.roots.stateRoot,'approval.json','{"decision":"reject"}');
 assert.equal(f.plan({expectResumeSha256:first.resumeSha256}).status,'NEEDS_REVIEW');
 f.save(f.roots.stateRoot,'approval.json','{"decision":"verify"}');
 f.save(f.roots.sourceRoot,'src/known.js','// source B');
 const changed=f.plan({expectResumeSha256:first.resumeSha256});
 assert.equal(changed.git,'CLEAN_TRACKED');
 assert.equal(changed.canContinue,false);
 assert.match(changed.reasons.join(' '),/snapshot is stale/);
});

function partialFixture(t) {
 const f=fixture(t);
 Object.assign(f.tasks[0],{id:'F-196',status:'PARTIALLY_IMPLEMENTED',dependencies:['F-195','F-178'],blockers:[]});
 for(const id of f.tasks[0].dependencies)f.tasks.push({id,status:'VERIFIED',dependencies:[]});
 f.registry();
 f.state({active_task:null});
 return f;
}

test('brownfield partial task selected by next can resume on a clean checkout without writes',t=>{
 const f=partialFixture(t),before=snapshot(f.base);
 const {task}=selectNext(f.roots.stateRoot);
 assert.equal(task.id,'F-196');
 assert.equal(task.status,'PARTIALLY_IMPLEMENTED');
 const plan=f.plan({maxFiles:32,maxBytes:1048576});
 assert.equal(plan.task.id,'F-196');
 assert.equal(plan.context.ready,true);
 assert.equal(plan.git,'CLEAN_TRACKED');
 assert.equal(plan.status,'SAFE_TO_RESUME');
 assert.deepEqual(snapshot(f.base),before);
 f.state({active_task:'F-196',next_task:'F-196'});
 assert.equal(f.plan().canContinue,true);
});

test('explicit partial task with an unfinished prerequisite or blockers needs review',t=>{
 const f=partialFixture(t);
 const inspect=()=>f.plan({taskId:'F-196'});
 f.tasks[1].status='PARTIALLY_IMPLEMENTED';
 f.registry();
 assert.equal(inspect().status,'NEEDS_REVIEW');
 assert.match(inspect().reasons.join(' '),/unfinished dependencies/);
 f.tasks[1].status='VERIFIED';
 for(const blockers of [['synthetic blocker detail'], 'unsupported blocker shape']){
  f.tasks[0].blockers=blockers;
  f.registry();
  const plan=inspect();
  assert.equal(plan.status,'NEEDS_REVIEW');
  assert.match(plan.reasons.join(' '),/declared blockers or invalid blocker metadata/);
  assert.doesNotMatch(JSON.stringify(plan),/synthetic blocker detail|unsupported blocker shape/);
 }
});

test('partial task still requires ready context and clean tracked Git',t=>{
 const f=partialFixture(t);
 const limited=f.plan({maxBytes:1});
 assert.equal(limited.status,'INSUFFICIENT_EVIDENCE');
 assert.equal(limited.context.ready,false);
 f.save(f.roots.sourceRoot,'AGENTS.md','synthetic tracked upgrade');
 const dirty=f.plan();
 assert.equal(dirty.git,'DIRTY_TRACKED');
 assert.equal(dirty.context.ready,true);
 assert.equal(dirty.status,'NEEDS_REVIEW');
 assert.deepEqual(dirty.reasons,['Tracked source changes exist']);
});

test('completed, blocked and unknown statuses do not become resumable',t=>{
 const f=partialFixture(t);
 for(const status of ['DONE','BLOCKED','UNKNOWN_LEGACY_STATUS','PARTIALLY IMPLEMENTED']){
  f.tasks[0].status=status;
  f.registry();
  const plan=f.plan({taskId:'F-196'});
  assert.equal(plan.status,'NEEDS_REVIEW');
  assert.equal(plan.canContinue,false);
 }
});
