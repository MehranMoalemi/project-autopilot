import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {apply, sha} from '../src/project.js';
import {intake} from '../src/intake.js';

const cli = fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
const from = 'design.md';
const original = Buffer.from('\ufeff# Goals\r\nثبت سفارش\r\n\r\n# Requirements\r\n- ذخیرهٔ سفارش\r\n- مشاهدهٔ سفارش\r\n');

function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-intake-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const project = path.join(base,'project');
  const state = path.join(base,'private');
  fs.mkdirSync(project);
  apply(state,{init:true});
  const input = path.join(project,from);
  fs.writeFileSync(input,original);
  const ops = ['docs/FEATURE_REGISTRY.json','.agent/state.json','docs/progress/PROJECT_STATUS.md'];
  const hashes = ()=>ops.map(file=>sha(fs.readFileSync(path.join(state,file))));
  const snapshot = ()=>fs.readdirSync(base,{recursive:true}).sort().map(relative=>{
    const file = path.join(base,relative);
    const stat = fs.lstatSync(file);
    return [relative,stat.mode,stat.isFile()?sha(fs.readFileSync(file)):null];
  });
  const archive = path.join(state,'docs/intake/MASTER_PROMPT');
  const run = options=>intake(project,state,{from,...options});
  const command = (...args)=>spawnSync(process.execPath,[cli,'intake','--project',project,'--state-dir',state,'--json',...args],
    {encoding:'utf8',timeout:8000,input:'bootstrap\n'});
  return {project,state,input,hashes,snapshot,archive,run,command};
}

test('preview is deterministic and read-only, with source-linked candidates and review fields',t=>{
  const f = fixture(t);
  const before = f.snapshot();
  const result = f.command('--from',from);
  assert.equal(result.status,0,result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.status,'PREVIEW');
  assert.equal(value.wrote,false);
  assert.equal(value.plan.status,'DRAFT');
  assert.equal(value.plan.humanReview,'REQUIRED');
  assert.equal(value.plan.sourceSections.goals[0].source.startLine,2);
  assert.equal(value.plan.sourceSections.requirements.length,2);
  for (const [i,item] of value.plan.recommendations.candidates.entries()) {
    assert.deepEqual(item.source,{sha256:sha(original),startLine:i+5,endLine:i+5});
    assert.equal(item.requirementId,value.plan.sourceSections.requirements[i].id);
    assert.equal(item.dependencies,null);
    assert.equal(item.priority,'UNCLASSIFIED');
    assert.equal(item.mvp,'UNCLASSIFIED');
    assert.ok(item.openQuestions.length && item.acceptanceCriteria.length);
  }
  assert.equal(f.command('--from',from,'--dry-run').stdout,result.stdout);
  assert.ok(!result.stdout.includes('سفارش') && !result.stdout.includes(f.state));
  assert.deepEqual(f.snapshot(),before);
});

test('explicit bootstrap preserves BOM, CRLF and Persian bytes and repeats as a no-op',t=>{
  const f = fixture(t);
  const baseline = f.hashes();
  const result = f.command('--from',from,'--bootstrap');
  assert.equal(result.status,0,result.stdout);
  assert.equal(JSON.parse(result.stdout).status,'ARCHIVED');
  assert.ok(!result.stdout.includes('سفارش'));
  const archived = path.join(f.archive,'ORIGINAL_PROJECT_PROMPT.md');
  assert.deepEqual(fs.readFileSync(archived),original);
  const receipt = JSON.parse(fs.readFileSync(path.join(f.archive,'receipt.json')));
  assert.deepEqual(receipt,{schema:1,sourceName:from,sha256:sha(original),bytes:original.length});
  const plan = JSON.parse(fs.readFileSync(path.join(f.archive,'plan.json')));
  assert.equal(plan.sourceSections.requirements[0].text,'- ذخیرهٔ سفارش');
  if(process.platform!=='win32') assert.equal(fs.statSync(archived).mode & 0o777,0o600);
  const before = f.snapshot();
  assert.equal(f.run({bootstrap:true}).status,'UNCHANGED');
  assert.deepEqual(f.snapshot(),before);
  assert.deepEqual(f.hashes(),baseline);
  assert.ok(!fs.existsSync(path.join(f.project,'docs')));
  fs.appendFileSync(f.input,'changed');
  assert.equal(f.run({bootstrap:true}).code,'ARCHIVE_CONFLICT');
  assert.deepEqual(fs.readFileSync(archived),original);
});

