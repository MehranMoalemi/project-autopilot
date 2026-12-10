import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {analyzeGaps} from '../src/gap-analysis.js';
import {apply,sha} from '../src/project.js';

const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
const spec={root:'source',path:'docs/spec.md',language:'en'};
const body='# Orders\n- [REQ-1] Store orders\n- [REQ-2] Close orders\n- [REQ-3] List orders\n- [REQ-4] Cancel orders\n';
function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-gap-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const project=path.join(base,'project'),state=path.join(base,'private');
  fs.mkdirSync(project);
  apply(state,{init:true});
  const put=(relative,value,root=project)=>{
    const file=path.join(root,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value));
    return file;
  };
  const config=(value)=>put('mapping.json',value,state);
  const report=(options)=>analyzeGaps(project,state,{from:'state:mapping.json',...options});
  const run=(...args)=>spawnSync(process.execPath,[cli,'gap-analysis','--project',project,'--state-dir',state,'--from','state:mapping.json','--json',...args],
    {encoding:'utf8',timeout:8000});
  const snapshot=()=>fs.readdirSync(base,{recursive:true}).sort().map(relative=>{
    const file=path.join(base,relative),info=fs.lstatSync(file);
    return [relative,info.mode,info.mtimeMs,info.isFile()?sha(fs.readFileSync(file)):null];
  });
  return {project,state,put,config,report,run,snapshot};
}

function linked(f,{onlyTest=false}={}) {
  f.put(spec.path,body);
  f.config({specifications:[spec]});
  const {findings}=f.report();
  const links=[];
  const link=(index,relative)=>{
    const requirement=findings[index].requirement;
    const bytes=`// @requirement ${requirement}\n// raw-project-sentinel\n`;
    f.put(relative,bytes);
    const ref={requirement,specSha256:sha(body),path:relative,sha256:sha(bytes),line:1};
    links.push(ref);
    return ref;
  };
  if (!onlyTest) link(0,'src/store.js');
  const store=link(0,'tests/store.test.js');
  const close=link(1,'tests/close.test.js');
  link(3,'src/cancel.js');
  const cancel=link(3,'tests/cancel.test.js');
  f.config({specifications:[spec],links});
  const snapshot=f.report().snapshot.sha256;
  const result=(ref,status,exitCode,executed=true)=>({...ref,status,executed,exitCode});
  const evidence=(results,version=snapshot)=>f.put('observations.json',{
    schema:1,kind:'REQUIREMENT_TEST_RESULTS',snapshotSha256:version,results,notes:'private result sentinel',
  },f.state);
  return {store,close,cancel,result,evidence,snapshot,links};
}

test('five statuses are deterministic, preserve contradictory evidence and leave state unchanged',t=>{
  const f=fixture(t);
  const l=linked(f);
  const unsupported={...spec,path:'notes.unsupported'};
  // The unsupported input is reported separately from otherwise readable clauses.
  f.config({specifications:[spec,unsupported],links:l.links});
  l.evidence([l.result(l.store,'PASS',0),l.result(l.close,'NOT_RUN',null,false),
    l.result(l.cancel,'PASS',0),l.result(l.cancel,'FAIL',1)],f.report().snapshot.sha256);
  const before=f.snapshot();
  const command=f.run('--evidence','observations.json');
  assert.equal(command.status,0,command.stderr);
  assert.equal(command.stdout,f.run('--evidence','observations.json').stdout);
  assert.doesNotMatch(command.stdout,/raw-project-sentinel|private result sentinel|Store orders/);
  assert.ok(!command.stdout.includes(f.state)&&!command.stdout.includes(f.project));
  const output=JSON.parse(command.stdout);
  assert.deepEqual(output.findings.map(x=>x.status),['VERIFIED','PARTIAL','NOT_FOUND','CONFLICT']);
  assert.equal(output.findings[2].reason,'NO_MATCHED_EVIDENCE_IN_SCOPE');
  assert.equal(output.findings[3].reason,'CONTRADICTORY_TEST_RESULTS');
  assert.deepEqual(output.findings[3].results.map(x=>x.status),['PASS','FAIL']);
  assert.equal(output.findings[0].results[0].test.sha256,l.store.sha256);
  assert.equal(output.findings[0].source.sha256,sha(body));
  assert.equal(output.reviewEvidence.provenance,'PRIVATE_RECORDED_TEST_RESULTS');
  assert.match(output.reviewEvidence.sha256,/^[a-f0-9]{64}$/);
  assert.equal(output.documents[1].status,'UNSUPPORTED');
  assert.equal(output.coverage,'PARTIAL');
  assert.ok(output.findings.every(x=>x.ownerReview==='REQUIRED'));
  assert.deepEqual(f.snapshot(),before);
  f.put('a/b/c/d/e/f/g/deep.js','fixture');
  assert.ok(f.report().findings.every(x=>x.status==='UNKNOWN'));
});

