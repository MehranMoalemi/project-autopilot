import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {acquireOperationLock} from './operation-lock.js';
import {ensureSafe} from './project.js';

const defaults={report:{gsap_cdn:false}};
const mappingHome=()=>process.env.AUTOPILOT_CONFIG_HOME || path.join(os.homedir(),'.config','project-autopilot');
function mappingPath(source) {
  const requested=path.resolve(mappingHome());
  safeFile(requested);
  let existing=requested;
  while(!fs.existsSync(existing))existing=path.dirname(existing);
  const home=path.join(fs.realpathSync(existing),path.relative(existing,requested));
  safeFile(home);
  if(home===source||home.startsWith(source+path.sep)||source.startsWith(home+path.sep))throw new Error('Private mapping directory overlaps the checkout');
  const ancestor=fs.existsSync(home)?home:fs.realpathSync(existing);
  try {execFileSync('git',['-C',ancestor,'rev-parse','--show-toplevel'],{stdio:'ignore'});throw new Error('Private mapping directory is inside Git');}
  catch(error){if(error.message==='Private mapping directory is inside Git')throw error;}
  if(fs.existsSync(home)&&process.platform!=='win32'&&(fs.statSync(home).mode&0o077))throw new Error('Private mapping directory has unsafe permissions');
  const directory=path.join(home,'checkouts');
  if(fs.existsSync(directory)&&process.platform!=='win32'&&(fs.statSync(directory).mode&0o077))throw new Error('Private mapping directory has unsafe permissions');
  return path.join(directory,crypto.createHash('sha256').update(source).digest('hex')+'.json');
}
const identity=source=>{const stat=fs.statSync(source);return {source,dev:stat.dev,ino:stat.ino,birthtimeMs:stat.birthtimeMs};};
function safeFile(file) {
  let current=path.parse(file).root;
  for(const part of path.relative(current,file).split(path.sep)) {
    current=path.join(current,part);
    if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('Configuration path contains a symlink');
  }
  return file;
}
function readObject(file, readFile=fs.readFileSync) {
  safeFile(file);
  if(!fs.existsSync(file))return null;
  const value=JSON.parse(readFile(file).toString('utf8'));
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid configuration object');
  return value;
}
function atomic(file,value) {
  safeFile(file);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temporary=file+'.tmp-'+crypto.randomUUID();
  try {fs.writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}
  finally {if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
}
export function mappedState(source) {
  const actual=identity(source);
  const file=mappingPath(source);
  const record=readObject(file);
  if(!record){
    const directory=path.dirname(file);
    if(fs.existsSync(directory))for(const name of fs.readdirSync(directory)){
      if(!name.endsWith('.json'))continue;
      const previous=readObject(path.join(directory,name));
      if(previous.dev===actual.dev&&previous.ino===actual.ino&&previous.birthtimeMs===actual.birthtimeMs)
        throw new Error('Checkout moved; use --state-dir explicitly to reconnect private state');
    }
    return null;
  }
  if(record.source!==actual.source||record.dev!==actual.dev||record.ino!==actual.ino||record.birthtimeMs!==actual.birthtimeMs)throw new Error('Stale private state mapping; use --state-dir explicitly');
  if(typeof record.state!=='string'||!fs.existsSync(record.state))throw new Error('Missing private state mapping target; use --state-dir explicitly');
  return record.state;
}
export function saveMapping(source,state) {
  const file=mappingPath(source);
  const old=readObject(file);
  const next={...identity(source),state};
  if(old&&(old.state!==state||old.dev!==next.dev||old.ino!==next.ino||old.birthtimeMs!==next.birthtimeMs))throw new Error('Conflicting private state mapping; resolve it manually');
  if(!old)atomic(file,next);
}
export function configValue(root,key,cli,readFile) {
  let existing=path.resolve(root);
  while(!fs.existsSync(existing))existing=path.dirname(existing);
  const canonicalRoot=path.join(fs.realpathSync(existing),path.relative(existing,path.resolve(root)));
  const current=readObject(ensureSafe(canonicalRoot,'.autopilot/config.json'),readFile)||{};
  const env=process.env['AUTOPILOT_'+key.toUpperCase().replace(/\W/g,'_')];
  return [['cli',cli],['environment',env],['project',valueAt(current,key)],['default',valueAt(defaults,key)]].find(([,v])=>v!==undefined) || ['unset',null];
}
function parts(key) {
  if(!/^[a-zA-Z][\w-]*(\.[a-zA-Z][\w-]*)*$/.test(key)||key.split('.').some(p=>['__proto__','constructor','prototype'].includes(p)))throw new Error('Invalid configuration key');
  return key.split('.');
}
function valueAt(data,key) {return parts(key).reduce((v,p)=>v&&typeof v==='object'?v[p]:undefined,data);}
function leafKeys(value,prefix='') {
  return Object.entries(value).flatMap(([key,item])=>{
    const name=prefix?prefix+'.'+key:key;
    return item&&typeof item==='object'&&!Array.isArray(item)?leafKeys(item,name):[name];
  });
}
function assign(data,key,value,remove=false) {
  const names=parts(key);let target=data;
  for(const part of names.slice(0,-1)){if(target[part]===undefined)target[part]={};if(!target[part]||typeof target[part]!=='object'||Array.isArray(target[part]))throw new Error('Configuration key conflicts with an existing value');target=target[part];}
  if(remove)delete target[names.at(-1)];else target[names.at(-1)]=value;
}
export function config(roots,action,key,value,cli={}) {
  const file=ensureSafe(roots.stateRoot,'.autopilot/config.json');
  const current=readObject(file)||{};
  if(['show','get'].includes(action)) {
    const keys=action==='get'?[key]:[...new Set([...leafKeys(defaults),...leafKeys(current),...leafKeys(cli)])];
    const result={};
    for(const name of keys) {
      const [source,value]=configValue(roots.stateRoot,name,valueAt(cli,name));
      result[name]={value,source};
    }
    return action==='get'?result[key]:result;
  }
  if(!['set','unset'].includes(action))throw new Error('Use config show|get|set|unset');
  if(!roots.split)throw new Error('Configuration writes require a private --state-dir');
  fs.mkdirSync(roots.stateRoot,{recursive:true,mode:0o700});
  const unlock=acquireOperationLock(roots.stateRoot,'config');
  try {
    const latest=readObject(file)||{};
    if(JSON.stringify(latest)!==JSON.stringify(current))throw new Error('Configuration changed during planning');
    assign(latest,key,value,action==='unset');
    if(JSON.stringify(latest)!==JSON.stringify(current))atomic(file,latest);
    saveMapping(roots.sourceRoot,roots.stateRoot);
    return {changed:JSON.stringify(latest)!==JSON.stringify(current),key};
  } finally {unlock();}
}
