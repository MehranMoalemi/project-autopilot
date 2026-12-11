import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {apply,sha} from '../src/project.js';
import {intake} from '../src/intake.js';
import {projectPlan} from '../src/project-plan.js';
import {applyProjectPlan} from '../src/project-apply.js';
import {registryAdd} from '../src/registry-add.js';
import {acquireOperationLock} from '../src/operation-lock.js';
import {resumePlan} from '../src/resume-plan.js';

const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
const spec='- [REQ-1] Save orders\n';
const registryText='{ "schema_version":3, "features":[{"id":"PREVIOUS","status":"DONE","opaque":9007199254740993} ], "other":[1,2] }\r\n';

function fixture(t,mode='new') {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-apply-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const project=path.join(base,'project'),state=path.join(base,'private');
  fs.mkdirSync(project);
  apply(state,{init:true});
  const put=(root,relative,data)=>{
    const file=path.join(root,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));
    return file;
  };
  const privateFile=(file,data)=>put(state,`docs/project-plans/${file}`,data);
  const git=(...args)=>execFileSync('git',['-C',project,...args],{stdio:'pipe'});
  const options={mode,prepareApply:true};
  if(mode==='new') {
    const prompt=put(base,'spec.md',spec);
    assert.equal(intake(project,state,{from:prompt,bootstrap:true}).status,'ARCHIVED');
    privateFile('manifest.json',{schema:1,files:[]});
    options.sourceManifest='docs/project-plans/manifest.json';
  } else {
    put(project,'spec.md',spec);
    git('init','-q');
    git('add','spec.md');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Fixture');
    privateFile('mapping.json',{specifications:[{root:'source',path:'spec.md',language:'en'}]});
    options.from='state:docs/project-plans/mapping.json';
  }
  const registry=put(state,'docs/FEATURE_REGISTRY.json',registryText);
  const checkpoint=path.join(state,'.agent/state.json'),checkpointBytes=fs.readFileSync(checkpoint);
  const journal=path.join(state,'.autopilot/backups/registry-add.json');
  const lock=path.join(state,'.autopilot/.update.lock');
  const plan=overrides=>projectPlan(project,state,{...options,...overrides});
  const initial=plan();
  assert.equal(initial.code,'PROJECT_PLAN_PREVIEW',initial.code);
  const candidate=initial.rows[0];
  const decision={candidate:candidate.candidate,action:'ACCEPT',title:'Private fixture title',priority:'P1',mvp:'REQUIRED',acceptanceCriteria:['Private fixture acceptance']};
  privateFile('decisions.json',{schema:1,decisions:[decision]});
  options.decisions='docs/project-plans/decisions.json';
  const expected=plan({privatePreview:true});
  assert.equal(expected.registryPreview.additions,1,JSON.stringify(expected.blockers));
  const approve=(purpose='REGISTRY_BATCH')=>privateFile('approval.json',
    {schema:1,purpose,decision:'APPROVE',planSha256:expected.planSha256,by:'Synthetic owner'});
  approve();
  const perform=(overrides={})=>applyProjectPlan(project,state,{...options,approval:'docs/project-plans/approval.json',
    expectPlanSha256:expected.planSha256,...overrides});
  const snapshot=()=>fs.readdirSync(base,{recursive:true}).sort().map(relative=>{
    const file=path.join(base,relative), info=fs.lstatSync(file);
    return [relative,info.mode,info.isFile()?sha(fs.readFileSync(file)):null];
  });
  return {project,state,put,privateFile,git,expected,approve,perform,snapshot,registry,checkpoint,checkpointBytes,journal,lock,decision,candidate,options};
}

