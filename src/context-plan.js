import fs from 'node:fs';
import path from 'node:path';
import {findRegistry,metadata,selectNext} from './registry.js';
import {fileJSON} from './project.js';
import {configValue} from './config.js';

const present=file=>{try{fs.lstatSync(file);return true;}catch(error){if(error.code==='ENOENT')return false;return true;}};
const referenceFields=['source_refs','adr_refs','architecture_refs','optional_refs'];
function budget(value, fallback) {
  if(value===undefined)return fallback;
  if(!/^[1-9]\d*$/.test(String(value))||!Number.isSafeInteger(Number(value)))throw new Error('Context budgets must be positive safe integers');
  return Number(value);
}
export function referenceParts(relative) {
  if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.includes(':')||path.posix.isAbsolute(relative)||relative.split('/').some(p=>['..','.',''].includes(p)))throw new Error('unsafe-reference');
  const parts=relative.split('/');
  if(process.platform==='win32'&&parts.some(part=>/[ .]$/.test(part)))throw new Error('unsafe-reference');
  return parts;
}
function safeFile(root, relative) {
  let current=root;
  for(const part of referenceParts(relative)) {
    current=path.join(current,part);
    if(fs.lstatSync(current).isSymbolicLink())throw new Error('symlink-reference');
  }
  const stat=fs.statSync(current);
  if(!stat.isFile())throw new Error('not-a-file');
  fs.accessSync(current,fs.constants.R_OK);
  return {file:current,bytes:stat.size};
}