test('input errors and suspected credentials never write or disclose content',t=>{
  const f = fixture(t);
  assert.equal(f.run({from:'absent.txt'}).code,'INPUT_MISSING');
  assert.equal(f.run({from:'../design.md'}).code,'UNSAFE_INPUT');
  assert.equal(f.run({from:'design.pdf'}).code,'UNSUPPORTED_INPUT_TYPE');
  for (const [bytes,code] of [
    ['\ufeff  \r\n','EMPTY_INPUT'],[Buffer.from([0xc0,0xaf]),'INVALID_ENCODING'],
    ['heading\0binary','INVALID_TEXT'],[Buffer.alloc(256*1024+1),'INPUT_TOO_LARGE'],
    ['- draft\n'.repeat(201),'PLAN_LIMIT_EXCEEDED'],
    ['password: syntheticCredentialValue','SECRET_REVIEW_REQUIRED'],
  ]) {
    fs.writeFileSync(f.input,bytes);
    const before = f.snapshot();
    const result = f.command('--from',from,'--bootstrap');
    assert.equal(result.status,2);
    assert.deepEqual(JSON.parse(result.stdout),{status:'BLOCKED',code,wrote:false});
    assert.equal(result.stderr,'');
    assert.deepEqual(f.snapshot(),before);
  }
});

test('rejects symlink escapes in input and destination',t=>{
  const f = fixture(t);
  const link = path.join(f.project,'link.md');
  try { fs.symlinkSync(f.input,link,'file'); }
  catch(error) {
    if(process.platform==='win32' && ['EPERM','EACCES'].includes(error.code)) return t.skip('Windows symlink permission unavailable');
    throw error;
  }
  assert.equal(f.run({from:'link.md',bootstrap:true}).code,'UNSAFE_INPUT');
  fs.symlinkSync(f.project,f.archive,process.platform==='win32'?'junction':'dir');
  const before = f.snapshot();
  assert.equal(f.run({bootstrap:true}).code,'ARCHIVE_CONFLICT');
  assert.deepEqual(f.snapshot(),before);
});

test('rejects invalid authorization syntax and requires an explicit managed split root',t=>{
  const f = fixture(t);
  const before = f.snapshot();
  for (const args of [[],['--from',from,'--bootstrap','--dry-run'],['--from',from,'--from',from],['--from',from,'--apply']]) {
    const result=f.command(...args);
    assert.equal(result.status,2);
    assert.equal(JSON.parse(result.stdout).code,'INVALID_OPTION');
  }
  assert.equal(intake(f.project,undefined,{from,bootstrap:true}).code,'PRIVATE_STATE_REQUIRED');
  assert.equal(intake(f.project,f.state+'-missing',{from,bootstrap:true}).code,'MANAGED_STATE_REQUIRED');
  assert.deepEqual(f.snapshot(),before);
});

test('blocks existing legacy originals, corrupt receipts, locks and pending recovery',t=>{
  const f = fixture(t);
  const legacy = path.join(path.dirname(f.archive),'ORIGINAL_PROJECT_PROMPT.md');
  fs.writeFileSync(legacy,'legacy');
  assert.equal(f.run({bootstrap:true}).code,'ARCHIVE_CONFLICT');
  assert.equal(fs.readFileSync(legacy,'utf8'),'legacy');
  fs.unlinkSync(legacy);
  const lock = path.join(f.state,'.autopilot/.update.lock');
  const journal = path.join(f.state,'.autopilot/backups/task-transition.json');
  fs.mkdirSync(path.dirname(journal),{recursive:true});
  for (const [file,data] of [[lock,'foreign lock'],[journal,'{"status":"pending"}']]) {
    fs.writeFileSync(file,data);
    const before = f.snapshot();
    assert.equal(f.run({bootstrap:true}).code,'OPERATION_BLOCKED');
    assert.deepEqual(f.snapshot(),before);
    fs.unlinkSync(file);
  }
  assert.equal(f.run({bootstrap:true}).status,'ARCHIVED');
  fs.writeFileSync(path.join(f.archive,'receipt.json'),JSON.stringify({schema:1,bytes:original.length,sha256:'0'.repeat(64)}));
  const before=f.snapshot();
  assert.equal(f.run({bootstrap:true}).code,'ARCHIVE_CONFLICT');
  assert.deepEqual(f.snapshot(),before);
});

test('failed publication leaves the original destination absent and releases the lock',t=>{
  const f = fixture(t);
  const before = f.snapshot();
  const rename = fs.renameSync;
  fs.renameSync = (source,target)=>{
    if(target===f.archive) throw new Error('synthetic rename failure');
    return rename(source,target);
  };
  try {
    assert.equal(f.run({bootstrap:true}).code,'ARCHIVE_WRITE_FAILED');
    assert.deepEqual(f.snapshot(),before);
  } finally { fs.renameSync = rename; }
  assert.equal(f.run({bootstrap:true}).status,'ARCHIVED');
});