test('new project CLI dry-run is byte-exact, writes nothing, applies once and safely undoes',t=>{
  const f=fixture(t);
  const args=[cli,'registry','add','--approved-plan','--mode','new','--project',f.project,'--state-dir',f.state,
    '--source-manifest',f.options.sourceManifest,'--decisions',f.options.decisions,'--approval','docs/project-plans/approval.json',
    '--expect-plan-sha256',f.expected.planSha256];
  const before=f.snapshot();
  const preview=spawnSync(process.execPath,[...args,'--dry-run'],{encoding:'utf8'});
  assert.equal(preview.status,0,preview.stderr);
  assert.doesNotMatch(preview.stdout,/Private fixture/);
  assert.deepEqual(JSON.parse(preview.stdout),f.perform({dryRun:true}));
  assert.deepEqual(f.snapshot(),before);
  const performed=JSON.parse(execFileSync(process.execPath,args,{encoding:'utf8'}));
  assert.equal(performed.status,'added');
  assert.deepEqual(fs.readFileSync(f.registry),Buffer.from(f.expected.registryPreview.byteDiff.after,'base64'));
  assert.match(fs.readFileSync(f.registry,'utf8'),/9007199254740993/);
  assert.deepEqual(fs.readFileSync(f.checkpoint),f.checkpointBytes);
  const journal=JSON.parse(fs.readFileSync(f.journal));
  assert.equal(journal.status,'complete');
  assert.equal(journal.plan.sha256,f.expected.planSha256);
  assert.equal(journal.plan.checkpointHash,sha(f.checkpointBytes));
  assert.equal(journal.afterHash,sha(fs.readFileSync(f.registry)));
  assert.equal(Buffer.from(journal.before,'base64').toString(),registryText);
  if(process.platform!=='win32')assert.equal(fs.statSync(f.journal).mode&0o777,0o600);
  const after=f.snapshot();
  assert.equal(f.perform().status,'blocked');
  assert.equal(registryAdd(f.state,{undo:true,dryRun:true}).status,'undo-preview');
  assert.deepEqual(f.snapshot(),after);
  assert.equal(registryAdd(f.state,{undo:true}).status,'undone');
  assert.equal(fs.readFileSync(f.registry,'utf8'),registryText);
  assert.deepEqual(fs.readFileSync(f.checkpoint),f.checkpointBytes);
  assert.throws(()=>registryAdd(f.state,{undo:true}),/No registry addition/);
  assert.equal(f.perform().code,'STALE_PLAN');
});

test('approval phases, missing approval, changed manifest and unsafe paths fail closed',t=>{
  const f=fixture(t);
  f.approve('BOOTSTRAP');
  assert.equal(f.perform().code,'INVALID_APPROVAL_PURPOSE');
  assert.equal(f.perform({approval:undefined}).code,'PLAN_NOT_APPROVED');
  assert.equal(f.perform({approval:'../approval.json'}).code,'INVALID_APPROVAL');
  f.approve();
  const extra=f.put(f.project,'README.md','new scaffold');
  assert.equal(f.perform().code,'SOURCE_MANIFEST_MISMATCH');
  fs.unlinkSync(extra);
  f.put(f.project,'index.js','implemented code');
  assert.equal(f.perform().code,'SOURCE_MANIFEST_MISMATCH');
  assert.equal(fs.existsSync(f.journal),false);
});

test('adopt applies in a clean single checkout and rejects untracked files and stale revisions',t=>{
  const f=fixture(t,'adopt');
  assert.equal(f.perform({dryRun:true}).status,'preview');
  const extra=f.put(f.project,'extra.js','untracked');
  assert.equal(f.perform().code,'SOURCE_GIT_DIRTY');
  fs.unlinkSync(extra);
  f.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','New revision');
  assert.equal(f.perform().code,'STALE_PLAN');
  assert.equal(fs.existsSync(f.journal),false);
  const clean=fixture(t,'adopt');
  clean.git('config','filter.fixture.clean','not-a-real-program');
  assert.equal(clean.perform().status,'added');
  assert.equal(clean.git('status','--porcelain').toString(),'');
  const continuation=resumePlan({sourceRoot:clean.project,stateRoot:clean.state});
  assert.equal(continuation.status,'SAFE_TO_RESUME');
  assert.equal(continuation.task.id,clean.candidate.suggestedId);
  const multiple=fixture(t,'adopt');
  const extraTree=path.join(path.dirname(multiple.project),'linked');
  multiple.git('worktree','add','--detach',extraTree,'HEAD');
  assert.equal(multiple.perform().code,'MULTIPLE_CHECKOUTS');
  multiple.git('worktree','remove',extraTree);
});

test('active Git filter attributes are rejected before status can invoke a filter',t=>{
  const f=fixture(t,'adopt');
  f.put(f.project,'.gitattributes','spec.md filter=fixture\n');
  f.git('config','filter.fixture.clean','not-a-real-program');
  assert.equal(f.perform().code,'SOURCE_GIT_FILTERS_UNSUPPORTED');
  assert.equal(fs.existsSync(f.journal),false);
});

