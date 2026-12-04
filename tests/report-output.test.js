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
  assert.equal(f.run(['report']).changed,0);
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
