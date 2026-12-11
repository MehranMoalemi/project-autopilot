import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {apply,sha} from '../src/project.js';
import {intake} from '../src/intake.js';
import {projectPlan} from '../src/project-plan.js';
import {registry,previewRegistryAddition} from '../src/registry-add.js';

const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
const spec='- [REQ-1] Save orders\n- [REQ-2] List orders\n- [REQ-3] Cancel orders\n- [REQ-4] Notify customers\n';
function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-plan-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const project=path.join(base,'project'),state=path.join(base,'private');
  fs.mkdirSync(project);
  apply(state,{init:true});
  const put=(root,rel,value)=>{
    const file=path.join(root,rel);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));
    return file;
  };
  put(project,'docs/spec.md',spec);
  put(state,'mapping.json',{specifications:[{root:'source',path:'docs/spec.md',language:'en'}]});
  const plan=options=>projectPlan(project,state,{mode:'adopt',from:'state:mapping.json',...options});
  const decisions=(...entries)=>put(state,'decisions.json',{schema:1,decisions:entries});
  const approve=(result,decision='APPROVE')=>put(state,'approval.json',{schema:1,decision,planSha256:result.planSha256,by:'Private owner label'});
  const snap=()=>fs.readdirSync(base,{recursive:true}).sort().map(relative=>{
    const file=path.join(base,relative),info=fs.lstatSync(file);
    return [relative,info.mode,info.mtimeMs,info.isFile()?sha(fs.readFileSync(file)):null];
  });
  return {project,state,put,plan,decisions,approve,snap};
}
function acceptance(candidate,overrides={}) {
  return {candidate,action:'ACCEPT',title:'Private task wording',priority:'P0',mvp:'REQUIRED',
    acceptanceCriteria:['Private acceptance wording'],...overrides};
}

test('adopt without intake traces all decisions and seals only approved tasks with exact Registry byte preview',t=>{
  const f=fixture(t);
  const initial=f.plan();
  assert.equal(initial.rows.length,4);
  assert.equal(initial.rows[0].source.sha256,sha(spec));
  assert.equal(initial.rows[0].finding.status,'NOT_FOUND');
  const [a,b,c,d]=initial.rows;
  f.decisions(acceptance(a.candidate,{priority:'P3'}),acceptance(b.candidate,{action:'MODIFY',id:'MODIFIED',
    priority:'P0',mvp:'OPTIONAL',dependencies:[a.suggestedId]}),
  {candidate:c.candidate,action:'REJECT'},{candidate:d.candidate,action:'DEFER'});
  const options={decisions:'decisions.json'};
  const pending=f.plan({...options,privatePreview:true});
  assert.deepEqual(pending.rows.map(row=>row.action),['ACCEPT','MODIFY','REJECT','DEFER']);
  assert.deepEqual(pending.implementationOrder,[a.suggestedId,'MODIFIED']);
  assert.equal(pending.registryPreview.additions,2);
  assert.equal(pending.review.status,'PENDING');
  assert.equal(pending.batch,undefined);
  assert.ok(pending.registryPreview.byteDiff);
  f.approve(pending);
  const before=f.snap();
  const approved=f.plan({...options,approval:'approval.json',privatePreview:true});
  assert.equal(approved.review.status,'APPROVED');
  assert.deepEqual(approved.batch.map(task=>[task.id,task.priority,task.mvp]),[[a.suggestedId,'P3','REQUIRED'],['MODIFIED','P0','OPTIONAL']]);
  const current=registry(f.state);
  assert.deepEqual(Buffer.from(approved.registryPreview.byteDiff.before,'base64'),current.before);
  assert.deepEqual(Buffer.from(approved.registryPreview.byteDiff.after,'base64'),previewRegistryAddition(current,approved.batch));
  assert.equal(approved.registryPreview.checkpointChanges,false);
  const safe=f.plan({...options,approval:'approval.json'});
  assert.equal(safe.planSha256,approved.planSha256);
  assert.equal(safe.batch,undefined);
  assert.equal(safe.registryPreview.byteDiff,undefined);
  assert.doesNotMatch(JSON.stringify(safe),/Private task|Private acceptance|Private owner/);
  assert.deepEqual(f.plan({...options,approval:'approval.json'}),safe);
  assert.deepEqual(f.snap(),before);
});

test('new mode comes from archived intake and never needs brownfield findings',t=>{
  const f=fixture(t);
  f.put(f.project,'prompt.md',spec);
  assert.equal(intake(f.project,f.state,{from:'prompt.md',bootstrap:true}).status,'ARCHIVED');
  const options={mode:'new',from:undefined};
  const first=f.plan(options);
  assert.equal(first.rows.length,4);
  assert.ok(first.rows.every(row=>row.finding.reason==='BROWNFIELD_NOT_APPLICABLE'&&!row.evidence.length));
  const row=first.rows[0];
  f.decisions(acceptance(row.candidate));
  const pending=f.plan({...options,decisions:'decisions.json'});
  assert.equal(pending.registryPreview.additions,1);
  assert.ok(pending.rows[0].source.path.includes('MASTER_PROMPT'));
  f.approve(pending);
  assert.equal(f.plan({...options,decisions:'decisions.json',approval:'approval.json'}).review.status,'APPROVED');
  f.put(f.state,'docs/intake/MASTER_PROMPT/ORIGINAL_PROJECT_PROMPT.md','changed');
  assert.ok(f.plan(options).blockers.includes('INTAKE_UNAVAILABLE'));
});