test('competing locks, changed decisions and checkpoint changes under lock preserve files',t=>{
  const f=fixture(t);
  const unlock=acquireOperationLock(f.state);
  try {assert.equal(f.perform({dryRun:true}).status,'blocked');}
  finally {unlock();}
  const write=fs.writeFileSync;
  fs.writeFileSync=(target,...args)=>{
    if(target===f.lock)f.privateFile('decisions.json',{schema:1,decisions:[{...f.decision,priority:'P3'}]});
    return write(target,...args);
  };
  try {assert.equal(f.perform().code,'STALE_PLAN');}
  finally {fs.writeFileSync=write;}
  f.privateFile('decisions.json',{schema:1,decisions:[f.decision]});
  fs.writeFileSync=(target,...args)=>{
    if(target===f.lock)write(f.checkpoint,'{"active_task":"PREVIOUS"}');
    return write(target,...args);
  };
  try {assert.equal(f.perform().status,'blocked');}
  finally {fs.writeFileSync=write;}
  assert.equal(fs.readFileSync(f.checkpoint,'utf8'),'{"active_task":"PREVIOUS"}');
  assert.equal(fs.readFileSync(f.registry,'utf8'),registryText);
  assert.equal(fs.existsSync(f.journal),false);
  assert.equal(fs.existsSync(f.lock),false);
});

test('interruption before or after Registry rename leaves recoverable pending journal and blocks writers',t=>{
  for(const stage of ['before-journal','before-rename','after-rename']) {
    const f=fixture(t);
    const rename=fs.renameSync;
    let journalWrites=0;
    fs.renameSync=(source,target)=>{
      if(target===f.journal&&++journalWrites===(stage==='before-journal'?1:stage==='after-rename'?2:0)||
         target===f.registry&&stage==='before-rename')throw new Error('synthetic interruption');
      return rename(source,target);
    };
    try { assert.equal(f.perform().status,'blocked'); }
    finally { fs.renameSync=rename; }
    assert.equal(fs.existsSync(f.lock),false);
    if(stage==='before-journal') {
      assert.equal(fs.existsSync(f.journal),false);
      assert.equal(fs.readFileSync(f.registry,'utf8'),registryText);
      continue;
    }
    const data=JSON.parse(fs.readFileSync(f.journal));
    assert.equal(data.status,'pending');
    assert.equal(sha(fs.readFileSync(f.registry)),stage==='before-rename'?data.beforeHash:data.afterHash);
    assert.equal(f.perform().status,'blocked');
    assert.throws(()=>acquireOperationLock(f.state),/Pending Registry recovery/);
    assert.equal(registryAdd(f.state,{undo:true}).status,'undone');
    assert.equal(fs.readFileSync(f.registry,'utf8'),registryText);
    assert.deepEqual(fs.readFileSync(f.checkpoint),f.checkpointBytes);
  }
});

test('undo refuses unrelated Registry edits, checkpoint references and invalid journal provenance',t=>{
  const f=fixture(t);
  assert.equal(f.perform().status,'added');
  const bytes=fs.readFileSync(f.registry,'utf8');
  fs.writeFileSync(f.registry,bytes+' ');
  assert.throws(()=>registryAdd(f.state,{undo:true}),/Recovery conflict/);
  assert.equal(fs.readFileSync(f.registry,'utf8'),bytes+' ');
  fs.writeFileSync(f.registry,bytes);
  fs.writeFileSync(f.checkpoint,JSON.stringify({next_task:f.candidate.suggestedId}));
  assert.throws(()=>registryAdd(f.state,{undo:true,dryRun:true}),/checkpoint references/);
  fs.writeFileSync(f.checkpoint,f.checkpointBytes);
  const record=JSON.parse(fs.readFileSync(f.journal));
  record.plan.addedIds=['WRONG'];
  fs.writeFileSync(f.journal,JSON.stringify(record));
  assert.throws(()=>registryAdd(f.state,{undo:true}),/Invalid Registry plan journal/);
  assert.equal(fs.readFileSync(f.registry,'utf8'),bytes);
});
