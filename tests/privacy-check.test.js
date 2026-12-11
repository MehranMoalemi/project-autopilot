import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const checker=path.resolve('scripts/privacy-check.mjs');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-privacy-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs'),{recursive:true});
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'privacy-test',version:'1.0.0',files:['docs/']}));
  execFileSync('git',['init','-q',root]);
  return root;
}
function check(root) {
  return execFileSync(process.execPath,[checker],{cwd:root,encoding:'utf8',env:{...process.env,npm_config_cache:path.join(root,'npm-cache')}});
}

test('privacy gate rejects tracked operational data without printing its contents',t=>{
  const root=fixture(t),privateFile=path.join(root,'docs','FEATURE_REGISTRY.json');
  fs.writeFileSync(privateFile,'{"secret":"synthetic-only"}');
  execFileSync('git',['-C',root,'add','docs/FEATURE_REGISTRY.json']);
  assert.throws(()=>check(root),error=>/tracked in Git/.test(error.stderr)&&!error.stderr.includes('synthetic-only'));
});
test('privacy gate rejects a tracked upgrade recovery journal',t=>{
  const root=fixture(t),privateFile=path.join(root,'.autopilot','upgrade','current.json');
  fs.mkdirSync(path.dirname(privateFile),{recursive:true});
  fs.writeFileSync(privateFile,'{"manifestBefore":"synthetic-only"}');
  execFileSync('git',['-C',root,'add','.autopilot/upgrade/current.json']);
  assert.throws(()=>check(root),error=>/tracked in Git/.test(error.stderr)&&!error.stderr.includes('synthetic-only'));
});

test('privacy gate rejects untracked operational data from npm package',t=>{
  const root=fixture(t),privateDir=path.join(root,'docs','visual-report');
  fs.mkdirSync(privateDir);
  fs.writeFileSync(path.join(privateDir,'index.html'),'synthetic-only');
  assert.throws(()=>check(root),error=>/npm package/.test(error.stderr)&&!error.stderr.includes('synthetic-only'));
});

test('privacy gate blocks private intake plans in the Git index and npm package',t=>{
  const root=fixture(t),relative='docs/intake/MASTER_PROMPT/plan.json';
  const file=path.join(root,relative);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'{"text":"synthetic-only"}');
  assert.throws(()=>check(root),error=>/operational state would enter the npm package/.test(error.stderr)&&!error.stderr.includes('synthetic-only'));
  execFileSync('git',['-C',root,'add',relative]);
  assert.throws(()=>check(root),error=>/operational state is tracked in Git/.test(error.stderr)&&!error.stderr.includes('synthetic-only'));
});

test('privacy gate rejects a new document with an innocuous name',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'docs','notes.md'),'synthetic-only');
  assert.throws(()=>check(root),error=>/unreviewed documentation/.test(error.stderr));
});

test('privacy gate blocks a project plan or Registry transaction journal in Git and npm',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'privacy-test',version:'1.0.0',files:['docs/','.autopilot/']}));
  for(const relative of ['docs/project-plans/approval.json','.autopilot/backups/registry-add.json']) {
    const file=path.join(root,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'{"fixture":"synthetic-only"}');
    assert.throws(()=>check(root),error=>/operational state would enter the npm package/.test(error.stderr)&&!error.stderr.includes('synthetic-only'));
    execFileSync('git',['-C',root,'add','-f',relative]);
    assert.throws(()=>check(root),error=>/operational state is tracked in Git/.test(error.stderr)&&!error.stderr.includes('synthetic-only'));
    execFileSync('git',['-C',root,'rm','--cached','--',relative]);
    fs.unlinkSync(file);
  }
});

test('privacy gate rejects sensitive content in an otherwise approved package path',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'docs','README_FA.md'),'API_KEY=synthetic_private_123456789');
  assert.throws(()=>check(root),error=>/sensitive content pattern found in npm package/.test(error.stderr)&&!error.stderr.includes('synthetic_private_123456789'));
});

test('privacy gate rejects sensitive content in a tracked file excluded from npm',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'INTERNAL.md'),'ACCESS_TOKEN=synthetic_private_123456789');
  execFileSync('git',['-C',root,'add','INTERNAL.md']);
  assert.throws(()=>check(root),error=>/sensitive content pattern found in Git index/.test(error.stderr));
});

test('privacy gate fails closed when package inspection fails',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'package.json'),'{invalid-json');
  assert.throws(()=>check(root),error=>/scan failed; package and index could not be verified/.test(error.stderr)&&!error.stderr.includes(root));
});
