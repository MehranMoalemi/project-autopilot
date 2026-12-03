import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {verificationPlan} from '../src/verification.js';

test('incremental plans match the consequences of the change and stricter policy',()=>{
  assert.deepEqual(verificationPlan('documentation').checks,['validate affected documentation and references','privacy checks']);
  assert.deepEqual(verificationPlan('application').checks,['affected tests','relevant static checks']);
  for(const risk of ['migration','filesystem','lifecycle']) assert.ok(verificationPlan(risk).checks.includes('integration and recovery tests'));
  for(const risk of ['upgrade','rollback','privacy','security','unknown',undefined]) assert.equal(verificationPlan(risk).tier,'full');
  assert.equal(verificationPlan('documentation','incremental','security').tier,'full');
  for(const boundary of ['pr','release','publication','unrecognized']) assert.equal(verificationPlan('documentation',boundary).tier,'full');
});

test('verification-plan leaves split roots, lock, journal and timestamps unchanged',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'verification-preview-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'source'), state=path.join(root,'state');
  fs.mkdirSync(source);
  const args=[fileURLToPath(new URL('../bin/autopilot.js',import.meta.url)),
    'verification-plan','--risk','documentation','--project',source,'--state-dir',state,'--json'];
  const preview=()=>JSON.parse(spawnSync(process.execPath,args,{encoding:'utf8'}).stdout);
  assert.equal(preview().executed,false);
  assert.equal(fs.existsSync(state),false);
  fs.mkdirSync(path.join(state,'.autopilot'),{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(state,'.autopilot/.update.lock'),'fixture');
  fs.writeFileSync(path.join(state,'.autopilot/journal.json'),'fixture');
  const before=fs.readdirSync(state,{recursive:true}).sort().map(file=>{
    const location=path.join(state,file), stat=fs.statSync(location,{bigint:true});
    return [file,stat.mtimeNs,stat.ctimeNs,stat.isFile()?fs.readFileSync(location):null];
  });
  assert.equal(preview().tier,'documentation');
  const after=fs.readdirSync(state,{recursive:true}).sort().map(file=>{
    const location=path.join(state,file), stat=fs.statSync(location,{bigint:true});
    return [file,stat.mtimeNs,stat.ctimeNs,stat.isFile()?fs.readFileSync(location):null];
  });
  assert.deepEqual(after,before);
});

test('npm inspection runs one suite while normal pack and publication enforce prepack',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'quality-gates-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {scripts:{verify,prepack}}=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url)));
  const scripts={verify,prepack,test:'node suite.cjs',check:'node --version','privacy:check':'node privacy.cjs'};
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'synthetic-verification',version:'1.0.0',scripts}));
  fs.writeFileSync(path.join(root,'suite.cjs'),"require('node:fs').appendFileSync('runs','x');if(process.env.FAIL_SUITE) process.exit(23)");
  fs.writeFileSync(path.join(root,'privacy.cjs'),"if(process.env.FAIL_PRIVACY) process.exit(24)");
  const npm=process.env.npm_execpath || path.resolve(path.dirname(process.execPath),process.platform==='win32'?'node_modules/npm/bin/npm-cli.js':'../lib/node_modules/npm/bin/npm-cli.js');
  const run=(args,fail='',privacy='')=>spawnSync(process.execPath,[npm,...args],{cwd:root,env:{...process.env,FAIL_SUITE:fail,FAIL_PRIVACY:privacy,npm_config_registry:'http://127.0.0.1:1'},encoding:'utf8'});
  const count=()=>fs.readFileSync(path.join(root,'runs'),'utf8').length;
  const verified=run(['run','verify']);
  assert.equal(verified.status,0,verified.stderr);
  assert.equal(count(),1);
  const failedTest=run(['run','verify'],'1');
  assert.notEqual(failedTest.status,0);
  assert.equal(count(),2);
  const failedPrivacy=run(['run','verify'],'','1');
  assert.notEqual(failedPrivacy.status,0);
  assert.equal(count(),3);
  const inspected=run(['pack','--ignore-scripts','--dry-run','--json'],'1');
  assert.equal(inspected.status,0,inspected.stderr);
  assert.ok(JSON.parse(inspected.stdout)[0].files.some(file=>file.path==='package.json'));
  assert.equal(count(),3);
  for(const [idx,args] of [['pack'],['publish','--dry-run']].entries()) {
    const blocked=run(args,'1');
    assert.notEqual(blocked.status,0);
    assert.equal(count(),idx+4);
  }
  assert.ok(!fs.readdirSync(root).some(file=>file.endsWith('.tgz')));
});
