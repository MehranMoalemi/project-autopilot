import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {acquireUpgradeLock,acquireOperationLock} from '../src/operation-lock.js';

const lockModule=new URL('../src/operation-lock.js',import.meta.url).href;
function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'handoff-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const script=path.join(root,'child.mjs');
  fs.writeFileSync(script,`import {acquireOperationLock} from ${JSON.stringify(lockModule)};
    process.on('message',({grant,operation,source,state})=>{
      try { acquireOperationLock(state,operation,grant,source);process.send(true); }
      catch { process.send(false); }
    });`);
  function spawn() {
    const child=fork(script,{execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
    t.after(()=>{if(child.connected) child.kill();});
    return child;
  }
  async function attempt(child,grant,overrides={}) {
    const reply=once(child,'message');
    child.send({grant,operation:'update',state:root,source:root,...overrides});
    return (await reply)[0];
  }
  return {root,spawn,attempt};
}

test('only the intended live child consumes one signed update grant',async t=>{
  const {root,spawn,attempt}=fixture(t);
  const lock=acquireUpgradeLock(root), child=spawn(), sibling=spawn();
  const grant=lock.authorize(child,root);
  assert.throws(()=>lock.authorize(sibling,root));
  assert.equal(await attempt(sibling,{...grant,payload:{...grant.payload,childPid:sibling.pid}}),false);
  for(const overrides of [{operation:'rollback'},{source:path.dirname(root)},{state:path.dirname(root)}])
    assert.equal(await attempt(child,grant,overrides),false);
  assert.equal(await attempt(child,{...grant,signature:'invalid'}),false);
  assert.deepEqual(await Promise.all([attempt(child,grant),attempt(sibling,grant)]),[true,false]);
  assert.equal(await attempt(child,grant),false);
  for(const operation of ['update','rollback']) assert.throws(()=>acquireOperationLock(root,operation),/lock exists/);
  const exited=once(child,'exit');child.kill();await exited;
  assert.equal(lock.consumed(),true);
  lock.release();
  const next=acquireUpgradeLock(root);
  assert.equal(await attempt(sibling,grant),false);
  next.release();
});

test('exit before issuance and revocation before consumption fail closed',async t=>{
  const {root,spawn,attempt}=fixture(t);
  const child=spawn(), lock=acquireUpgradeLock(root);
  const exited=once(child,'exit');child.kill();await exited;
  assert.throws(()=>lock.authorize(child,root));
  const live=spawn(), grant=lock.authorize(live,root);
  lock.release();
  assert.equal(await attempt(live,grant),false);
});

test('parent interruption closes IPC and leaves the operation locked for recovery',async t=>{
  const {root}=fixture(t);
  const parentScript=path.join(root,'parent.mjs');
  fs.writeFileSync(parentScript,`import {acquireUpgradeLock} from ${JSON.stringify(lockModule)};
    import {fork} from 'node:child_process';
    const lock=acquireUpgradeLock(process.cwd());
    const child=fork('orphan.mjs',{stdio:['ignore','ignore','ignore','ipc']});
    child.once('spawn',()=>child.send(lock.authorize(child,process.cwd())));
    child.on('message',()=>process.send('ready'));`);
  fs.writeFileSync(path.join(root,'orphan.mjs'),`import {acquireOperationLock} from ${JSON.stringify(lockModule)};
    import fs from 'node:fs';
    process.once('message',grant=>{
      process.once('disconnect',()=>{
        let accepted=false;
        try {acquireOperationLock(process.cwd(),'update',grant,process.cwd());accepted=true;} catch {}
        fs.writeFileSync('result.tmp',String(accepted));
        fs.renameSync('result.tmp','result');
      });
      process.send('ready');
    });`);
  const parent=fork(parentScript,{cwd:root,execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
  t.after(()=>{if(parent.connected) parent.kill();});
  await once(parent,'message');
  const result=path.join(root,'result');
  const parentExit=once(parent,'exit');
  parent.kill('SIGKILL');
  await parentExit;
  for(let i=0;i<200 && !fs.existsSync(result);i++) await new Promise(resolve=>setTimeout(resolve,10));
  if (fs.existsSync(result)) assert.equal(fs.readFileSync(result,'utf8'),'false');
  assert.throws(()=>acquireOperationLock(root),/lock exists/);
});
