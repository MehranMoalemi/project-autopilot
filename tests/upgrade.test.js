import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {upgrade} from '../src/upgrade.js';
import {acquireOperationLock,acquireUpgradeLock} from '../src/operation-lock.js';

const sourcePackage=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url)));
const name=sourcePackage.name;
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function fixture(t, options={}) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-upgrade-test-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const source=path.join(base,'source'), state=path.join(base,'private');
  fs.mkdirSync(source);fs.mkdirSync(state,{mode:0o700});
  const spec='3.0.0-beta.2';
  const manifest={name:'consumer',version:'1.0.0',devDependencies:{[name]:spec}};
  const lock={name:'consumer',version:'1.0.0',lockfileVersion:3,packages:{'':{devDependencies:{[name]:spec}},[`node_modules/${name}`]:{version:spec,integrity:'sha512-old'}}};
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify(manifest));
  fs.writeFileSync(path.join(source,'package-lock.json'),JSON.stringify(lock));
  const installed=path.join(source,'node_modules',name);
  fs.mkdirSync(installed,{recursive:true});
  fs.writeFileSync(path.join(installed,'package.json'),JSON.stringify({name,version:spec,bin:{autopilot:'bin/autopilot.js'},autopilotUpgradeProtocol:1}));
  const bin=path.join(base,'bin');fs.mkdirSync(bin);
  const npm=path.join(bin,process.platform==='win32'?'npm.cmd':'npm');
  const script=process.platform==='win32'?'@echo off\nnode "%~dp0\\fake-npm.cjs" %*\n':'#!/usr/bin/env node\nrequire("./fake-npm.cjs");\n';
  fs.writeFileSync(npm,script,{mode:0o755});
  fs.writeFileSync(path.join(bin,'fake-npm.cjs'),`const fs=require('fs');const path=require('path');const args=process.argv.slice(2);if(args[0]==='--version'){console.log('10.0.0');process.exit(0)}if(args[0]==='view'){console.log(JSON.stringify({name:${JSON.stringify(name)},version:process.env.FAKE_TARGET||'3.0.0-beta.3',autopilotUpgradeProtocol:1,dist:{integrity:'sha512-dGFyZ2V0'},engines:{node:'>=20'}}));process.exit(0)}if(args[0]==='install'){if(process.env.FAKE_INSTALL_FAIL)process.exit(1);const version=(process.env.FAKE_TARGET||'3.0.0-beta.3');const m=JSON.parse(fs.readFileSync('package.json'));m.devDependencies[${JSON.stringify(name)}]=version;fs.writeFileSync('package.json',JSON.stringify(m));const l=JSON.parse(fs.readFileSync('package-lock.json'));l.packages[''].devDependencies[${JSON.stringify(name)}]=version;l.packages['node_modules/${name}']={version,integrity:'sha512-dGFyZ2V0'};fs.writeFileSync('package-lock.json',JSON.stringify(l));const directory=path.join('node_modules',${JSON.stringify(name)});if(process.env.FAKE_PACKAGE_ROOT)for(const part of ['src','bin','templates'])fs.cpSync(path.join(process.env.FAKE_PACKAGE_ROOT,part),path.join(directory,part),{recursive:true});const p=JSON.parse(fs.readFileSync(path.join(directory,'package.json')));p.version=version;fs.writeFileSync(path.join(directory,'package.json'),JSON.stringify(p));process.exit(0)}process.exit(1);`);
  const originalPath=process.env.PATH;
  const originalNpmCli=process.env.AUTOPILOT_NPM_CLI;
  process.env.PATH=bin+path.delimiter+originalPath;
  if (process.platform==='win32') process.env.AUTOPILOT_NPM_CLI=path.join(bin,'fake-npm.cjs');
  t.after(()=>{process.env.PATH=originalPath;if(originalNpmCli===undefined)delete process.env.AUTOPILOT_NPM_CLI;else process.env.AUTOPILOT_NPM_CLI=originalNpmCli;delete process.env.FAKE_TARGET;delete process.env.FAKE_INSTALL_FAIL;delete process.env.FAKE_PACKAGE_ROOT;});
  return {source,state,roots:{sourceRoot:source,stateRoot:state,split:true},installed,base};
}
function snapshot(dir) {
  const walk=(folder)=>fs.readdirSync(folder,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?walk(path.join(folder,entry.name)):[[path.relative(dir,path.join(folder,entry.name)),fs.readFileSync(path.join(folder,entry.name)).toString('base64')]]);
  return walk(dir).sort((a,b)=>a[0].localeCompare(b[0]));
}

