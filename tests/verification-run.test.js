import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess, {spawn,spawnSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {fileURLToPath} from 'node:url';
import {verificationRun} from '../src/verification-run.js';

const cli = fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'verification-run-')));
  // A terminated npm descendant can briefly hold the fixture directory open on Windows.
  t.after(()=>fs.promises.rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const sourceRoot=path.join(base,'source'),stateRoot=path.join(base,'state');
  fs.mkdirSync(sourceRoot);fs.mkdirSync(stateRoot,{mode:0o700});
  const save=(root,rel,data)=>{
    const dest=path.join(root,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,typeof data==='string'?data:JSON.stringify(data));
  };
  const registry={features:[{id:'A',title:'Fixture',status:'NOT_STARTED',description:'unsolicited shell text && unknown-command',dependencies:[]}]};
  save(stateRoot,'docs/FEATURE_REGISTRY.json',registry);
  save(stateRoot,'.agent/state.json',{active_task:null});
  const scripts={verify:'node full.cjs','privacy:check':'node privacy.cjs',check:'node static.cjs','test:affected':'node affected.cjs','check:docs':'node docs.cjs'};
  for(const name of ['full','privacy','static','affected','docs'])save(sourceRoot,name+'.cjs','console.log("synthetic private output")');
  const manifest=()=>save(sourceRoot,'package.json',{name:'synthetic-verification',scripts});
  manifest();
  const roots={sourceRoot,stateRoot,split:true};
  const argv=[cli,'verification-run','--project',sourceRoot,'--state-dir',stateRoot,'--json'];
  return {base,sourceRoot,stateRoot,save,registry,scripts,manifest,argv,run:options=>verificationRun(roots,{trustCheckout:true,...options})};
}

test('preview is read-only and unclassified, risky and boundary plans require full verification',async t=>{
  const f=fixture(t);
  for(const options of [{},{risk:'security'},{risk:'filesystem'},{risk:'documentation',boundary:'pr'},{risk:'application',boundary:'integration'}]) {
    const plan=await f.run(options);
    assert.deepEqual(plan.results.map(x=>x.id),['full','privacy']);
    assert.equal(plan.executed,false);assert.equal(plan.status,'PREVIEW');
  }
  assert.deepEqual((await f.run({risk:'documentation'})).results.map(x=>x.id),['docs','privacy']);
  const measured=await f.run({measure:true});
  assert.equal(measured.analytics.metrics.verificationInvocations.value,0);
  assert.equal(measured.analytics.metrics.fileReadOperations.value,3);
  assert.deepEqual(fs.readdirSync(f.stateRoot).sort(),['.agent','docs']);
  assert.equal(fs.readdirSync(f.sourceRoot).length,6);
});

test('project policy raises floor and rejects arbitrary command text',async t=>{
  const f=fixture(t);
  f.save(f.stateRoot,'.autopilot/config.json',{verification:{minimumRisk:'filesystem',requiredChecks:['static']}});
  assert.deepEqual((await f.run({risk:'documentation',minimumRisk:'documentation'})).results.map(x=>x.id),['full','privacy','static']);
  f.save(f.stateRoot,'.autopilot/config.json',{verification:{requiredChecks:['privacy && unknown-command']}});
  await assert.rejects(f.run({execute:true}),/Invalid project verification policy/);
  assert.equal(fs.existsSync(path.join(f.stateRoot,'.autopilot/backups')),false);
  await assert.rejects(f.run({taskId:'A && unknown-command',execute:true}),/requires a task/);
});

test('execution records actual failure privately and skips later checks',async t=>{
  const f=fixture(t);
  f.save(f.sourceRoot,'affected.cjs','console.log("synthetic private output");process.exit(3)');
  const original=fs.readFileSync(path.join(f.stateRoot,'docs/FEATURE_REGISTRY.json'));
  const r=await f.run({risk:'application',execute:true,measure:true});
  assert.equal(r.status,'FAIL');
  assert.deepEqual(r.results.map(v=>v.status),['FAIL','NOT_RUN','NOT_RUN']);
  assert.equal(r.results[0].exitCode,3);
  const proof=fs.readFileSync(path.join(f.stateRoot,r.evidence),'utf8');
  assert.doesNotMatch(proof,/synthetic private output/);
  assert.equal(JSON.parse(proof).status,'FAIL');
  assert.equal(r.analytics.outcome,'FAIL');
  assert.equal(r.analytics.metrics.verificationInvocations.value,1);
  assert.ok(!Object.hasOwn(JSON.parse(proof),'analytics'));
  assert.deepEqual(fs.readFileSync(path.join(f.stateRoot,'docs/FEATURE_REGISTRY.json')),original);
  assert.equal(fs.existsSync(path.join(f.stateRoot,'.autopilot/.update.lock')),false);
});

