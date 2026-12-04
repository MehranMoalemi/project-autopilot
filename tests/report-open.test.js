import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {report} from '../src/report.js';
import {browserCommand,openReport} from '../src/report-open.js';

const cli=path.resolve('bin/autopilot.js');
function fixture(t){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'report-open-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const source=path.join(base,'source'),state=path.join(base,'state'),home=path.join(base,'home');
  for(const dir of [source,state,home])fs.mkdirSync(dir,{mode:0o700});
  fs.mkdirSync(path.join(state,'docs'));fs.writeFileSync(path.join(state,'docs','PROJECT_SPECIFICATION.md'),'# Synthetic');
  const env={...process.env,AUTOPILOT_CONFIG_HOME:home};
  const run=args=>spawnSync(process.execPath,[cli,'report','--project',source,'--json',...args],{env,encoding:'utf8'});
  return {base,source,state,env,run};
}
test('commands use arguments without shell interpolation',()=>{
  const entry=path.resolve('sp ace/یونی‌کد & $(echo unsafe)/index.html');
  for(const platform of ['darwin','linux','win32']){
    const [command,args]=browserCommand(entry,platform);
    assert.equal(typeof command,'string');assert.equal(args.length,platform==='win32'?2:1);
    assert.ok(args.some(arg=>arg.includes(platform==='win32'?'file:':entry)));
  }
  assert.throws(()=>browserCommand(entry,'unknown'),/unsupported/);
});
test('opens the generated entry through the selected launcher',async t=>{
  const f=fixture(t),result=report(f.state,{output:'reports/یونی‌کد & special'});
  const calls=[];
  const spawnProcess=(command,args,options)=>{
    calls.push({command,args,options});const child=new EventEmitter();child.kill=()=>{};
    queueMicrotask(()=>child.emit('exit',0,null));return child;
  };
  assert.match(await openReport(f.state,result.entry,{platform:'darwin',spawnProcess}),/not verified/);
  assert.deepEqual(calls[0].args,[result.entry]);assert.equal(calls[0].options.shell,false);
  assert.match(await openReport(f.state,result.entry,{platform:'win32',spawnProcess}),/not verified/);
  assert.equal(calls[1].command,'rundll32.exe');assert.equal(calls[1].options.shell,false);
  assert.equal(f.run(['--state-dir',f.state,'--output','reports/custom']).status,0);
});
test('mapped state and legacy Git default keep their existing destinations',t=>{
  const f=fixture(t),config=spawnSync(process.execPath,[cli,'config','set','report.output','reports/temporary','--project',f.source,'--state-dir',f.state],{env:f.env,encoding:'utf8'});
  assert.equal(config.status,0,config.stderr);
  const unset=spawnSync(process.execPath,[cli,'config','unset','report.output','--project',f.source,'--state-dir',f.state],{env:f.env,encoding:'utf8'});
  assert.equal(unset.status,0,unset.stderr);
  const mapped=spawnSync(process.execPath,[cli,'report','--project',f.source,'--json'],{env:f.env,encoding:'utf8'});assert.equal(mapped.status,0,mapped.stderr);
  assert.equal(JSON.parse(mapped.stdout).output,'docs/visual-report');
  assert.ok(fs.existsSync(path.join(f.state,'docs/visual-report/index.html')));
  const legacy=path.join(f.base,'legacy');fs.mkdirSync(path.join(legacy,'docs'),{recursive:true});
  spawnSync('git',['init','-q',legacy]);
  const output=spawnSync(process.execPath,[cli,'report','--project',legacy,'--json'],{env:f.env,encoding:'utf8'});
  assert.equal(output.status,0,output.stderr);assert.ok(fs.existsSync(path.join(legacy,'docs/visual-report/index.html')));
});
test('headless or invalid entry cannot launch; generated report remains',async t=>{
  const f=fixture(t),result=report(f.state);let launched=false;
  const spawnProcess=()=>{launched=true;throw new Error('must not launch');};
  await assert.rejects(openReport(f.state,result.entry,{platform:'linux',env:{},spawnProcess}),/graphical display/);
  assert.equal(launched,false);
  fs.symlinkSync(result.entry,path.join(f.state,'docs/visual-report','alias.html'));
  await assert.rejects(openReport(f.state,path.join(f.state,'docs/visual-report','alias.html'),{platform:'darwin',spawnProcess}),/Invalid report entry/);
  fs.symlinkSync(path.dirname(result.entry),path.join(f.state,'docs','linked-report'));
  await assert.rejects(openReport(f.state,path.join(f.state,'docs/linked-report/index.html'),{platform:'darwin',spawnProcess}),/Symlink/);
  assert.equal(launched,false);
  assert.ok(fs.existsSync(result.entry));
});
test('CLI reports browser failure after generation and never launches on generation failure',t=>{
  if(process.platform==='win32'){t.skip('Windows launcher is covered with mocked process invocation');return;}
  const f=fixture(t);
  const launcher=path.join(f.base,process.platform==='darwin'?'open':'xdg-open');
  fs.writeFileSync(launcher,'#!/bin/sh\nexit 7\n',{mode:0o700});
  f.env.PATH=f.base+path.delimiter+process.env.PATH;
  f.env.DISPLAY='synthetic';
  const failed=f.run(['--state-dir',f.state,'--open']);
  assert.equal(failed.status,0,failed.stderr);
  const output=JSON.parse(failed.stdout);
  assert.equal(output.browser,'NOT_OPENED');
  assert.ok(fs.existsSync(path.join(f.state,output.entry)));
  fs.writeFileSync(path.join(f.state,output.entry),'tampered');
  const tampered=f.run(['--state-dir',f.state,'--open']);assert.notEqual(tampered.status,0);
  fs.writeFileSync(path.join(f.state,'docs/visual-report/index.html'),'user change');
  const blocked=f.run(['--state-dir',f.state,'--open']);assert.notEqual(blocked.status,0);
});
