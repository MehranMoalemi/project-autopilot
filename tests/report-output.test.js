import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {report} from '../src/report.js';

const cli=path.resolve('bin/autopilot.js');
function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-report-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const source=path.join(base,'source'),state=path.join(base,'state'),home=path.join(base,'home');
  fs.mkdirSync(source);fs.mkdirSync(state,{mode:0o700});fs.mkdirSync(home,{mode:0o700});
  fs.mkdirSync(path.join(state,'docs'));
  fs.writeFileSync(path.join(state,'docs','PROJECT_SPECIFICATION.md'),'# Synthetic project\n');
  const env={...process.env,AUTOPILOT_CONFIG_HOME:home};
  const run=args=>JSON.parse(execFileSync(process.execPath,[cli,...args,'--project',source,'--state-dir',state,'--json'],{encoding:'utf8',env}));
  return {base,source,state,home,run,env};
}
test('default and custom private report outputs regenerate without touching source',t=>{
  const f=fixture(t),before=fs.readdirSync(f.source);
  const first=f.run(['report']);
  assert.equal(first.output,'docs/visual-report');
  const history=path.join(f.state,'docs/visual-report/pages/history.html');
  const time=new Date('2020-01-01T00:00:00Z');
  fs.utimesSync(history,time,time);
  const beforeHistory=fs.readFileSync(history);
  const mtime=fs.statSync(history,{bigint:true}).mtimeNs;
  assert.equal(f.run(['report']).changed,0);
  assert.deepEqual(fs.readFileSync(history),beforeHistory);
  assert.equal(fs.statSync(history,{bigint:true}).mtimeNs,mtime);
  assert.equal(fs.existsSync(path.join(f.state,'docs/visual-report.backup')),false);
  const custom=f.run(['report','--output','reports/custom']);
  assert.equal(custom.output,'reports/custom');
  assert.ok(fs.existsSync(path.join(f.state,custom.entry)));
  assert.deepEqual(fs.readdirSync(f.source),before);
});
test('mapped state and configured output honor explicit CLI precedence',t=>{
  const f=fixture(t);
  f.run(['config','set','report.output','reports/configured']);
  const mapped=args=>JSON.parse(execFileSync(process.execPath,[cli,...args,'--project',f.source,'--json'],{encoding:'utf8',env:f.env}));
  assert.equal(mapped(['report']).output,'reports/configured');
  assert.equal(mapped(['report','--output','reports/explicit']).output,'reports/explicit');
  f.run(['config','unset','report.output']);
  assert.equal(mapped(['report']).output,'docs/visual-report');
  assert.ok(fs.existsSync(path.join(f.state,'reports/configured/index.html')));
  assert.equal(fs.existsSync(path.join(f.source,'reports')),false);
});
test('CLI legacy Git default stays in project and explicit default is not implicit',t=>{
  const f=fixture(t);fs.mkdirSync(path.join(f.source,'docs'));execFileSync('git',['init','-q',f.source]);
  const env={...f.env};delete env.AUTOPILOT_REPORT_OUTPUT;
  const run=args=>JSON.parse(execFileSync(process.execPath,[cli,'report','--project',f.source,'--json',...args],{env,encoding:'utf8'}));
  assert.equal(run([]).entry,path.join(f.source,'docs/visual-report/index.html'));
  assert.equal(run([]).changed,0);
  assert.throws(()=>run(['--output','docs/visual-report']));
  assert.ok(fs.existsSync(path.join(f.source,'docs/visual-report/manifest.json')));
  assert.equal(fs.existsSync(path.join(f.state,'docs/visual-report')),false);
});
test('malformed ownership manifest blocks regeneration without replacing files',t=>{
  const f=fixture(t);report(f.state);
  const out=path.join(f.state,'docs/visual-report'),index=fs.readFileSync(path.join(out,'index.html'));
  fs.writeFileSync(path.join(out,'manifest.json'),'{broken');
  assert.throws(()=>report(f.state));
  assert.deepEqual(fs.readFileSync(path.join(out,'index.html')),index);
});
test('unknown and modified files refuse overwrite; stage residue preserves old report',t=>{
  const f=fixture(t);f.run(['report','--output','reports/custom']);
  const out=path.join(f.state,'reports','custom'),index=path.join(out,'index.html'),original=fs.readFileSync(index);
  fs.writeFileSync(path.join(out,'note.txt'),'user');
  assert.throws(()=>f.run(['report','--output','reports/custom']));
  fs.unlinkSync(path.join(out,'note.txt'));
  fs.writeFileSync(index,'user edit');
  assert.throws(()=>f.run(['report','--output','reports/custom']));
  fs.writeFileSync(index,original);
  fs.mkdirSync(out+'.stage');
  assert.throws(()=>f.run(['report','--output','reports/custom']));
  assert.deepEqual(fs.readFileSync(index),original);
});
test('traversal, symlink and operational roots are rejected before writes',t=>{
  const f=fixture(t),outside=path.join(f.base,'outside');fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(f.state,'reports'));
  for(const output of ['../outside','C:\\outside','.autopilot/reports','reports/custom'])assert.throws(()=>f.run(['report','--output',output]));
  assert.deepEqual(fs.readdirSync(outside),[]);
});
test('implicit legacy Git default works while explicit output stays restricted',t=>{
  const f=fixture(t);fs.mkdirSync(path.join(f.source,'docs'));execFileSync('git',['init','-q',f.source]);
  assert.ok(report(f.source).changed>0);
  assert.equal(report(f.source).changed,0);
  assert.throws(()=>report(f.source,{output:'reports/custom'}),/outside a Git checkout/);
  assert.throws(()=>report(f.source,{output:'docs/visual-report'}),/outside a Git checkout/);
  assert.throws(()=>report(f.source,{sourceRoot:f.state}),/outside a Git checkout/);
});
test('legacy valid default report remains regenerable in a Git checkout',t=>{
  const f=fixture(t),root=f.state;
  report(root);
  execFileSync('git',['init','-q',root]);
  assert.doesNotThrow(()=>report(root));
});
test('unknown empty directories are preserved and block replacement',t=>{
  const f=fixture(t);report(f.state);
  const extra=path.join(f.state,'docs/visual-report/user-folder');fs.mkdirSync(extra);
  assert.throws(()=>report(f.state),/unknown directories/);
  assert.ok(fs.existsSync(extra));
});
test('failed staging rename restores previous report and retry detects interrupted state',t=>{
  const f=fixture(t);report(f.state);
  const out=path.join(f.state,'docs/visual-report'),before=fs.readFileSync(path.join(out,'manifest.json'));
  fs.appendFileSync(path.join(f.state,'docs/PROJECT_SPECIFICATION.md'),'Changed');
  const rename=fs.renameSync;
  fs.renameSync=(from,to)=>{if(from===out+'.stage')throw new Error('injected rename failure');return rename(from,to);};
  try {assert.throws(()=>report(f.state),/injected/);}finally{fs.renameSync=rename;}
  assert.deepEqual(fs.readFileSync(path.join(out,'manifest.json')),before);
  assert.ok(fs.existsSync(out+'.stage'));
  assert.throws(()=>report(f.state),/stage directory may be incomplete/);
});
test('backup cleanup failure preserves both valid reports and blocks retry',t=>{
  const f=fixture(t);report(f.state);
  const out=path.join(f.state,'docs/visual-report'),before=fs.readFileSync(path.join(out,'manifest.json'));
  fs.appendFileSync(path.join(f.state,'docs/PROJECT_SPECIFICATION.md'),'Changed');
  const remove=fs.rmSync;
  fs.rmSync=(file,...args)=>{if(file===out+'.backup')throw new Error('injected cleanup failure');return remove(file,...args);};
  try {assert.throws(()=>report(f.state),/injected/);}finally{fs.rmSync=remove;}
  assert.deepEqual(fs.readFileSync(path.join(out+'.backup','manifest.json')),before);
  assert.ok(fs.existsSync(path.join(out,'index.html')));
  assert.throws(()=>report(f.state),/previous report/);
});