test('CLI requires explicit execution and successful run records every executed result',t=>{
  const f=fixture(t);
  const invalid=spawnSync(process.execPath,[...f.argv,'--execute','--dry-run'],{encoding:'utf8'});
  assert.equal(invalid.status,1);
  const r=spawnSync(process.execPath,[...f.argv,'--execute','--trust-checkout','--risk','documentation','--measure'],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).results.map(check=>check.status),['PASS','PASS']);
  assert.equal(JSON.parse(r.stdout).analytics.metrics.verificationInvocations.value,2);
  assert.doesNotMatch(r.stdout,/synthetic private output/);
});

test('output limit terminates a noisy check and blocks subsequent checks',async t=>{
  const f=fixture(t);
  f.save(f.sourceRoot,'full.cjs','process.stdout.write(Buffer.alloc(3*1024*1024,65));setInterval(()=>{},1000)');
  const r=await f.run({execute:true});
  assert.equal(r.status,'OUTPUT_LIMIT');
  assert.equal(r.results[1].status,'NOT_RUN');
});

test('interruption stops execution and records remaining checks as NOT_RUN',async t=>{
  const f=fixture(t);
  if(process.platform==='win32'){t.skip('POSIX signal delivery test');return;}
  f.save(f.sourceRoot,'full.cjs','require("fs").writeFileSync("started","yes");setInterval(()=>{},1000)');
  const child=spawn(process.execPath,[...f.argv,'--execute','--trust-checkout','--measure'],{stdio:['ignore','pipe','pipe']});
  let output='';
  child.stdout.on('data',chunk=>{output+=chunk});
  const exit=new Promise(resolve=>child.once('close',resolve));
  try {
    const start=Date.now();
    while(!fs.existsSync(path.join(f.sourceRoot,'started')) && Date.now()-start<5000) await new Promise(resolve=>setTimeout(resolve,25));
    assert.ok(fs.existsSync(path.join(f.sourceRoot,'started')));
    child.kill('SIGINT');
    assert.equal(await exit,1);
    const r=JSON.parse(output);
    assert.equal(r.status,'INTERRUPTED');
    assert.equal(r.analytics.metrics.verificationInvocations.value,1);
    assert.equal(r.results[1].status,'NOT_RUN');
  } finally {child.kill();}
});

test('missing focused scripts escalate to full and missing mandatory privacy blocks',async t=>{
  const f=fixture(t);
  delete f.scripts['check:docs'];
  f.manifest();
  const fallback=await f.run({risk:'documentation'});
  assert.equal(fallback.tier,'full');
  assert.deepEqual(fallback.results.map(entry=>entry.id),['full','privacy']);
  delete f.scripts['privacy:check'];
  f.manifest();
  const blocked=await f.run({execute:true});
  assert.equal(blocked.status,'BLOCKED');
  assert.equal(blocked.executed,false);
  assert.equal(fs.existsSync(path.join(f.stateRoot,'.autopilot')),false);
});

