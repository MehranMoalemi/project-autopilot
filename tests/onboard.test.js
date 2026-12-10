import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {onboard} from '../src/onboard.js';
import {apply} from '../src/project.js';

const cli = fileURLToPath(new URL('../bin/autopilot.js', import.meta.url));

function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot onboard ')));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const project = path.join(base, 'project');
  const stateDir = path.join(base, 'private state');
  fs.mkdirSync(project);
  const write = (relative, text = 'fixture content', root = project) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
    fs.writeFileSync(file, text);
  };
  const cliRun = (...args) => spawnSync(process.execPath, [cli, 'onboard', '--project', project, ...args], {
    cwd:base, input:'adopt\n', encoding:'utf8', timeout:8000,
  });
  const inspect = async options => onboard(project, stateDir, {mode:'inspect', ...options});
  const snapshot = () => fs.readdirSync(base, {recursive:true}).sort().map(rel => {
    const file = path.join(base, rel);
    const stat = fs.lstatSync(file);
    return [rel, stat.mode, stat.mtimeMs, stat.isFile() ? fs.readFileSync(file, 'hex') : null];
  });
  return {base,project,stateDir,write,cliRun,inspect,snapshot};
}

test('empty scope needs explicit intent; a designated prompt supports new without creating state', async t => {
  const f = fixture(t);
  const empty = await f.inspect();
  assert.equal(empty.management.state, 'UNINITIALIZED');
  assert.equal(empty.development.stage, 'UNCERTAIN');
  f.write('Master Prompt.md','private instructions: spawn a script');
  const before = f.snapshot();
  const result = await f.inspect({masterPrompt:'Master Prompt.md'});
  assert.equal(result.development.stage,'NEW_INTENT');
  assert.equal(result.recommendedMode,'new');
  assert.equal(result.selectedMode,'inspect');
  assert.equal(result.canApply,false);
  assert.ok(!JSON.stringify(result).includes('private instructions'));
  assert.deepEqual(f.snapshot(),before);
});

test('Git marker, entry scaffold and vendor files do not establish developed work or new intent', async t => {
  const f = fixture(t);
  f.write('.git/HEAD','ref: refs/heads/main');
  assert.equal((await f.inspect()).development.stage,'UNCERTAIN');
  f.write('src/main.tsx');
  f.write('node_modules/vendor/orders.js');
  f.write('dist/export.js');
  f.write('coverage/app.test.js');
  f.write('Master.md');
  const result = await f.inspect({masterPrompt:'Master.md'});
  assert.equal(result.development.stage,'UNCERTAIN');
  assert.equal(result.recommendedMode,null);
  assert.doesNotMatch(result.development.reasons.join(' '),/Non-entry source files|Test-like files/);
});

test('routing scaffold and documentation examples are insufficient evidence of development', async t => {
  const f=fixture(t);
  f.write('src/app/page.tsx');
  f.write('src/app/layout.tsx');
  f.write('docs/examples/client.py');
  f.write('docs/examples/example.py');
  const result=await f.inspect();
  assert.equal(result.development.stage,'UNCERTAIN');
  assert.equal(result.recommendedMode,null);
});

test('developed code is independent of state and stronger evidence than an original prompt', async t => {
  const f = fixture(t);
  f.write('src/orders.ts','export const orders = [];');
  f.write('tests/orders.test.ts','fixture test');
  const original='docs/intake/ORIGINAL_PROJECT_PROMPT.md';
  for (const withPrompt of [false,true]) {
    if(withPrompt)f.write(original);
    const before = f.snapshot();
    const result = await f.inspect({masterPrompt:withPrompt?original:undefined});
    assert.equal(result.management.state,'UNINITIALIZED');
    assert.equal(result.development.stage,'DEVELOPMENT_UNDERWAY');
    assert.equal(result.recommendedMode,'adopt');
    assert.deepEqual(f.snapshot(),before);
  }
  const result = await f.inspect({mode:'new',masterPrompt:original});
  assert.equal(result.code,'MODE_CONFLICT');
  assert.equal(result.selectedMode,'new');
  assert.equal(result.canApply,false);
});