test('test discovery, an unmatched result, an inconsistent exit code and test-only PASS never verify',t=>{
  const f=fixture(t);
  const l=linked(f,{onlyTest:true});
  assert.equal(f.report().findings[0].status,'PARTIAL');
  l.evidence([l.result(l.store,'PASS',0),l.result({...l.close,sha256:'0'.repeat(64)},'PASS',0),
    l.result(l.cancel,'PASS',2),l.result(l.cancel,'PASS',0,false)]);
  const output=f.report({evidence:'observations.json'});
  assert.equal(output.findings[0].status,'PARTIAL');
  assert.deepEqual(output.rejectedResults.map(x=>x.reason),['UNATTRIBUTABLE_RESULT','INSUFFICIENT_RESULT','NOT_RUN']);
  f.put('observations.json',{status:'PASS',executed:true,results:[{id:'full',status:'PASS',exitCode:0}]},f.state);
  assert.equal(f.report({evidence:'observations.json'}).reviewEvidence.status,'UNSUPPORTED');
});

test('same-size source edits, descriptor edits, spec edits and inventory changes invalidate recorded behavior',t=>{
  const f=fixture(t);
  f.put('src/helper.js','// revision A');
  const l=linked(f);
  l.evidence([l.result(l.store,'PASS',0)]);
  const run=()=>f.report({evidence:'observations.json'});
  assert.equal(run().findings[0].status,'VERIFIED');
  f.put('src/helper.js','// revision B');
  assert.equal(run().reviewEvidence.status,'STALE');
  assert.equal(run().findings[0].status,'UNKNOWN');
  assert.ok(run().rejectedResults.some(item=>item.reason==='STALE_SNAPSHOT'));
  f.put('src/helper.js','// revision A');
  assert.equal(run().findings[0].status,'VERIFIED');
  const newFile=f.put('src/added.js','extra');
  assert.equal(run().reviewEvidence.status,'STALE');
  fs.unlinkSync(newFile);
  f.put('mapping.json',JSON.stringify({specifications:[spec],links:l.links},null,2),f.state);
  assert.equal(run().reviewEvidence.status,'STALE');
  f.config({specifications:[spec],links:l.links});
  assert.equal(run().findings[0].status,'VERIFIED');
  f.put(spec.path,body.replace('Store','Track'));
  assert.equal(run().reviewEvidence.status,'STALE');
  assert.equal(run().findings[0].status,'UNKNOWN');
});

test('conflicting declarations retain their references even when discovery is incomplete',t=>{
  const f=fixture(t);
  f.put(spec.path,body);
  f.put('other.md','- [REQ-1] Never store orders\n');
  f.put('a/b/c/d/e/f/g/deep.js','fixture');
  f.config({specifications:[spec,{...spec,path:'other.md'}]});
  const result=f.report();
  assert.equal(result.findings[0].status,'CONFLICT');
  assert.equal(result.findings.at(-1).status,'CONFLICT');
  assert.ok(result.findings[0].related.some(item=>item.id===result.findings.at(-1).requirement));
  assert.equal(result.discovery.coverage,'PARTIAL');
  assert.equal(result.findings[1].status,'UNKNOWN');
});

test('unreadable or unsafe private evidence and unpinnable source files fail closed',t=>{
  const f=fixture(t);
  const l=linked(f);
  l.evidence([l.result(l.store,'PASS',0)]);
  assert.equal(f.report({evidence:'../observations.json'}).reviewEvidence.status,'UNAVAILABLE');
  fs.symlinkSync(f.project,path.join(f.state,'linked'),process.platform==='win32'?'junction':'dir');
  assert.equal(f.report({evidence:'linked/untrusted.json'}).reviewEvidence.status,'UNAVAILABLE');
  f.put('src/large.js','x'.repeat(256*1024+1));
  const output=f.report();
  assert.equal(output.snapshot.complete,false);
  assert.equal(output.findings[2].status,'UNKNOWN');
  f.config({specifications:[{...spec,path:'../unsafe.md'}]});
  const invalid=f.run();
  assert.equal(invalid.status,2);
  assert.deepEqual(JSON.parse(invalid.stdout),{code:'UNSAFE_REFERENCE'});
});