test('dry-run resolves installed beta channel without any local writes',async t=>{
  const f=fixture(t), before=snapshot(f.base);
  const result=await upgrade(f.roots,{dryRun:true});
  assert.equal(result.toVersion,'3.0.0-beta.3');
  assert.equal(result.channel,'beta');
  assert.deepEqual(snapshot(f.base),before);
});
test('exact version and channel are exclusive',async t=>{
  const f=fixture(t);
  await assert.rejects(()=>upgrade(f.roots,{dryRun:true,version:'3.0.0',channel:'stable'}),/mutually exclusive/);
});
test('downgrade is rejected before npm install',async t=>{
  const f=fixture(t);process.env.FAKE_TARGET='3.0.0-beta.1';
  await assert.rejects(()=>upgrade(f.roots,{dryRun:true}),/Downgrade/);
  assert.equal(fs.existsSync(path.join(f.state,'.autopilot')),false);
});
test('major upgrade requires an exact version',async t=>{
  const f=fixture(t);process.env.FAKE_TARGET='4.0.0-beta.1';
  await assert.rejects(()=>upgrade(f.roots,{dryRun:true}),/Major upgrade/);
});
test('stable channel must resolve a stable version',async t=>{
  const f=fixture(t);
  await assert.rejects(()=>upgrade(f.roots,{dryRun:true,channel:'stable'}),/wrong release channel/);
});
test('unsupported pnpm lockfile is rejected',async t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.source,'pnpm-lock.yaml'),'');
  await assert.rejects(()=>upgrade(f.roots,{dryRun:true}),/Unsupported package manager/);
});
test('ancestor workspace membership blocks upgrade before writes',async t=>{
  const f=fixture(t);
  fs.writeFileSync(path.join(f.base,'package.json'),JSON.stringify({workspaces:['sour*']}));
  const before=snapshot(f.base);
  await assert.rejects(()=>upgrade(f.roots),/workspaces are unsupported/);
  assert.deepEqual(snapshot(f.base),before);
});
test('unrelated ancestor workspace does not block dry run',async t=>{
  const f=fixture(t);
  fs.writeFileSync(path.join(f.base,'package.json'),JSON.stringify({workspaces:{packages:['packages/**']}}));
  const before=snapshot(f.base);
  assert.equal((await upgrade(f.roots,{dryRun:true})).status,'DRY_RUN');
  assert.deepEqual(snapshot(f.base),before);
});
test('missing direct dependency is rejected',async t=>{
  const f=fixture(t), file=path.join(f.source,'package.json');
  const manifest=JSON.parse(fs.readFileSync(file));delete manifest.devDependencies;
  fs.writeFileSync(file,JSON.stringify(manifest));
  await assert.rejects(()=>upgrade(f.roots,{dryRun:true}),/direct local npm dependency/);
});
test('failed npm install leaves private recovery journal and blocks retry',async t=>{
  const f=fixture(t);process.env.FAKE_INSTALL_FAIL='1';
  await assert.rejects(()=>upgrade(f.roots),/npm install failed/);
  const journal=JSON.parse(fs.readFileSync(path.join(f.state,'.autopilot/upgrade/current.json')));
  assert.equal(journal.phase,'failed');assert.equal(journal.errorStage,'installing');
  assert.equal(Buffer.from(journal.manifestBefore,'base64').toString(),fs.readFileSync(path.join(f.source,'package.json'),'utf8'));
  assert.equal((await upgrade(f.roots,{dryRun:true})).status,'RECOVERY_REQUIRED');
  await assert.rejects(()=>upgrade(f.roots),/Incomplete upgrade/);
  assert.equal(fs.existsSync(path.join(f.state,'.autopilot/.update.lock')),false);
});
test('tampered recovery journal is refused',async t=>{
  const f=fixture(t);process.env.FAKE_INSTALL_FAIL='1';
  await assert.rejects(()=>upgrade(f.roots),/npm install failed/);
  const file=path.join(f.state,'.autopilot/upgrade/current.json');
  const record=JSON.parse(fs.readFileSync(file));record.manifestBefore='dGFtcGVyZWQ=';
  fs.writeFileSync(file,JSON.stringify(record));
  await assert.rejects(()=>upgrade(f.roots,{dryRun:true}),/journal is invalid/);
});
test('interrupted install is diagnosed without changing its journal',async t=>{
  const f=fixture(t);process.env.FAKE_INSTALL_FAIL='1';
  await assert.rejects(()=>upgrade(f.roots),/npm install failed/);
  const file=path.join(f.state,'.autopilot/upgrade/current.json');
  const record=JSON.parse(fs.readFileSync(file));record.phase='installing';delete record.errorStage;
  fs.writeFileSync(file,JSON.stringify(record));
  const before=fs.readFileSync(file);
  const diagnosis=await upgrade(f.roots,{dryRun:true});
  assert.equal(diagnosis.phase,'installing');
  assert.match(diagnosis.instructions,/partially installed/);
  assert.deepEqual(fs.readFileSync(file),before);
});
test('upgrade lock rejects concurrent update and validates child ownership',async t=>{
  const f=fixture(t), lock=acquireUpgradeLock(f.state);
  assert.throws(()=>acquireOperationLock(f.state),/Another operation lock/);
  process.env.AUTOPILOT_UPGRADE_LOCK_TOKEN='wrong';
  assert.throws(()=>acquireOperationLock(f.state),/invalid ownership/);
  delete process.env.AUTOPILOT_UPGRADE_LOCK_TOKEN;
  lock.release();
  const release=acquireOperationLock(f.state);release();
});
test('existing lock is never removed automatically',async t=>{
  const f=fixture(t), directory=path.join(f.state,'.autopilot');fs.mkdirSync(directory);
  const lock=path.join(directory,'.update.lock');fs.writeFileSync(lock,'stale');
  assert.throws(()=>acquireUpgradeLock(f.state),/Another operation lock/);
  assert.equal(fs.readFileSync(lock,'utf8'),'stale');
});
test('self-hosting source is rejected even with private state',async t=>{
  const f=fixture(t);
  await assert.rejects(()=>upgrade({sourceRoot:root,stateRoot:f.state,split:true},{dryRun:true}),/Automatic upgrade/);
});
test('CLI refuses an invocation outside the project-local installation',async t=>{
  const f=fixture(t);
  const cli=path.join(root,'bin/autopilot.js');
  const result=spawnSync(process.execPath,[cli,'upgrade','--project',f.source,'--state-dir',f.state,'--dry-run'],{encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(result.stderr,/project-local installed CLI/);
  assert.equal(fs.existsSync(path.join(f.state,'.autopilot')),false);
});
test('upgrade refuses to place recovery records in a Git checkout',async t=>{
  const f=fixture(t);
  const initialized=spawnSync('git',['init','-q',f.source]);
  assert.equal(initialized.status,0);
  await assert.rejects(()=>upgrade({sourceRoot:f.source,stateRoot:f.source,split:false},{dryRun:true}),/requires --state-dir/);
  assert.equal(fs.existsSync(path.join(f.source,'.autopilot')),false);
});
test('separate target CLI migrates only private state and passes doctor',async t=>{
  const f=fixture(t);
  process.env.FAKE_PACKAGE_ROOT=root;
  fs.mkdirSync(path.join(f.state,'docs/bugs'),{recursive:true});
  fs.writeFileSync(path.join(f.state,'docs/FEATURE_REGISTRY.json'),JSON.stringify({schema_version:'3',features:[]}));
  fs.writeFileSync(path.join(f.state,'docs/bugs/BUG_REGISTRY.json'),JSON.stringify({schema_version:'3',bugs:[]}));
  const result=await upgrade(f.roots);
  assert.equal(result.status,'COMPLETE');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'.autopilot/upgrade/current.json'))).phase,'complete');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'.autopilot/install.json'))).packageVersion,'3.0.0-beta.3');
  assert.equal(fs.existsSync(path.join(f.source,'.autopilot')),false);
});
test('unmanaged policy blocks installation before npm changes',async t=>{
  const f=fixture(t);process.env.FAKE_PACKAGE_ROOT=root;
  fs.mkdirSync(path.join(f.state,'.autopilot'),{recursive:true});
  fs.writeFileSync(path.join(f.state,'.autopilot/POLICY.md'),'user owned');
  await assert.rejects(()=>upgrade(f.roots),/Existing unmanaged/);
  assert.equal(fs.existsSync(path.join(f.state,'.autopilot/upgrade/current.json')),false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.source,'package.json'))).devDependencies[name],'3.0.0-beta.2');
  assert.equal(fs.readFileSync(path.join(f.state,'.autopilot/POLICY.md'),'utf8'),'user owned');
});
test('target preview cannot propose paths outside private state',async t=>{
  const f=fixture(t), fakePackage=path.join(f.base,'target');
  for (const part of ['src','bin','templates']) fs.mkdirSync(path.join(fakePackage,part),{recursive:true});
  fs.writeFileSync(path.join(fakePackage,'bin/autopilot.js'),'console.log(JSON.stringify({operations:["../outside"]}));\n');
  process.env.FAKE_PACKAGE_ROOT=fakePackage;
  await assert.rejects(()=>upgrade(f.roots),/Target update preview contains an unsafe path/);
  assert.equal(fs.existsSync(path.join(f.base,'outside')),false);
});
test('doctor failure retains completed migration for separate recovery',async t=>{
  const f=fixture(t);process.env.FAKE_PACKAGE_ROOT=root;
  fs.writeFileSync(path.join(f.state,'AGENTS.md'),'Existing project instructions\n');
  await assert.rejects(()=>upgrade(f.roots),/Target doctor failed/);
  const record=JSON.parse(fs.readFileSync(path.join(f.state,'.autopilot/upgrade/current.json')));
  assert.equal(record.errorStage,'checking-doctor');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'.autopilot/install.json'))).packageVersion,'3.0.0-beta.3');
});
