import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {apply} from '../src/project.js';
import {documentationPlan} from '../src/documentation.js';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'documentation-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}

test('existing adoption and custom mode settings survive repeated updates',t=>{
  const root=fixture(t), agents=path.join(root,'AGENTS.md');
  fs.writeFileSync(agents,'Select MVP-first. Keep a weekly report.\n');
  apply(root);
  assert.equal(documentationPlan(root).mode,'existing');
  assert.match(fs.readFileSync(agents,'utf8'),/^Select MVP-first\. Keep a weekly report\./);
  const config=path.join(root,'.autopilot/config.json');
  for(const [mode,records] of [['standard',['checkpoint','progress-summary']],['comprehensive',['checkpoint','progress-summary']]]) {
    const bytes=JSON.stringify({profile:'lean',documentation:{mode},custom:true});
    fs.writeFileSync(config,bytes);
    assert.deepEqual(documentationPlan(root,'milestone').records,records);
    assert.equal(apply(root).changed,false);
    assert.equal(fs.readFileSync(config,'utf8'),bytes);
  }
});

test('synthetic agent applies changed facts only and recovers from registry and checkpoint',t=>{
  const root=fixture(t);
  apply(root,{init:true});
  const files={
    registry:'docs/FEATURE_REGISTRY.json',checkpoint:'.agent/state.json',
    specification:'docs/PROJECT_SPECIFICATION.md',progress:'docs/progress/PROJECT_STATUS.md',
    incomplete:'docs/progress/INCOMPLETE_FEATURES.md',
  };
  const registry={schema_version:'3',features:[{id:'F-101',status:'DONE',history:['decision retained']}]};
  const changes={registry:JSON.stringify(registry),checkpoint:JSON.stringify({active_task:null,next_task:null,phase:'review'}),
    specification:'A scoped requirement change.\n',progress:'Task completed\n',incomplete:'None pending\n'};
  function applyScenario(records) {
    let reads=0,writes=0;
    for(const key of records) {
      const file=path.join(root,files[key]);
      reads++;
      if(fs.readFileSync(file,'utf8')!==changes[key]) {fs.writeFileSync(file,changes[key]);writes++;}
    }
    return {reads,writes};
  }
  const plan=event=>documentationPlan(root,event).records;
  assert.deepEqual(applyScenario(plan('no-change')),{reads:0,writes:0});
  const initial=Object.fromEntries(Object.entries(files).map(([k,f])=>[k,fs.readFileSync(path.join(root,f))]));
  // Baseline models a project that refreshed both derived views after every task.
  assert.deepEqual(applyScenario(['registry','checkpoint','progress','incomplete']),{reads:4,writes:4});
  for(const [k,bytes] of Object.entries(initial)) fs.writeFileSync(path.join(root,files[k]),bytes);
  assert.deepEqual(applyScenario(plan('task-completed')),{reads:2,writes:2});
  for(const key of ['specification','progress','incomplete']) assert.deepEqual(fs.readFileSync(path.join(root,files[key])),initial[key]);
  assert.deepEqual(applyScenario(plan('task-completed')),{reads:2,writes:0});
  assert.deepEqual(applyScenario(plan('specification-changed')),{reads:1,writes:1});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,files.registry))),registry);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,files.checkpoint))).phase,'review');
});

test('init preserves documentation behavior when only a legacy checkpoint remains',t=>{
  const root=fixture(t);
  fs.mkdirSync(path.join(root,'.agent'));
  const checkpoint=path.join(root,'.agent/state.json');
  fs.writeFileSync(checkpoint,'{"active_task":"F-101"}');
  apply(root,{init:true});
  assert.equal(documentationPlan(root).mode,'existing');
  assert.equal(fs.readFileSync(checkpoint,'utf8'),'{"active_task":"F-101"}');
});

test('missing and future modes delegate across updates and preserve user instructions',t=>{
  const root=fixture(t);
  const agents=path.join(root,'AGENTS.md');
  const custom='  MVP first.\r\nPreserve the weekly report.\r\n';
  fs.writeFileSync(agents,custom);
  apply(root);
  fs.appendFileSync(agents,'\r\nLocal instructions after the bridge.\r\n');
  const adopted=fs.readFileSync(agents);
  assert.ok(adopted.subarray(0,Buffer.byteLength(custom)).equals(Buffer.from(custom)));
  for(const settings of [{profile:'lean'},{documentation:{mode:'future'}}]) {
    const config=path.join(root,'.autopilot/config.json');
    const bytes=JSON.stringify(settings);
    fs.writeFileSync(config,bytes);
    apply(root);
    assert.deepEqual(fs.readFileSync(agents),adopted);
    assert.equal(fs.readFileSync(config,'utf8'),bytes);
    assert.deepEqual(documentationPlan(root,'task-completed'),{mode:'existing',event:'task-completed',records:null});
  }
});

test('documentation-plan CLI leaves split roots, lock and recovery metadata unchanged',t=>{
  const root=fixture(t);
  const source=path.join(root,'source'), state=path.join(root,'state');
  fs.mkdirSync(source);
  const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
  const roots=['--project',source,'--state-dir',state,'--json'];
  const args=[cli,'documentation-plan',...roots,'--event','task-completed'];
  const preview=()=>JSON.parse(execFileSync(process.execPath,args,{encoding:'utf8'}));
  assert.equal(preview().mode,'existing');
  assert.equal(fs.existsSync(state),false);
  apply(state,{init:true});
  fs.writeFileSync(path.join(state,'.autopilot/.update.lock'),'synthetic lock');
  function snapshot(file) {
    const stat=fs.statSync(file,{bigint:true});
    const contents=stat.isDirectory()
      ? Object.fromEntries(fs.readdirSync(file).map(name=>[name,snapshot(path.join(file,name))]))
      : fs.readFileSync(file);
    return [stat.mtimeNs,stat.ctimeNs,contents];
  }
  const before=snapshot(root);
  assert.deepEqual(preview(),{mode:'lean',event:'task-completed',records:['registry','checkpoint']});
  for(const command of ['status','next','resume-plan']) {
    JSON.parse(execFileSync(process.execPath,[cli,command,...roots],{encoding:'utf8'}));
  }
  assert.deepEqual(snapshot(root),before);
});