test('changed decisions, specification, Registry and checkpoint invalidate approvals and rejection stays private',t=>{
  const f=fixture(t);
  const options={decisions:'decisions.json',approval:'approval.json',privatePreview:true};
  const {candidate}=f.plan().rows[0];
  f.decisions(acceptance(candidate));
  const reviewed=f.plan({decisions:'decisions.json'});
  f.approve(reviewed,'REJECT');
  assert.equal(f.plan(options).review.status,'REJECTED');
  assert.equal(f.plan(options).batch,undefined);
  f.approve(reviewed);
  const stale=()=>{
    const result=f.plan(options);
    assert.equal(result.review.status,'STALE');
    assert.equal(result.batch,undefined);
  };
  f.decisions(acceptance(candidate,{priority:'P2'}));stale();
  f.decisions(acceptance(candidate));
  f.put(f.project,'docs/spec.md',spec.replace('Save','Edit'));stale();
  f.put(f.project,'docs/spec.md',spec);
  const checkpoint=fs.readFileSync(path.join(f.state,'.agent/state.json'),'utf8');
  f.put(f.state,'.agent/state.json',checkpoint+'\n');stale();
  f.put(f.state,'.agent/state.json',checkpoint);
  const records=registry(f.state);
  f.put(f.state,records.rel,records.before.toString('utf8')+'\n');stale();
  f.put(f.state,records.rel,records.before.toString('utf8'));
  f.put(f.state,'results.json',{status:'PASS'});
  const changedEvidence=f.plan({...options,evidence:'results.json'});
  assert.equal(changedEvidence.review.status,'STALE');
  assert.ok(changedEvidence.blockers.includes('REVIEW_EVIDENCE_UNAVAILABLE'));
});

test('conflicts and invalid dependency graphs block or remain available for review',t=>{
  const f=fixture(t);
  f.put(f.project,'other.md','- [REQ-1] Never save orders\n');
  f.put(f.state,'mapping.json',{specifications:[
    {root:'source',path:'docs/spec.md',language:'en'},{root:'source',path:'other.md',language:'en'},
  ]});
  const first=f.plan();
  assert.equal(first.rows[0].finding.status,'CONFLICT');
  assert.equal(first.rows.at(-1).finding.status,'CONFLICT');
  const [a,b]=first.rows;
  const modify=(row,id,dependencies=[])=>acceptance(row.candidate,{action:'MODIFY',id,dependencies});
  const options={decisions:'decisions.json',privatePreview:true};
  f.decisions(modify(a,'DUP'),modify(b,'DUP'));
  assert.ok(f.plan(options).blockers.includes('DUPLICATE_PROPOSED_ID'));
  f.decisions(modify(a,'LOOP',['BACK']),modify(b,'BACK',['LOOP']));
  assert.ok(f.plan(options).blockers.includes('DEPENDENCY_CYCLE'));
  f.decisions(modify(a,'MISSING',['NO-SUCH-TASK']));
  assert.ok(f.plan(options).blockers.includes('MISSING_DEPENDENCY'));
  f.put(f.state,'docs/FEATURE_REGISTRY.json',{features:[{id:'EXISTING',status:'NOT_STARTED'}]});
  f.decisions(modify(a,'EXISTING'));
  const result=f.plan(options);
  assert.ok(result.blockers.includes('REGISTRY_ID_COLLISION'));
  assert.equal(result.registryPreview.byteDiff,undefined);
});

test('CLI rejects apply and unsafe private files and produces a deterministic zero-write preview',t=>{
  const f=fixture(t);
  const run=(...args)=>spawnSync(process.execPath,[cli,'project-plan','--project',f.project,'--state-dir',f.state,
    '--mode','adopt','--from','state:mapping.json',...args],{encoding:'utf8',timeout:8000});
  const before=f.snap();
  const one=run();
  assert.equal(one.status,0,one.stderr);
  assert.equal(one.stdout,run().stdout);
  assert.ok(!one.stdout.includes(f.state)&&!one.stdout.includes(f.project));
  for(const [args,code] of [[['--apply'],'INVALID_OPTION'],[['--decisions','../outside.json'],'INVALID_DECISIONS']]) {
    const result=run(...args);
    assert.equal(result.status,2);
    assert.deepEqual(JSON.parse(result.stdout),{code});
  }
  assert.deepEqual(f.snap(),before);
});
