import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resumePlan} from '../src/resume-plan.js';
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