test('explicit lean mode blocks missing focused scripts without running full checks, while stronger gates remain',async t=>{
  const f=fixture(t);
  f.save(f.stateRoot,'.autopilot/config.json',{documentation:{mode:'lean'}});
  delete f.scripts['test:affected'];
  delete f.scripts['check:docs'];
  f.manifest();
  for (const [risk,tier,missing] of [['application','application','affected'],['documentation','documentation','docs']]) {
    const preview=await f.run({risk,measure:true});
    assert.equal(preview.status,'BLOCKED');
    assert.equal(preview.tier,tier);
    assert.ok(preview.blockers.includes(`Missing project script for ${missing}`));
    assert.ok(!preview.results.some(entry=>entry.id==='full'));
    const execution=await f.run({risk,execute:true,measure:true});
    assert.equal(execution.executed,false);
    assert.equal(execution.analytics.metrics.verificationInvocations.value,0);
    assert.ok(execution.results.every(entry=>entry.status==='NOT_RUN'));
    assert.equal(fs.existsSync(path.join(f.stateRoot,'.autopilot/backups')),false);
  }
  for(const opts of [{risk:'application',boundary:'pr'},{risk:'privacy'},{risk:'application',minimumRisk:'security'},{}]) {
    const preview=await f.run(opts);
    assert.equal(preview.status,'PREVIEW');
    assert.deepEqual(preview.results.map(entry=>entry.id),['full','privacy']);
  }
  f.save(f.stateRoot,'.autopilot/config.json',{documentation:{mode:'lean'},verification:{requiredChecks:['full']}});
  const required=await f.run({risk:'application'});
  assert.deepEqual(required.results.map(entry=>entry.id),['full','privacy']);
  assert.equal(required.status,'PREVIEW');
  delete f.scripts['privacy:check'];f.manifest();
  assert.equal((await f.run({risk:'security',execute:true})).status,'BLOCKED');
});

test('npm executes only the planned source package even when workspaces are configured',async t=>{
  const f=fixture(t);
  f.save(f.sourceRoot,'package.json',{name:'synthetic-verification',scripts:f.scripts,workspaces:['packages/child']});
  f.save(f.sourceRoot,'packages/child/package.json',{name:'child',scripts:{'check:docs':'node -e "process.exit(42)"','privacy:check':'node -e "process.exit(43)"'}});
  f.save(f.sourceRoot,'.npmrc','workspaces=true\n');
  const result=await f.run({risk:'documentation',execute:true});
  assert.deepEqual(result.results.map(entry=>entry.status),['PASS','PASS']);
});

test('checkout consent and an evidence target that is a file prevent execution',async t=>{
  const f=fixture(t);
  const untrusted=spawnSync(process.execPath,[...f.argv,'--execute','--measure'],{encoding:'utf8'});
  const blocked=JSON.parse(untrusted.stdout);
  assert.equal(blocked.status,'BLOCKED');
  assert.equal(blocked.analytics.metrics.verificationInvocations.value,0);
  assert.equal(fs.existsSync(path.join(f.stateRoot,'.autopilot')),false);
  f.save(f.stateRoot,'.autopilot/backups/verification','occupied');
  assert.equal((await f.run({execute:true})).status,'BLOCKED');
  assert.equal(fs.existsSync(path.join(f.stateRoot,'.autopilot/.update.lock')),false);
});

test('a failed launch counts once and stops later checks',async t=>{
  const f=fixture(t);
  const original=childProcess.spawn;
  t.mock.method(childProcess,'spawn',(command,args,options)=>original(command,args,{
    ...options,cwd:path.join(f.base,'missing-launch-directory'),
  }));
  syncBuiltinESMExports();
  try {
    const result=await f.run({execute:true,measure:true});
    assert.equal(result.status,'SPAWN_ERROR');
    assert.equal(result.analytics.metrics.verificationInvocations.value,1);
    assert.deepEqual(result.results.map(entry=>entry.status),['SPAWN_ERROR','NOT_RUN']);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('both deadlines stop a running check and mark cleanup as unverified',async t=>{
  for(const [timeout,status] of [[600000,'TIMEOUT'],[900000,'DEADLINE_EXCEEDED']]){
    const f=fixture(t);
    f.save(f.sourceRoot,'full.cjs','setInterval(()=>{},1000)');
    const set=globalThis.setTimeout;
    globalThis.setTimeout=(fn,ms,...args)=>set(fn,ms===timeout?100:ms,...args);
    try {
      const result=await f.run({execute:true,measure:true});
      assert.equal(result.status,status);
      assert.equal(result.analytics.metrics.verificationInvocations.value,1);
      assert.equal(result.results[0].cleanup,'DESCENDANT_TERMINATION_UNVERIFIED');
      assert.equal(result.results[1].status,'NOT_RUN');
    } finally {globalThis.setTimeout=set;}
  }
});
