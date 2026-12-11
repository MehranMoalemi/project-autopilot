import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const HANDOFF = 'AUTOPILOT_UPGRADE_LOCK_TOKEN';
function lockFile(root) {
  const directory = path.join(root, '.autopilot');
  if (fs.existsSync(directory) && fs.lstatSync(directory).isSymbolicLink()) throw new Error('Symlink not supported in managed path');
  const file = path.join(directory, '.update.lock');
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('Symlink not supported in managed path');
  return file;
}

function pendingOperation(root,name) {
  const directory=path.join(root,'.autopilot','backups');
  const file=path.join(directory,`${name}.json`);
  if(fs.existsSync(directory)&&fs.lstatSync(directory).isSymbolicLink())throw new Error('Unsafe recovery directory');
  try {fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return;throw e;}
  const info=fs.lstatSync(file);
  if(!info.isFile()||info.size>1024*1024)throw new Error('Unsafe recovery journal');
  const record=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!record||!['complete','undone'].includes(record.status))throw new Error(name==='task-transition'
    ?'Pending task recovery; inspect task undo --dry-run':'Pending Registry recovery; inspect registry undo --dry-run');
}
function pending(root,operation) {
  if(operation!=='task-recovery')pendingOperation(root,'task-transition');
  if(operation!=='registry-recovery')pendingOperation(root,'registry-add');
}
export function acquireOperationLock(root, operation = 'update', grant, sourceRoot) {
  const file = lockFile(root);
  pending(root,operation);
  if (process.env[HANDOFF]) throw new Error('Upgrade lock handoff has invalid ownership');
  if (grant) {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    const {payload,signature} = grant;
    if (!process.connected || record.kind !== 'upgrade' || operation !== 'update' ||
        payload.operation !== operation || payload.stateRoot !== root || payload.sourceRoot !== sourceRoot ||
        payload.childPid !== process.pid || payload.ownerPid !== process.ppid ||
        record.ownerPid !== process.ppid || payload.lockId !== record.token ||
        !crypto.verify(null, Buffer.from(JSON.stringify(payload)), record.publicKey, Buffer.from(signature,'base64'))) {
      throw new Error('Upgrade lock handoff has invalid ownership');
    }
    // Exclusive create is the consumption point. Keep the receipt until child exit.
    fs.writeFileSync(file+'.handoff', record.token, {flag:'wx',mode:0o600});
    return () => {};
  }
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const record = {ownerPid:process.pid, token:crypto.randomBytes(32).toString('hex'), kind:'operation'};
  try { fs.writeFileSync(file, JSON.stringify(record), {flag:'wx', mode:0o600}); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another operation lock exists; inspect the private lock and journal before retrying');
    throw error;
  }
  const unlock=() => {
    const current = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (current.token !== record.token || current.ownerPid !== process.pid) throw new Error('Operation lock ownership changed; inspect it manually');
    fs.unlinkSync(file);
  };
  try {pending(root,operation);}
  catch(error) {unlock();throw error;}
  return unlock;
}

export function acquireUpgradeLock(root) {
  pending(root,'upgrade');
  if (process.env[HANDOFF]) throw new Error('Nested upgrade is not supported');
  const file = lockFile(root);
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
  const record = {ownerPid:process.pid, token:crypto.randomUUID(), kind:'upgrade', publicKey:publicKey.export({type:'spki',format:'pem'})};
  try { fs.writeFileSync(file, JSON.stringify(record), {flag:'wx', mode:0o600}); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another operation lock exists; inspect the private lock and journal before retrying');
    throw error;
  }
  let issued=false;
  const operation={
    authorize(child,sourceRoot) {
      const current=JSON.parse(fs.readFileSync(file,'utf8'));
      if (issued || !child.connected || !child.pid || current.token!==record.token) throw new Error('Invalid upgrade handoff');
      issued=true;
      const payload={operation:'update',sourceRoot:fs.realpathSync(sourceRoot),stateRoot:fs.realpathSync(root),childPid:child.pid,ownerPid:process.pid,lockId:record.token};
      const signature=crypto.sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64');
      return {payload,signature};
    },
    consumed() {
      return fs.existsSync(file+'.handoff') && fs.readFileSync(file+'.handoff','utf8')===record.token;
    },
    release() {
      const current = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (current.token !== record.token || current.ownerPid !== process.pid) throw new Error('Upgrade lock ownership changed; inspect it manually');
      const claim = `${file}.handoff`;
      if (fs.existsSync(claim)) fs.unlinkSync(claim);
      fs.unlinkSync(file);
    },
  };
  try {pending(root,'upgrade');}
  catch(error) {operation.release();throw error;}
  return operation;
}