test('report only publishes documented inputs, including legacy reports and ADRs',t=>{
  const {state,source,run}=fixture(t);
  const inputs={
    'docs/project-plans/REPORT_007.json':'SYNTHETIC_PLAN_MARKER',
    'docs/project-plans/decisions/ADR-001.md':'SYNTHETIC_REVIEW_MARKER',
    'docs/intake/PROJECT_SPECIFICATION.md':'SYNTHETIC_INTAKE_MARKER',
    'docs/evidence/REPORT_001.md':'SYNTHETIC_EVIDENCE_MARKER',
    'docs/progress/PROMPT_REPORTS/backups/REPORT_009.md':'SYNTHETIC_BACKUP_MARKER',
    '.agent/state.json':'{"phase":"SYNTHETIC_CHECKPOINT_MARKER"}',
    'docs/FEATURE_REGISTRY.json':'{"features":[{"id":"F-001","title":"Public \\"<title>","evidence":["SYNTHETIC_LIFECYCLE_MARKER"]}]}',
    'docs/progress/PROMPT_REPORTS/REPORT_001.md':'PASS public fixture <script>synthetic()</script>',
    'docs/decisions/ADR-001.md':'Public architecture decision',
  };
  for(const root of [state,source])for(const [relative,content] of Object.entries(inputs)){
    const file=path.join(root,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,content);
  }
  run(['report']);
  const out=path.join(state,'docs/visual-report');
  const output=fs.readdirSync(out,{recursive:true,withFileTypes:true})
    .filter(entry=>entry.isFile())
    .map(entry=>fs.readFileSync(path.join(entry.parentPath??entry.path,entry.name),'utf8')).join('\n');
  assert.doesNotMatch(output,/SYNTHETIC_|project-plans|docs\/intake|docs\/evidence|PROMPT_REPORTS\/backups/);
  assert.match(output,/PASS public fixture &lt;script&gt;synthetic\(\)&lt;\/script&gt;/);
  assert.match(output,/Public &quot;&lt;title&gt;/);
  assert.match(output,/Public architecture decision/);
});

