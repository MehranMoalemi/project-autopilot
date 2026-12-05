import fs from 'node:fs';
import path from 'node:path';
import {acquireOperationLock} from './operation-lock.js';
import {fileJSON,ensureSafe} from './project.js';
import {configValue} from './config.js';
import {recommendTiers} from './recommendation.js';

const KNOWN = ['features','tasks','items','registry'];
function isRecord(x){return x!==null && typeof x==='object' && !Array.isArray(x);}
export function adapter(data, kind='feature') {
  if(Array.isArray(data))return {shape:'array',records:data,write:v=>v};
  if(!isRecord(data))return {shape:'missing',records:[],write:null};
  const keys=kind==='bug'?['bugs','issues','items','registry']:KNOWN;
  for(const key of keys) {
    const value=data[key];
    if(Array.isArray(value))return {shape:`array:${key}`,records:value,write:items=>({...data,[key]:items})};
    if(isRecord(value)&&Object.values(value).every(isRecord))return {shape:`map:${key}`,records:Object.entries(value).map(([id,r])=>({id,...r})),write:null};
  }
  if(Object.keys(data).length && Object.values(data).every(isRecord))return {shape:'map:root',records:Object.entries(data).map(([id,r])=>({id,...r})),write:null};
  return {shape:'unrecognized',records:[],write:null};
}
export function findRegistry(root, kind='feature', readFile) {
  const names=kind==='bug'?['docs/bugs/BUG_REGISTRY.json','docs/BUG_REGISTRY.json']:
    ['docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json'];
  for(const rel of names) {
    const data=fileJSON(root,rel,readFile);
    if(data!==null)return {path:rel,raw:data,...adapter(data,kind)};
  }
  return {path:null,raw:null,...adapter(null,kind)};
}
function id(x){return String(x.id||x.feature_id||x.task_id||x.bug_id||'').trim();}
const ranks = new Map(Object.entries({P0:0,P1:1,P2:2,P3:3,CRITICAL:0,HIGH:1,MEDIUM:2,LOW:3}));
const mvpValues = new Set(['REQUIRED','OPTIONAL','POST_MVP','UNCLASSIFIED']);
const aliases = ['id','feature_id','task_id','bug_id'];

export function migrationPlan(root) {
  const registry=findRegistry(root);
  const {shape,path:rel,raw}=registry;
  const report={shape,affected:[],ambiguities:[]};
  if (!registry.write) report.ambiguities.push('Read-only or unsupported registry shape');
  if (isRecord(raw)) {
    if (KNOWN.filter(key=>Object.hasOwn(raw,key)).length>1) report.ambiguities.push('Multiple registry collections');
    for (const key of ['schema_version','schemaVersion','version']) {
      if (Object.hasOwn(raw,key) && !['2','2.1','2.2','2.3','2.4','3'].includes(String(raw[key])))
        report.ambiguities.push('Unknown registry version');
    }
  }
  if (['docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json'].every(p=>fs.existsSync(ensureSafe(root,p)))) report.ambiguities.push('Multiple feature registry files');
  const seen=new Set();
  const records=registry.records.map(record=>{
    if (!isRecord(record)) {report.ambiguities.push('Invalid record');return record;}
    const ids=aliases.filter(k=>Object.hasOwn(record,k)).map(k=>record[k]);
    const key=id(record);
    if (!key || ids.some(v=>v!==key) || seen.has(key)) report.ambiguities.push('Missing, duplicate or conflicting ID');
    seen.add(key);
    const missing=['priority','mvp'].filter(k=>!Object.hasOwn(record,k));
    if (missing.length) report.affected.push({id:key,missing});
    if ('priority' in record && !ranks.has(record.priority) && record.priority!=='UNCLASSIFIED') report.ambiguities.push(key+' has unknown priority');
    if ('mvp' in record && !mvpValues.has(record.mvp)) report.ambiguities.push(key+' has unknown MVP value');
    return {...record,...Object.fromEntries(missing.map(k=>[k,'UNCLASSIFIED']))};
  });
  if (report.ambiguities.length || !report.affected.length) return {report};
  const before=fs.readFileSync(ensureSafe(root,rel));
  if (JSON.stringify(JSON.parse(before))!==JSON.stringify(raw)) throw new Error('Registry changed during planning');
  return {report,action:{path:rel,before,after:Buffer.from(JSON.stringify(registry.write(records),null,2)+'\n')}};
}