// Plans metadata only for referenced content; agents must read policies and resolve their instructions.
export function contextPlan(roots,{taskId,maxFiles,maxBytes}={},snapshot) {
  const limits={files:budget(maxFiles,12),bytes:budget(maxBytes,65536)};
  const blockers=[],warnings=[],missing=[],conflicts=[],entries=new Map();
  const {sourceRoot,stateRoot}=roots;
  if([sourceRoot,stateRoot].some(root=>fs.realpathSync(root)!==root))throw new Error('Context roots must be canonical');
  const result={task:null,selection:{mode:'legacy',method:taskId?'explicit':'selector'},readinessScope:'Preview only; Agent must read policies and resolve their instructions',required:[],optional:[],total:{files:0,bytes:0},remaining:{...limits},additionalCapacity:{files:0,bytes:0},limits,missing,conflicts,blockers,warnings,ready:false};
  let registry,state,policy;
  try {
    ({registry,state,policy}=snapshot??readContextState(roots));
  } catch {blockers.push('Authoritative state is inaccessible, malformed or unsafe');return result;}
  result.selection.mode=policy?.mode||'legacy';
  const byId=new Map();
  for(const record of registry.records) {
    if(!record||typeof record!=='object'||Array.isArray(record)){blockers.push('Invalid registry record');return result;}
    const id=metadata(record).id;
    if(['id','feature_id','task_id'].filter(key=>Object.hasOwn(record,key)).some(key=>record[key]!==id)){blockers.push('Conflicting task identity');return result;}
    if(!id||byId.has(id)){blockers.push('Missing or duplicate task ID');return result;}
    byId.set(id,record);
  }
  let selected;
  try {selected=taskId?byId.get(taskId):byId.get(selectNext(stateRoot,registry,{state,policy}).task?.id);}
  catch {blockers.push('Invalid selection metadata');return result;}
  if(!selected){blockers.push(taskId?'Task ID is not in the registry':'No eligible task; inspect project selection constraints');return result;}
  const task=metadata(selected);result.task={id:task.id,title:task.title};
  let inspected=0;
  function resource(rootName,rel,classification,reason,required=true,contentRead=false) {
    if(++inspected>128){if(!blockers.includes('Context reference limit exceeded'))blockers.push('Context reference limit exceeded');return;}
    const root=rootName==='state'?stateRoot:sourceRoot;
    let info;
    try {info=safeFile(root,rel);}catch(e){
      const issue={resource:`reference-${missing.length+1}`,reason:e.code==='ENOENT'?'missing':e.code==='EACCES'?'inaccessible':e.message==='unsafe-reference'?'unsafe-reference':'unsafe-or-unavailable',required};
      missing.push(issue);if(required)blockers.push(`Required ${issue.resource} is ${issue.reason}`);else warnings.push(`Optional ${issue.resource} is unavailable`);return;
    }
    const existing=entries.get(info.file);
    if(existing){existing.required ||= required;if(classification==='policy')existing.classification=classification;existing.contentRead ||= contentRead;if(!existing.reasons.includes(reason))existing.reasons.push(reason);return;}
    entries.set(info.file,{resource:`${rootName}:${rel}`,classification,reasons:[reason],bytes:info.bytes,required,contentRead,included:false});
  }
  if(registry.path)resource('state',registry.path,'registry','Task definition, acceptance criteria and dependencies',true,true);
  if(present(path.join(stateRoot,'.agent/state.json')))resource('state','.agent/state.json','checkpoint','Current continuation state',true,true);
  if(present(path.join(stateRoot,'.autopilot/config.json')))resource('state','.autopilot/config.json','configuration','Effective project selection and documentation policy',true,true);
  let policies=0;
  for(const [name,root,rel] of [['source',sourceRoot,'AGENTS.md'],['source',sourceRoot,'CLAUDE.md'],['state',stateRoot,'AGENTS.md'],['state',stateRoot,'CLAUDE.md'],['state',stateRoot,'.autopilot/POLICY.md']]) {
    if(present(path.join(root,rel))){resource(name,rel,'policy','Mandatory project/agent instructions');policies++;}
  }
  if(!policies)blockers.push('No mandatory project/agent policy found; supply authoritative instructions');
  const scopedDirectories=new Set();
  function scopedPolicies(rootName, relative) {
    let parts;
    try {parts=referenceParts(relative).slice(0,-1);}catch{return;}
    const root=rootName==='state'?stateRoot:sourceRoot;
    let directory=root;
    for(const [index,part] of parts.entries()) {
      directory=path.join(directory,part);
      if(scopedDirectories.has(directory))continue;
      if(scopedDirectories.size>=128) {
        if(!blockers.includes('Scoped instruction discovery limit exceeded'))blockers.push('Scoped instruction discovery limit exceeded');
        return;
      }
      try {
        const stat=fs.lstatSync(directory);
        if(stat.isSymbolicLink()||!stat.isDirectory())throw new Error('Unsafe instruction scope');
      } catch(error) {
        if(error.code!=='ENOENT'&&!blockers.includes('Cannot inspect scoped mandatory instructions'))
          blockers.push('Cannot inspect scoped mandatory instructions');
        return;
      }
      scopedDirectories.add(directory);
      for(const name of ['AGENTS.md','CLAUDE.md']) {
        if(present(path.join(directory,name))) {
          resource(rootName,[...parts.slice(0,index+1),name].join('/'),'policy','Scoped mandatory agent instructions');
        }
      }
    }
  }
  const visiting=new Set(),visited=new Set();
  function visit(record) {
    const id=metadata(record).id;
    if(visiting.has(id)){blockers.push('Dependency cycle');return;}
    if(visited.has(id))return;
    if(visited.size+visiting.size>=128){blockers.push('Dependency context limit exceeded');return;}
    visiting.add(id);
    if(record.dependencies!==undefined&&!Array.isArray(record.dependencies))blockers.push('Invalid dependency list');
    for(const dep of Array.isArray(record.dependencies)?record.dependencies:[]) {
      const key=typeof dep==='string'?dep:dep?.id;
      if(!byId.has(key)){blockers.push('Missing dependency record');continue;}
      visit(byId.get(key));
    }
    for(const field of referenceFields) {
      if(record[field]===undefined)continue;
      if(!Array.isArray(record[field])){blockers.push('Unsupported reference list');continue;}
      if(record[field].length>128){blockers.push('Context reference limit exceeded');continue;}
      for(const ref of record[field]) {
        const structured=ref&&typeof ref==='object'&&!Array.isArray(ref);
        const root=structured?ref.root:'source',rel=structured?ref.path:ref;
        if(!['source','state'].includes(root)||(structured&&ref.required!==undefined&&typeof ref.required!=='boolean')){conflicts.push('Unsupported reference root or requirement');blockers.push('Resolve conflicting reference');continue;}
        resource(root,rel,field==='adr_refs'?'adr':field==='architecture_refs'?'architecture':'reference',id===task.id?'Explicit task reference':'Explicit dependency reference',field!=='optional_refs'&&ref?.required!==false);
        scopedPolicies(root,rel);
      }
    }
    visiting.delete(id);visited.add(id);
  }
  visit(selected);
  const all=[...entries.values()];
  const required=all.filter(e=>e.required),optional=all.filter(e=>!e.required);
  let files=required.length,bytes=required.reduce((sum,e)=>sum+e.bytes,0);
  const additional={files:Math.max(0,files-limits.files),bytes:Math.max(0,bytes-limits.bytes)};
  if(additional.files||additional.bytes)blockers.push('Mandatory context exceeds budget; increase capacity');
  for(const entry of required)entry.included=!(additional.files||additional.bytes);
  for(const entry of optional)if(!blockers.length&&files+1<=limits.files&&bytes+entry.bytes<=limits.bytes){entry.included=true;files++;bytes+=entry.bytes;}
  result.required=required;result.optional=optional;
  result.additionalCapacity=additional;
  result.total={files:all.filter(e=>e.included).length,bytes:all.filter(e=>e.included).reduce((sum,e)=>sum+e.bytes,0)};
  result.remaining={files:limits.files-result.total.files,bytes:limits.bytes-result.total.bytes};
  warnings.push('Referenced content and policy instructions are not read by this preview; Agent must read and honor them, then resolve additional mandatory references.');
  result.ready=!blockers.length;
  return result;
}

export function readContextState({stateRoot},readFile) {
    // Validate before the existing readers can follow a redirected authoritative file.
    for(const rel of ['docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json','.agent/state.json','.autopilot/config.json']) {
      try {safeFile(stateRoot,rel);}catch(e){if(e.code!=='ENOENT')throw e;}
    }
    const registry=findRegistry(stateRoot,'feature',readFile);
    const state=fileJSON(stateRoot,'.agent/state.json',readFile)||{};
    const policy=configValue(stateRoot,'selection',undefined,readFile)[1];
    return {registry,state,policy};
}