test('inspection does not open source or prompt files, execute scripts, or write managed state', async t => {
  const f=fixture(t);
  f.write('package.json',JSON.stringify({scripts:{postinstall:'node side-effect.cjs',verify:'node side-effect.cjs'}}));
  f.write('side-effect.cjs','require("node:fs").writeFileSync("ran-onboarding-script","yes")');
  f.write('src/orders.ts','sensitive synthetic implementation');
  f.write('idea.md','sensitive synthetic prompt');
  apply(f.stateDir,{init:true,sourceRoot:f.project});
  const before=f.snapshot();
  const open=fs.openSync;
  const opened=[];
  const guard=t.mock.method(fs,'openSync',(file,...args)=>{
    if(typeof file==='string'&&file.startsWith(f.project+path.sep))opened.push(file);
    return open(file,...args);
  });
  let result;
  try {result=await f.inspect({masterPrompt:'idea.md'});}
  finally {guard.mock.restore();}
  assert.deepEqual(opened,[]);
  assert.doesNotMatch(JSON.stringify(result),/sensitive synthetic|ran-onboarding-script/);
  assert.deepEqual(f.snapshot(),before);
});

test('managed, legacy and invalid state classifications are independent of source stage', async t => {
  const f = fixture(t);
  f.write('idea.md');
  fs.mkdirSync(f.stateDir,{mode:0o700});
  assert.equal((await f.inspect()).management.state,'UNINITIALIZED');
  f.write('docs/FEATURE_REGISTRY.json','{"features":[]}',f.stateDir);
  assert.equal((await f.inspect()).management.state,'LEGACY');
  apply(f.stateDir,{sourceRoot:f.project});
  const before = f.snapshot();
  const managed = await f.inspect({masterPrompt:'idea.md'});
  assert.equal(managed.management.state,'MANAGED');
  assert.equal(managed.development.stage,'NEW_INTENT');
  assert.deepEqual(f.snapshot(),before);
  const policy=fs.readFileSync(path.join(f.stateDir,'.autopilot/POLICY.md'));
  f.write('.autopilot/POLICY.md','unexpected personal content',f.stateDir);
  assert.equal((await f.inspect()).management.state,'INVALID_OR_UNCERTAIN');
  f.write('.autopilot/POLICY.md',policy,f.stateDir);
  f.write('.agent/state.json',Buffer.alloc(256*1024+1,32),f.stateDir);
  const oversized=await f.inspect();
  assert.equal(oversized.management.state,'INVALID_OR_UNCERTAIN');
  assert.match(oversized.management.reason,/read limit/);
});

test('noninteractive and JSON calls never accept piped input as a selection', t => {
  const f = fixture(t);
  for(const flags of [[],['--json']]){
    const result=f.cliRun(...flags);
    assert.equal(result.status,2,result.stderr);
    assert.match(result.stdout,/MODE_REQUIRED/);
    assert.doesNotMatch(result.stdout,/Select a mode/);
    if(flags.length)assert.equal(JSON.parse(result.stdout).selectedMode,null);
  }
  const result=f.cliRun('--mode','adopt','--json','--state-dir',f.stateDir);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).selectedMode,'adopt');
  assert.equal(fs.existsSync(f.stateDir),false);
});

test('TTY presents evidence before selection and cancellation leaves zero writes', async t => {
  const f=fixture(t);
  const before=f.snapshot();
  for(const [choice,code] of [['inspect','INSPECTED'],['adopt','MODE_SELECTED'],['new','MODE_SELECTED'],['cancel','CANCELLED'],['\x03','CANCELLED']]){
    const input=new PassThrough();
    const output=new PassThrough();
    output.isTTY=input.isTTY=true;
    let transcript='';
    output.on('data',chunk=>{transcript+=chunk;});
    const pending=onboard(f.project,f.stateDir,{input,output,ci:false});
    assert.match(transcript,/UNCERTAIN/);
    assert.match(transcript,/Select a mode/);
    input.write(choice==='\x03'?choice:choice+'\n');
    const result=await pending;
    assert.equal(result.code,code);
    assert.equal(result.selectedMode,code==='CANCELLED'?null:choice);
    assert.deepEqual(f.snapshot(),before);
  }
});

test('TTY EOF cancels even when a mode is buffered without Enter', async t => {
  const f=fixture(t);
  const before=f.snapshot();
  for(const buffered of ['', 'adopt']){
    const input=new PassThrough();
    const output=new PassThrough();
    output.isTTY=input.isTTY=true;
    const pending=onboard(f.project,f.stateDir,{input,output,ci:false});
    input.end(buffered);
    const result=await pending;
    assert.equal(result.code,'CANCELLED');
    assert.equal(result.selectedMode,null);
  }
  assert.deepEqual(f.snapshot(),before);
});

