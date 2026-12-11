import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {adapter} from './registry.js';
import {ensureSafe,sha} from './project.js';
import {isGitCheckout} from './roots.js';
import {acquireOperationLock} from './operation-lock.js';

const journalRel='.autopilot/backups/registry-add.json';
const locations=['docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json'];
function rejectSymlinks(file) {
  for(let current=file;;current=path.dirname(current)) {
    if(fs.lstatSync(current).isSymbolicLink())throw new Error('Symlink not supported');
    if(path.dirname(current)===current)break;
  }
}
export function safeAbsolute(file) {
  const absolute=path.resolve(file);
  rejectSymlinks(absolute);
  if(!fs.statSync(absolute).isFile())throw new Error('Expected private JSON file');
  if(isGitCheckout(path.dirname(absolute)))throw new Error('Registry input must be outside Git');
  return absolute;
}
function readJSON(file) {
  try {return JSON.parse(fs.readFileSync(file,'utf8'));}
  catch {throw new Error('Invalid private registry JSON');}
}
export function atomic(file, bytes, expected) {
  const tmp=file+'.registry-'+crypto.randomUUID()+'.tmp';
  let fd;
  try {
    fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    if(expected && !fs.readFileSync(file).equals(expected))throw new Error('Concurrent registry modification');
    fs.renameSync(tmp,file);
  } finally {if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
function registryPath(root) {
  const found=locations.filter(rel=>fs.existsSync(ensureSafe(root,rel)));
  if(found.length!==1)throw new Error('Expected one existing registry');
  return found[0];
}
export function registry(root,readFile=fs.readFileSync) {
  const rel=registryPath(root),file=ensureSafe(root,rel),before=readFile(file);
  let raw;
  try {raw=JSON.parse(before.toString('utf8'));}
  catch {throw new Error('Invalid private registry JSON');}
  const r=adapter(raw);
  if(!r.write)throw new Error('Registry shape is read-only');
  if(!Array.isArray(raw)) {
    if(['features','tasks','items','registry'].filter(k=>Object.hasOwn(raw,k)).length!==1)throw new Error('Ambiguous registry collections');
    for(const key of ['schema_version','schemaVersion','version'])if(Object.hasOwn(raw,key)&&!['2','2.1','2.2','2.3','2.4','3'].includes(String(raw[key])))throw new Error('Unknown registry version');
  }
  return {rel,file,before,r};
}
function validate(records, additions) {
  if(!Array.isArray(additions)||!additions.length)throw new Error('Input must be a nonempty task array');
  const byId=new Map();
  for(const entry of [...records,...additions]) {
    if(!entry||typeof entry!=='object'||Array.isArray(entry))throw new Error('Invalid task');
    const ids=['id','feature_id','task_id'].filter(k=>Object.hasOwn(entry,k)).map(k=>entry[k]);
    const id=ids[0];
    if(typeof id!=='string'||!/^[-\w]{1,120}$/.test(id)||ids.some(v=>v!==id)||byId.has(id))throw new Error('Missing, conflicting or duplicate task ID');
    if(entry.dependencies!==undefined&&(!Array.isArray(entry.dependencies)||entry.dependencies.some(d=>typeof d!=='string')))throw new Error('Unsupported dependency list');
    byId.set(id,entry);
  }
  for(const entry of additions) {
    if(typeof entry.title!=='string'||!entry.title.trim()||entry.status!=='NOT_STARTED'||!['P0','P1','P2','P3','UNCLASSIFIED'].includes(entry.priority)||!['REQUIRED','OPTIONAL','POST_MVP','UNCLASSIFIED'].includes(entry.mvp))throw new Error('Invalid new task fields or classifications');
  }
  const visited=new Set(),pending=new Set();
  function visit(id) {
    if(pending.has(id))throw new Error('Dependency cycle');
    if(visited.has(id))return;
    if(!byId.has(id))throw new Error('Missing dependency');
    pending.add(id);for(const dep of byId.get(id).dependencies??[])visit(dep);pending.delete(id);visited.add(id);
  }
  for(const id of byId.keys())visit(id);
}
function expectedDigest(value, option) {
  if(value===undefined)return undefined;
  if(typeof value!=='string'||value.length!==64||!/^[a-f0-9]+$/i.test(value)) {
    throw new Error(`Registry baseline option ${option} requires 64 hexadecimal characters`);
  }
  return value.toLowerCase();
}

export function previewRegistryAddition(current,additions) {
  validate(current.r.records,additions);
  return Buffer.from(JSON.stringify(current.r.write([...current.r.records,...additions]),null,2)+'\n');
}

function checkBaseline(root, registryBytes, registryDigest, checkpointDigest) {
  if(registryDigest!==undefined&&sha(registryBytes)!==registryDigest)throw new Error('Stale Registry baseline: Registry SHA-256 mismatch');
  if(checkpointDigest===undefined)return;
  let checkpointBytes;
  try {
    const file=ensureSafe(root,'.agent/state.json');
    if(!fs.lstatSync(file).isFile())throw new Error();
    checkpointBytes=fs.readFileSync(file);
  } catch {
    throw new Error('Registry baseline checkpoint must be an accessible regular file without symlinks');
  }
  if(sha(checkpointBytes)!==checkpointDigest)throw new Error('Stale Registry baseline: checkpoint SHA-256 mismatch');
}

export function registryAdd(root, {from,dryRun=false,undo=false,expectRegistrySha256,expectCheckpointSha256}={}) {
  const registryDigest=expectedDigest(expectRegistrySha256,'--expect-registry-sha256');
  const checkpointDigest=expectedDigest(expectCheckpointSha256,'--expect-checkpoint-sha256');
  if(undo&&(registryDigest!==undefined||checkpointDigest!==undefined))throw new Error('Registry baseline options are only for registry add');
  root=path.resolve(root);
  rejectSymlinks(root);
  if(isGitCheckout(root))throw new Error('Registry writes require private state outside Git');
  const journal=ensureSafe(root,journalRel);
  const previous=fs.existsSync(journal)?readJSON(journal):null;
  const current=registry(root);
  if(previous && (previous.schema!==1||previous.root!==root||previous.path!==current.rel||typeof previous.before!=='string'||sha(Buffer.from(previous.before,'base64'))!==previous.beforeHash||!/^\w{64}$/.test(previous.afterHash)||!['pending','complete','undone'].includes(previous.status)))throw new Error('Invalid recovery journal');
  if(!undo&&previous?.status==='pending')throw new Error('Unresolved registry operation; inspect private backup and run registry undo');
  let after;
  if(undo) {
    if(!previous||previous.status==='undone')throw new Error('No registry addition to undo');
    const hash=sha(current.before);
    if(hash!==previous.afterHash&&hash!==previous.beforeHash)throw new Error('Recovery conflict; preserve user edits');
    after=Buffer.from(previous.before,'base64');
  } else {
    if(!from||from.split(/[\\/]/).includes('..'))throw new Error('Provide safe --from private JSON file');
    const additions=readJSON(safeAbsolute(from));
    after=previewRegistryAddition(current,additions);
    if(dryRun) {
      checkBaseline(root,current.before,registryDigest,checkpointDigest);
      return {status:'preview',additions:additions.length,files:[current.rel,journalRel],executed:false};
    }
  }
  if(dryRun)return {status:'undo-preview',files:[current.rel,journalRel],executed:false};
  const unlock=acquireOperationLock(root,'registry');
  try {
    const lockedFile=registryDigest===undefined?current.file:ensureSafe(root,registryPath(root));
    const lockedBytes=fs.readFileSync(lockedFile);
    checkBaseline(root,lockedBytes,registryDigest,checkpointDigest);
    if(lockedFile!==current.file||!lockedBytes.equals(current.before)||JSON.stringify(fs.existsSync(journal)?readJSON(journal):null)!==JSON.stringify(previous))throw new Error('Concurrent registry modification');
    fs.mkdirSync(path.dirname(journal),{recursive:true,mode:0o700});
    const record=undo?previous:{schema:1,root,path:current.rel,before:current.before.toString('base64'),beforeHash:sha(current.before),afterHash:sha(after),status:'pending'};
    if(!undo) {
      if(previous)fs.writeFileSync(ensureSafe(root,`.autopilot/backups/registry-add-${crypto.randomUUID()}.json`),JSON.stringify(previous),{flag:'wx',mode:0o600});
      atomic(journal,JSON.stringify(record));
    }
    if(!fs.readFileSync(current.file).equals(current.before))throw new Error('Concurrent registry modification');
    atomic(current.file,after,current.before);
    atomic(journal,JSON.stringify({...record,status:undo?'undone':'complete'}));
    return {status:undo?'undone':'added',files:[current.rel,journalRel]};
  } finally {unlock();}
}
