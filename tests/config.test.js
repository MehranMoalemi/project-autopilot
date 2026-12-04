import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const cli=path.resolve('bin/autopilot.js');
function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'autopilot-config-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const source=path.join(base,'source'),state=path.join(base,'state'),home=path.join(base,'home');
  fs.mkdirSync(source);fs.mkdirSync(home,{mode:0o700});
  const env={...process.env,AUTOPILOT_CONFIG_HOME:home};
  const run=(args,extra={})=>execFileSync(process.execPath,[cli,...args,'--project',source,'--json'],{encoding:'utf8',env:{...env,...extra}});
  return {base,source,state,home,run,env};
}
test('read-only config preserves roots and reports effective sources',t=>{
  const f=fixture(t),before=fs.readdirSync(f.base);
  assert.equal(JSON.parse(f.run(['config','get','documentation.mode'])).source,'unset');
  assert.deepEqual(fs.readdirSync(f.base),before);
  assert.equal(JSON.parse(f.run(['config','get','documentation.mode'],{AUTOPILOT_DOCUMENTATION_MODE:'standard'})).source,'environment');
  assert.deepEqual(JSON.parse(f.run(['config','get','documentation.mode','--config-value','documentation.mode=lean'],{AUTOPILOT_DOCUMENTATION_MODE:'standard'})),{value:'lean',source:'cli'});
});
test('private config preserves unknown keys and discovers exact checkout',t=>{
  const f=fixture(t),opts=['--state-dir',f.state];
  f.run(['config','set','custom.flag','true',...opts]);
  assert.equal(JSON.parse(f.run(['config','get','custom.flag'])).value,true);
  f.run(['config','set','documentation.mode','comprehensive']);
  assert.equal(JSON.parse(f.run(['config','get','documentation.mode'])).source,'project');
  assert.equal(JSON.parse(f.run(['config','show']))['documentation.mode'].value,'comprehensive');
  const config=JSON.parse(fs.readFileSync(path.join(f.state,'.autopilot/config.json')));
  assert.equal(config.custom.flag,true);
  f.run(['config','unset','documentation.mode']);
  assert.equal(JSON.parse(f.run(['config','get','documentation.mode'])).source,'unset');
  assert.equal(JSON.parse(f.run(['config','get','custom.flag'])).value,true);
});
test('stale mapping fails closed and explicit state remains usable after relocation',t=>{
  const f=fixture(t),old=f.source,newSource=path.join(f.base,'moved');
  f.run(['config','set','a','1','--state-dir',f.state]);
  fs.renameSync(old,newSource);
  assert.throws(()=>execFileSync(process.execPath,[cli,'config','get','a','--project',newSource,'--json'],{env:f.env,encoding:'utf8'}),/Checkout moved/);
  assert.equal(JSON.parse(execFileSync(process.execPath,[cli,'config','get','a','--project',newSource,'--state-dir',f.state,'--json'],{env:f.env,encoding:'utf8'})).value,1);
  fs.mkdirSync(old);
  assert.throws(()=>f.run(['config','get','a']),/Stale private state mapping/);
});
test('missing mapped state refuses fallback and explicit root takes precedence',t=>{
  const f=fixture(t),other=path.join(f.base,'other');
  f.run(['config','set','a','1','--state-dir',f.state]);
  fs.renameSync(f.state,other);
  assert.throws(()=>f.run(['config','get','a']),/Missing private state mapping target/);
  assert.equal(JSON.parse(f.run(['config','get','a','--state-dir',other])).value,1);
});
test('overlap, symlinks and simultaneous writers fail safely',t=>{
  const f=fixture(t),alias=path.join(f.base,'alias');
  assert.throws(()=>f.run(['config','set','a','1','--state-dir',path.join(f.source,'private')]),/overlap/);
  fs.symlinkSync(f.state,alias,'dir');
  assert.throws(()=>f.run(['config','set','a','1','--state-dir',alias]),/Private state operation failed/);
  f.run(['config','set','a','1','--state-dir',f.state]);
  const lock=path.join(f.state,'.autopilot','.update.lock');
  fs.writeFileSync(lock,'occupied');
  assert.throws(()=>f.run(['config','set','a','2']),/Another operation lock/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'.autopilot/config.json'))).a,1);
});