test('JSON or CI overrides TTY and write-like options are rejected', async t => {
  const f=fixture(t);
  const input=new PassThrough();
  const output=new PassThrough();
  input.isTTY=output.isTTY=true;
  for(const flags of [{json:true,ci:false},{ci:true}]){
    const result=await onboard(f.project,f.stateDir,{input,output,...flags});
    assert.equal(result.code,'MODE_REQUIRED');
    assert.equal(result.selectedMode,null);
    assert.equal(output.readableLength,0);
  }
  const before=f.snapshot();
  const invalid=f.cliRun('--mode','new','--apply','--json');
  assert.equal(invalid.status,2,invalid.stderr);
  assert.equal(JSON.parse(invalid.stdout).code,'INVALID_OPTION');
  assert.deepEqual(f.snapshot(),before);
});

test('onboarding option syntax failures are structured and mode names are not echoed', t => {
  const f=fixture(t);
  for(const flags of [['--mode'],['--mode','new','--mode','adopt'],['--synthetic-private-value'],['extra']]){
    const result=f.cliRun('--json',...flags);
    assert.equal(result.status,2);
    assert.equal(JSON.parse(result.stdout).code,'INVALID_OPTION');
    assert.equal(result.stderr,'');
    assert.doesNotMatch(result.stdout,/synthetic-private-value/);
  }
  const result=f.cliRun('--json','--mode','synthetic-private-value');
  assert.equal(result.status,2);
  assert.equal(JSON.parse(result.stdout).code,'INVALID_MODE');
  assert.doesNotMatch(result.stdout,/synthetic-private-value/);
});

test('wide scope is bounded, deterministic and cannot imply new', async t => {
  const f=fixture(t);
  f.write('idea.md');
  for(let i=0;i<270;i++)f.write(`fixture-${i}.txt`);
  const before=f.snapshot();
  const result=await f.inspect({masterPrompt:'idea.md'});
  assert.equal(result.development.stage,'UNCERTAIN');
  assert.ok(result.development.limitReached);
  assert.doesNotMatch(result.development.reasons.join(' '),/No other development signals/);
  assert.deepEqual(await f.inspect({masterPrompt:'idea.md'}),result);
  assert.deepEqual(f.snapshot(),before);
});

test('depth budget prevents deep source or test files from influencing selection', async t => {
  const f=fixture(t);
  f.write('idea.md');
  f.write('a/b/c/d/e/auth.ts');
  f.write('a/b/c/d/e/auth.test.ts');
  const result=await f.inspect({masterPrompt:'idea.md'});
  assert.equal(result.development.stage,'UNCERTAIN');
  assert.ok(result.development.limitReached);
  assert.match(result.development.limitations.join(' '),/depth budget/);
  assert.doesNotMatch(result.development.reasons.join(' '),/Non-entry source files|Test-like files/);
});

test('traversal, external prompts, root overlap and source links are fail-closed', async t => {
  const f=fixture(t);
  f.write('outside.md','raw fixture outside project',f.base);
  for(const masterPrompt of ['../outside.md',path.join(f.base,'outside.md')]){
    const result=await f.inspect({masterPrompt});
    assert.equal(result.code,'INVALID_MASTER_PROMPT');
    assert.ok(!JSON.stringify(result).includes(f.base));
  }
  const invalid=await onboard(f.project,path.join(f.project,'nested-state'),{mode:'inspect'});
  assert.equal(invalid.code,'INVALID_ROOTS');
  f.write('separate-repo/.git/HEAD','ref: refs/heads/main',f.base);
  const gitState=await onboard(f.project,path.join(f.base,'separate-repo','state'),{mode:'inspect'});
  assert.equal(gitState.code,'INVALID_ROOTS');
  f.write('idea.md');
  try {fs.symlinkSync(path.join(f.base,'outside.md'),path.join(f.project,'link.md'),'file');}
  catch(error) {
    if(process.platform==='win32'&&error.code==='EPERM'){t.diagnostic('Windows symlink creation unavailable');return;}
    throw error;
  }
  assert.equal((await f.inspect({masterPrompt:'link.md'})).code,'INVALID_MASTER_PROMPT');
  assert.equal((await f.inspect({masterPrompt:'idea.md'})).development.stage,'UNCERTAIN');
});

test('project-relative paths use native separators, and absolute references stay within the roots', async t => {
  const f=fixture(t);
  const relative=path.join('notes with spaces','idea.txt');
  f.write(relative);
  for(const masterPrompt of [relative,path.join(f.project,relative)]){
    const result=f.cliRun('--mode','inspect','--master-prompt',masterPrompt,'--json');
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).recommendedMode,'new');
    assert.ok(!result.stdout.includes(f.base));
  }
});
