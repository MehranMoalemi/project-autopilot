import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {resolveRoots} from '../src/roots.js';

const cli=path.resolve('bin/autopilot.js');
function fixture(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-roots-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const source=path.join(base,'source');
  const state=path.join(base,'private');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source,'public.txt'),'original');
  fs.mkdirSync(path.join(source,'docs'));
  fs.writeFileSync(path.join(source,'docs','README.md'),'# Public source documentation');
  return {source,state,base};
}
function run(args) {return execFileSync(process.execPath,[cli,...args],{encoding:'utf8'});}

test('external state keeps operational writes outside source and rollback restores state',t=>{
  const {source,state}=fixture(t);
  const args=['--project',source,'--state-dir',state];
  const before=fs.readdirSync(source);
  const dry=JSON.parse(run(['update',...args,'--dry-run','--json']));
  assert.equal(dry.mode,'new');
  assert.equal(fs.existsSync(state),false);
  run(['update',...args]);
  assert.deepEqual(fs.readdirSync(source),before);
  assert.equal(fs.readFileSync(path.join(source,'public.txt'),'utf8'),'original');
  assert.ok(fs.existsSync(path.join(state,'.autopilot/install.json')));
  assert.equal(JSON.parse(run(['doctor',...args,'--json'])).status,'PASS');
  assert.equal(JSON.parse(run(['status',...args,'--json'])).registryShape,'array:features');
  assert.equal(JSON.parse(run(['next',...args,'--json'])).task,null);
  run(['rollback',...args]);
  assert.equal(fs.existsSync(path.join(state,'.autopilot/install.json')),false);
  assert.deepEqual(fs.readdirSync(source),before);
  run(['update',...args]);
  const milestone=JSON.parse(run(['milestone',...args,'--milestone','beta-1','--apply','--json']));
  assert.equal(milestone.status,'applied');
  assert.equal(fs.existsSync(path.join(source,'docs','FEATURE_REGISTRY.json')),false);
  const reportResult=JSON.parse(run(['report',...args,'--json']));
  assert.equal(reportResult.entry,'docs/visual-report/index.html');
  assert.ok(fs.existsSync(path.join(state,'docs','visual-report','index.html')));
  assert.equal(fs.existsSync(path.join(source,'docs','visual-report')),false);
  assert.deepEqual(fs.readdirSync(source),before);
});

test('default root remains the project directory',t=>{
  const {source}=fixture(t);
  const resolved=fs.realpathSync(source);
  assert.deepEqual(resolveRoots(source),{sourceRoot:resolved,stateRoot:resolved,split:false});
  run(['update','--project',source]);
  assert.ok(fs.existsSync(path.join(source,'.autopilot/install.json')));
});

test('rejects overlapping and symlinked state directories',t=>{
  const {source,base}=fixture(t);
  assert.throws(()=>resolveRoots(source,path.join(source,'private')),/overlap/);
  const alias=path.join(base,'alias');
  fs.symlinkSync(source,alias,'dir');
  assert.throws(()=>resolveRoots(source,path.join(alias,'private')),/overlap/);
});

test('rejects state inside another Git repository',t=>{
  const {source,base}=fixture(t);
  const other=path.join(base,'other');fs.mkdirSync(other);
  execFileSync('git',['init','-q',other]);
  assert.throws(()=>resolveRoots(source,path.join(other,'private')),/Git repository/);
});

test('public Autopilot source requires external state',t=>{
  const {source}=fixture(t);
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({name:'project-autopilot-docs-cli'}));
  assert.throws(()=>resolveRoots(source),/requires --state-dir/);
});

test('rejects a state directory within another linked worktree',t=>{
  const {source,base}=fixture(t);
  execFileSync('git',['init','-q',source]);
  execFileSync('git',['-C',source,'-c','user.name=Synthetic','-c','user.email=synthetic@example.test','commit','--allow-empty','-qm','initial']);
  const linked=path.join(base,'linked');
  execFileSync('git',['-C',source,'worktree','add','--detach','-q',linked]);
  assert.throws(()=>resolveRoots(source,path.join(linked,'state')),/worktree|Git repository/);
});

test('rejects an existing state directory with Git metadata',t=>{
  const {source,state}=fixture(t);
  fs.mkdirSync(state,{mode:0o700});
  execFileSync('git',['init','-q',state]);
  assert.throws(()=>resolveRoots(source,state),/Git repository/);
});

test('relative state paths resolve against the process directory and symlink aliases cannot overlap',t=>{
  const {source,state,base}=fixture(t);
  const previous=process.cwd();
  try {
    process.chdir(base);
    assert.equal(resolveRoots(source,'private').stateRoot,fs.realpathSync(base)+path.sep+'private');
    fs.symlinkSync(source,path.join(base,'alias'),'dir');
    assert.throws(()=>resolveRoots(source,'alias/private'),/overlap/);
  } finally {process.chdir(previous);}
  assert.equal(fs.existsSync(state),false);
});

test('failure creating state root does not modify source',t=>{
  const {source,base}=fixture(t);
  const obstruction=path.join(base,'obstruction');
  fs.writeFileSync(obstruction,'synthetic-only');
  const before=fs.readdirSync(source).sort();
  assert.throws(()=>run(['update','--project',source,'--state-dir',path.join(obstruction,'state')]),error=>
    /Private state operation failed/.test(error.stderr)&&!error.stderr.includes(base));
  assert.deepEqual(fs.readdirSync(source).sort(),before);
});

test('modified managed state blocks rollback and repeated updates are idempotent',t=>{
  const {source,state}=fixture(t),args=['--project',source,'--state-dir',state];
  run(['update',...args]);
  assert.equal(JSON.parse(run(['update',...args,'--json'])).changed,false);
  fs.appendFileSync(path.join(state,'.autopilot','POLICY.md'),'\nSynthetic local edit\n');
  assert.throws(()=>run(['rollback',...args]),/Command failed/);
  assert.ok(fs.existsSync(path.join(state,'.autopilot','install.json')));
  assert.equal(fs.existsSync(path.join(source,'.autopilot')),false);
});

test('rollback refuses a symlink replacing a managed file',t=>{
  const {source,state,base}=fixture(t),args=['--project',source,'--state-dir',state];
  run(['update',...args]);
  const policy=path.join(state,'.autopilot','POLICY.md');
  const outside=path.join(base,'outside.md');
  fs.writeFileSync(outside,'synthetic-only');
  fs.unlinkSync(policy);
  fs.symlinkSync(outside,policy);
  assert.throws(()=>run(['rollback',...args]),/Command failed/);
  assert.equal(fs.readFileSync(outside,'utf8'),'synthetic-only');
  assert.equal(fs.existsSync(path.join(source,'.autopilot')),false);
});