test('report refuses linked docs roots, eligible directories, documents and registries',t=>{
  const {state,source,base}=fixture(t);
  const outside=path.join(base,'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside,'REPORT_001.md'),'SYNTHETIC_EXTERNAL_MARKER');
  const out=path.join(state,'docs/visual-report');
  const docs=path.join(source,'docs');
  const reject=()=> {
    assert.throws(()=>report(state,{sourceRoot:source}),/symlink/i);
    assert.equal(fs.existsSync(out),false);
    assert.deepEqual(fs.readdirSync(state),['docs']);
  };
  fs.symlinkSync(outside,docs,'junction');
  reject();
  fs.unlinkSync(docs);
  fs.mkdirSync(path.join(docs,'progress'),{recursive:true});
  fs.symlinkSync(outside,path.join(docs,'progress/PROMPT_REPORTS'),'junction');
  reject();
  fs.unlinkSync(path.join(docs,'progress/PROMPT_REPORTS'));
  fs.symlinkSync(path.join(outside,'REPORT_001.md'),path.join(docs,'ARCHITECTURE.md'),'file');
  reject();
  fs.unlinkSync(path.join(docs,'ARCHITECTURE.md'));
  fs.symlinkSync(path.join(outside,'REPORT_001.md'),path.join(state,'docs/FEATURE_REGISTRY.json'),'file');
  reject();
});

test('checkout help and version do not require or initialize state',t=>{
  const {source,env}=fixture(t);
  fs.writeFileSync(path.join(source,'package.json'),'{"name":"project-autopilot-docs-cli"}');
  execFileSync('git',['init','-q',source]);
  const before=fs.readdirSync(source);
  for(const args of [[],['help'],['--help'],['version']]){
    const stdout=execFileSync(process.execPath,[cli,...args],{cwd:source,env,encoding:'utf8'});
    assert.match(stdout,args[0]==='version'?/^3\./:/autopilot/i);
  }
  assert.throws(()=>execFileSync(process.execPath,[cli,'status'],{cwd:source,env,encoding:'utf8'}),/Self-hosting/);
  assert.deepEqual(fs.readdirSync(source),before);
});

test('report refuses a hard link and a file replaced at open time',t=>{
  const {state,base}=fixture(t);
  const target=path.join(state,'docs/PROJECT_SPECIFICATION.md');
  const external=path.join(base,'external.md');
  fs.writeFileSync(external,'SYNTHETIC_EXTERNAL_MARKER');
  fs.unlinkSync(target);
  fs.linkSync(external,target);
  assert.throws(()=>report(state),/linked report input/);
  fs.unlinkSync(target);
  fs.writeFileSync(target,'original');
  const canonicalTarget=fs.realpathSync.native(target);
  const open=fs.openSync;
  fs.openSync=(file,...args)=>{
    if(file===canonicalTarget){
      fs.renameSync(target,target+'.original');
      fs.renameSync(external,target);
    }
    return open(file,...args);
  };
  try {assert.throws(()=>report(state),/changed during read/);}
  finally {fs.openSync=open;}
  assert.deepEqual(fs.readdirSync(state),['docs']);
});