export function metadata(x){return {id:id(x),title:String(x.title||x.name||x.feature||x.summary||id(x)||'Untitled'),status:String(x.status||x.state||'UNKNOWN').toUpperCase(),priority:ranks.has(String(x.priority).toUpperCase())?String(x.priority).toUpperCase():'UNCLASSIFIED',mvp:mvpValues.has(x.mvp)?x.mvp:'UNCLASSIFIED',milestone:x.milestone,type:String(x.type||x.category||'').toUpperCase(),description:String(x.description||x.summary||'').slice(0,2000),dependencies:Array.isArray(x.dependencies)?x.dependencies:[]};}
const GOOD = new Set(['VERIFIED','DONE','COMPLETED','CLOSED','RESOLVED']);
const CLOSED = new Set([...GOOD,'CANCELLED','DEFERRED','DUPLICATE']);
const PRIORITY = {'CRITICAL':0,'HIGH':1,'MEDIUM':2,'LOW':3};
export function selectNext(root, r=findRegistry(root), context) {
  if(r.shape==='unrecognized' || r.shape==='missing')return {task:null,problem:`Unsupported or missing registry (${r.shape})`,shape:r.shape,path:r.path};
  const state=context?context.state:fileJSON(root,'.agent/state.json')||{};
  const active=state.active_task||state.activeTask||null;
  const policy=context?context.policy:configValue(root,'selection')[1];
  if (policy?.mode && policy.mode!=='legacy') {
    const result={shape:r.shape,path:r.path,active};
    if (!['priority','mvp-first'].includes(policy.mode)) return {...result,task:null,problem:'Use the configured project selector'};
    if (policy.allowedIds !== undefined && (!Array.isArray(policy.allowedIds) || policy.allowedIds.some(id=>typeof id!=='string')))
      return {...result,task:null,problem:'Resolve invalid allowed task IDs in selection policy'};
    if (r.records.some(t=>!isRecord(t) || ('dependencies' in t && !Array.isArray(t.dependencies)))) return {...result,task:null,problem:'Resolve invalid task or dependency list'};
    const tasks=r.records.map(metadata);
    const byId=new Map(tasks.map(t=>[t.id,t]));
    if (byId.size!==tasks.length || byId.has('')) return {...result,task:null,problem:'Resolve duplicate or missing task IDs'};
    const allowed=t=>(!policy.milestone || t.milestone===policy.milestone) &&
      (!policy.allowedIds || (Array.isArray(policy.allowedIds) && policy.allowedIds.includes(t.id)));
    const candidates=new Set(), visiting=new Set();
    function visit(task) {
      if (GOOD.has(task.status) || candidates.has(task.id)) return;
      if (!allowed(task) || (policy.mode==='mvp-first' && task.mvp==='POST_MVP')) throw new Error('Dependency outside allowed scope: '+task.id);
      if (visiting.has(task.id)) throw new Error('Resolve dependency cycle at '+task.id);
      if (CLOSED.has(task.status) || task.status==='BLOCKED') throw new Error('Resolve blocked dependency '+task.id);
      visiting.add(task.id);
      for (const dep of task.dependencies) {
        const key=typeof dep==='string'?dep:dep?.id;
        if (!byId.has(key)) throw new Error('Resolve missing dependency for '+task.id);
        visit(byId.get(key));
      }
      visiting.delete(task.id);
      candidates.add(task.id);
    }
    try {
      for (const task of tasks.filter(allowed)) {
        if (CLOSED.has(task.status) || (policy.mode==='mvp-first'?task.mvp!=='REQUIRED':task.status==='BLOCKED')) continue;
        visit(task);
      }
    } catch (error) {return {...result,task:null,problem:error.message};}
    const ready=tasks.filter(t=>candidates.has(t.id) && t.dependencies.every(d=>GOOD.has(byId.get(typeof d==='string'?d:d.id)?.status)));
    ready.sort((a,b)=>(ranks.get(a.priority)??4)-(ranks.get(b.priority)??4));
    return {...result,task:ready.find(t=>t.id===active)??ready[0]??null,eligible:ready.length,...(!ready.length && {problem:'No eligible work in the configured scope'})};
  }
  const done=new Set(r.records.filter(x=>GOOD.has(metadata(x).status)).map(id));
  const possibilities=r.records.map((t,index)=>({task:metadata(t),index})).filter(({task})=>{
    if(!task.id || CLOSED.has(task.status)||task.status==='BLOCKED'||task.id===active)return false;
    return task.dependencies.every(d=>done.has(typeof d==='string'?d:String(d.id||'')));
  });
  possibilities.sort((a,b)=>(PRIORITY[a.task.priority]??2)-(PRIORITY[b.task.priority]??2)||a.index-b.index);
  return {task:possibilities[0]?.task||null,eligible:possibilities.length,shape:r.shape,path:r.path,active};
}
export function recommend(task, {catalog, evidence=task, now}={}) {
  if(!task)return null;
  const t=(task.title+' '+task.type+' '+task.description).toLowerCase();
  const coding=/\b(implement|integration|api|backend|frontend|code|test|bug|fix|refactor|migration|database|build|dashboard|component|typescript|python)\b|پیاده|کدنویسی|تست|باگ|رفع/.test(t);
  const product=/\b(ux research|design direction|product strategy|copywriting|brand identity|visual direction)\b|تحقیق کاربر|جهت.گیری طراحی|استراتژی محصول|هویت بصری/.test(t);
  return {model:product&&!coding?'Claude':'Codex',reason:product&&!coding?'تمرکز روی تحلیل UX و تصمیم محصول':'اجرای مستقیم کد و اعتبارسنجی در مخزن',
    ...recommendTiers(evidence,catalog,now)};
}
export function findTaskRecord(registry, taskId) {
  return registry.records.find(record=>isRecord(record)&&id(record)===taskId);
}
export function status(root) {
  const r=findRegistry(root);const bugs=findRegistry(root,'bug');const count={};
  for(const x of r.records){const s=metadata(x).status;count[s]=(count[s]||0)+1;}
  const b={};for(const x of bugs.records){const s=metadata(x).status;b[s]=(b[s]||0)+1;}
  const state=fileJSON(root,'.agent/state.json')||{};
  return {registry:r.path,registryShape:r.shape,features:r.records.length,byStatus:count,bugs:bugs.records.length,bugsByStatus:b,state:{phase:state.phase??state.current_phase??null,activeTask:state.active_task??state.activeTask??null,nextTask:state.next_task??state.nextTask??null},next:selectNext(root)};
}
const safeSlug = x => /^[\w .-]{1,120}$/.test(x);
export function milestonePlan(root,{milestone,evidence}={}) {
  if(!milestone||!safeSlug(milestone))throw new Error('Milestone must be 1–120 chars: letters/numbers/underscore/space/dot/hyphen');
  const r=findRegistry(root);
  if(!r.write)throw new Error(`Milestone apply unsupported for registry shape ${r.shape}; use native task allocator. No write performed.`);
  const records=r.records;
  const existing=records.filter(t=>String(t.milestone||'')===milestone && String(t.type||'').startsWith('MILESTONE_'));
  if(existing.length)return {status:'already-scheduled',tasks:[],path:r.path};
  if(records.some(x=>!/^F-\d+$/.test(id(x))))throw new Error('Nonstandard or missing IDs; refusing to guess task allocator');
  const biggest=Math.max(0,...records.map(x=>Number(id(x).slice(2))));
  if(biggest>1_000_000)throw new Error('Unexpected feature ID range');
  const tasks=[];
  if(evidence){tasks.push({id:`F-${String(biggest+1).padStart(3,'0')}`,title:`${milestone}: Targeted Refactoring`,type:'MILESTONE_REFACTOR',status:'NOT_STARTED',priority:'UNCLASSIFIED',mvp:'UNCLASSIFIED',milestone,description:'Fix only this evidenced technical debt: '+String(evidence).slice(0,500),dependencies:[],acceptance_criteria:['Reproduce/document issue','Make scoped fix','Run targeted regression check']});}
  const next=biggest+tasks.length+1;
  tasks.push({id:`F-${String(next).padStart(3,'0')}`,title:`${milestone}: Release Verification`,type:'MILESTONE_RELEASE_GATE',status:'NOT_STARTED',priority:'UNCLASSIFIED',mvp:'UNCLASSIFIED',milestone,dependencies:tasks.length?[tasks[0].id]:[],description:'Verify required build, integration/E2E, security/privacy, accessibility and performance gates as applicable; record PASS/FAIL/NOT_RUN with evidence.',acceptance_criteria:['Run applicable release gates','Record evidence and blockers','Never claim release-ready with unmet mandatory checks']});
  return {status:'ready',tasks,path:r.path,updated:r.write([...records,...tasks]),prior:r.raw};
}
export function milestoneApply(root,config,{dryRun=true}={}) {
  const p=milestonePlan(root,config);
  if(dryRun||p.status==='already-scheduled')return {status:p.status,tasks:p.tasks};
  const unlock=acquireOperationLock(path.resolve(root),'milestone');
  try {
  const file=ensureSafe(path.resolve(root),p.path), before=fs.readFileSync(file);
  if(JSON.stringify(JSON.parse(before))!==JSON.stringify(p.prior))throw new Error('Registry changed during planning');
  const tmp=file+`.milestone-${process.pid}.tmp`;
  try {fs.writeFileSync(tmp,JSON.stringify(p.updated,null,2)+'\n',{flag:'wx'});
    if(!fs.readFileSync(file).equals(before))throw new Error('Concurrent registry change');
    fs.renameSync(tmp,file);
  } finally {if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  return {status:'applied',tasks:p.tasks};
  } finally {unlock();}
}
