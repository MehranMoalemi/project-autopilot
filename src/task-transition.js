import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {registry,atomic,safeAbsolute} from './registry-add.js';
import {configValue} from './config.js';
import {metadata} from './registry.js';
import {ensureSafe,sha} from './project.js';
import {isGitCheckout} from './roots.js';
import {acquireOperationLock} from './operation-lock.js';
const journalRel='.autopilot/backups/task-transition.json';
const transitions={NOT_STARTED:['IN_PROGRESS','DONE'],READY:['IN_PROGRESS','DONE'],IN_PROGRESS:['BLOCKED','DONE'],BLOCKED:['IN_PROGRESS']};
function read(root,rel) {return fs.readFileSync(ensureSafe(root,rel));}
function journal(root) {
 const file=ensureSafe(root,journalRel);if(!fs.existsSync(file))return null;
 const j=JSON.parse(read(root,journalRel));
 if(j?.schema!==1||j.root!==root||!['pending','complete','undone'].includes(j.status)||!Array.isArray(j.files)||j.files.length<1||j.files.length>2)throw new Error('Invalid task recovery journal');
 const paths=new Set();
 for(const a of j.files){if(!['docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json','.agent/state.json'].includes(a.path)||paths.has(a.path)||typeof a.before!=='string'||typeof a.after!=='string'||sha(Buffer.from(a.before,'base64'))!==a.beforeHash||sha(Buffer.from(a.after,'base64'))!==a.afterHash)throw new Error('Invalid task recovery journal');paths.add(a.path);}
 if(![...paths].some(p=>p.endsWith('FEATURE_REGISTRY.json')))throw new Error('Invalid task recovery journal');return j;
}
function evidence(file,task,to,hash,current) {
 const raw=fs.readFileSync(safeAbsolute(file));if(raw.length>262144)throw new Error('Evidence exceeds size limit');
 const e=JSON.parse(raw);
 if(e?.schema!==1||e.taskId!==task.id||e.to!==to||e.from!==task.status||e.registryHash!==hash||typeof e.provenance!=='string'||!e.provenance.trim()||e.verification!=='human-reviewed'||e.approval?.approved!==true||typeof e.approval.by!=='string'||!e.approval.by.trim())throw new Error('Evidence identity, provenance or approval is insufficient');
 const date=Date.parse(e.verifiedOn);if(!Number.isFinite(date)||date>Date.now()||Date.now()-date>30*86400000)throw new Error('Stale or future evidence');
 if(to==='DONE') {
  if(!/^[a-f0-9]{40,64}$/.test(e.commit??'')||!/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(e.pr??'')||e.ci?.result!=='PASS'||typeof e.ci.source!=='string'||!e.ci.source.trim()||!Array.isArray(current.acceptance_criteria)||!current.acceptance_criteria.length||!Array.isArray(e.acceptance)||e.acceptance.length!==current.acceptance_criteria.length||e.acceptance.some((a,i)=>a.criterion!==current.acceptance_criteria[i]||a.result!=='PASS'||typeof a.source!=='string'||!a.source.trim()))throw new Error('DONE requires commit, PR, passing CI and every acceptance criterion');
 }
 return e;
}
// Replace only the selected object span; preserve unrelated records and wrapper bytes.
function replaceTask(before,records,index,replacement) {
 const text=before.toString('utf8'),stack=[],arrays=[];let quoted=false,escaped=false;
 for(let i=0;i<text.length;i++) {
  const c=text[i];if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
  if(c==='"'){quoted=true;continue;}if(c==='[')stack.push(i);
  if(c===']'){const start=stack.pop();if(JSON.stringify(JSON.parse(text.slice(start,i+1)))===JSON.stringify(records))arrays.push([start,i]);}
 }
 if(arrays.length!==1)throw new Error('Ambiguous Registry byte layout');
 const [start,end]=arrays[0];let depth=0,element=0,begin=null;quoted=false;escaped=false;
 for(let i=start+1;i<end;i++) {
  const c=text[i];if(begin===null&&!/\s/.test(c))begin=i;
  if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
  if(c==='"')quoted=true;else if(c==='{'||c==='[')depth++;else if(c==='}'||c===']')depth--;
  if(depth===0&&c==='}') {if(element===index)return Buffer.from(text.slice(0,begin)+JSON.stringify(replacement)+text.slice(i+1));element++;begin=null;}
  if(depth===0&&c===',')begin=null;
 }
 throw new Error('Unsupported Registry byte layout');
}
function transition(root,{id,to,evidenceFile,dryRun=false,undo=false}={}) {
 if(fs.realpathSync(root)!==path.resolve(root))throw new Error('Unsafe task root');
 root=fs.realpathSync(root);safeAbsolute(path.join(root,'docs',fs.existsSync(path.join(root,'docs/FEATURE_REGISTRY.json'))?'FEATURE_REGISTRY.json':'features/FEATURE_REGISTRY.json'));
 if(isGitCheckout(root))throw new Error('Task transitions require private state outside Git');
 if(configValue(root,'task_lifecycle')[1])throw new Error('Custom lifecycle policy requires project-specific validation');
 for(const rel of ['.autopilot/backups/registry-add.json','.autopilot/upgrade/current.json']) {const file=ensureSafe(root,rel);if(fs.existsSync(file)){const j=JSON.parse(read(root,rel));if(!j||!(rel.includes('registry-add')?['complete','undone'].includes(j.status):j.phase==='complete'))throw new Error('Other pending recovery requires review');}}
 const prior=journal(root),r=registry(root);
 let changes,record,checkpointGuard;
 if(undo) {
  if(!prior||prior.status==='undone')throw new Error('No task transition to undo');
  changes=prior.files.map(a=>{const before=read(root,a.path);if(![a.beforeHash,a.afterHash].includes(sha(before)))throw new Error('Task undo conflict; preserve user edits');return {path:a.path,before,after:Buffer.from(a.before,'base64')};});record=prior;
 } else {
  if(prior?.status==='pending')throw new Error('Pending task recovery; inspect task undo --dry-run');
  const records=r.r.records,ids=records.map(metadata).map(t=>t.id);
  if(records.some((r,i)=>!r||typeof r!=='object'||Array.isArray(r)||['id','feature_id','task_id'].filter(k=>Object.hasOwn(r,k)).some(k=>r[k]!==ids[i])))throw new Error('Conflicting Registry identity');
  if(new Set(ids).size!==ids.length||ids.some(x=>!x))throw new Error('Ambiguous task IDs');
  const index=ids.indexOf(id);if(index<0)throw new Error('Task not found');
  const original=records[index],task=metadata(original);
  const selection=configValue(root,'selection')[1];
  if(to==='IN_PROGRESS'&&selection?.mode&&selection.mode!=='legacy'&&(!['priority','mvp-first'].includes(selection.mode)||(selection.milestone&&task.milestone!==selection.milestone)||(selection.allowedIds&&(!Array.isArray(selection.allowedIds)||!selection.allowedIds.includes(id)))||(selection.mode==='mvp-first'&&task.mvp!=='REQUIRED')))throw new Error('Project selection scope requires explicit review');
  if(!transitions[task.status]?.includes(to))throw new Error('Unsupported or duplicate transition');
  if(Object.hasOwn(original,'state')||!Object.hasOwn(original,'status'))throw new Error('Ambiguous legacy status field');
  if(!evidenceFile)throw new Error('Private evidence file required');
  if(evidenceFile.split(/[\\/]/).includes('..'))throw new Error('Unsafe evidence path');
  if(['IN_PROGRESS','DONE'].includes(to)&&metadata(original).dependencies.some(d=>!['DONE','VERIFIED','COMPLETED','CLOSED','RESOLVED'].includes(metadata(records.find(r=>metadata(r).id===(typeof d==='string'?d:d?.id))??{}).status)))throw new Error('Unresolved task dependencies');
  const e=evidence(evidenceFile,task,to,sha(r.before),original);
  if(original.lifecycle_history!==undefined&&!Array.isArray(original.lifecycle_history))throw new Error('Unsupported lifecycle history');
  const checkpoint=read(root,'.agent/state.json'),state=JSON.parse(checkpoint);checkpointGuard=checkpoint;
  if(!state||typeof state!=='object'||Array.isArray(state))throw new Error('Invalid checkpoint');
  for(const key of ['active_task','activeTask','next_task','nextTask'])if(state[key]!==undefined&&state[key]!==null&&(typeof state[key]!=='string'||!state[key].trim()))throw new Error('Invalid checkpoint task reference');
  const active=state.active_task??state.activeTask;
  if(state.active_task&&state.activeTask&&state.active_task!==state.activeTask)throw new Error('Conflicting checkpoint');
  if(active&&(!ids.includes(active)||['DONE','COMPLETED','VERIFIED','CLOSED'].includes(metadata(records[ids.indexOf(active)]).status)))throw new Error('Stale active checkpoint; explicit reconciliation required');
  const next={...state};
  if(to==='IN_PROGRESS') {if(active&&active!==id)throw new Error('Another active task exists');if(!active)next[Object.hasOwn(state,'activeTask')?'activeTask':'active_task']=id;}
  if(to==='DONE')for(const key of ['active_task','activeTask','next_task','nextTask'])if(next[key]===id)next[key]=null;
  const updated=records.map((item,i)=>i===index?{...item,status:to,lifecycle_history:[...(item.lifecycle_history??[]),{from:task.status,to,evidence:e,remoteVerified:false}]}:item);
  changes=[{path:r.rel,before:r.before,after:replaceTask(r.before,records,index,updated[index])}];
  if(JSON.stringify(next)!==JSON.stringify(state))changes.push({path:'.agent/state.json',before:checkpoint,after:Buffer.from(JSON.stringify(next,null,2)+'\n')});
  record={schema:1,root,operationId:crypto.randomUUID(),status:'pending',files:changes.map(a=>({path:a.path,before:a.before.toString('base64'),after:a.after.toString('base64'),beforeHash:sha(a.before),afterHash:sha(a.after)}))};
 }
 if(dryRun)return {status:'PREVIEW',operation:undo?'undo':'transition',evidence:undo?'recorded':'human-reviewed assertions; not remotely verified',files:changes.map(a=>a.path),executed:false};
 const unlock=acquireOperationLock(root,undo?'task-recovery':'task-transition');
 try {
  if(JSON.stringify(journal(root))!==JSON.stringify(prior))throw new Error('Concurrent journal edit');
  if(checkpointGuard&&!read(root,'.agent/state.json').equals(checkpointGuard))throw new Error('Concurrent checkpoint edit');
  for(const a of changes)if(!read(root,a.path).equals(a.before))throw new Error('Concurrent task edit');
  fs.mkdirSync(ensureSafe(root,'.autopilot/backups'),{recursive:true,mode:0o700});
  if(!undo&&prior)atomic(ensureSafe(root,`.autopilot/backups/task-${crypto.randomUUID()}.json`),Buffer.from(JSON.stringify(prior)));
  atomic(ensureSafe(root,journalRel),Buffer.from(JSON.stringify({...record,status:'pending'})));
  for(const a of changes)atomic(ensureSafe(root,a.path),a.after,a.before);
  for(const a of changes)if(!read(root,a.path).equals(a.after))throw new Error('Concurrent modification after replacement; recovery required');
  if(checkpointGuard&&!changes.some(a=>a.path==='.agent/state.json')&&!read(root,'.agent/state.json').equals(checkpointGuard))throw new Error('Concurrent checkpoint edit; recovery required');
  atomic(ensureSafe(root,journalRel),Buffer.from(JSON.stringify({...record,status:undo?'undone':'complete'})));
  return {status:undo?'UNDONE':'TRANSITIONED',files:changes.map(a=>a.path)};
 } finally {unlock();}
}

export function taskTransition(root,options={}) {
 try {return transition(root,options);} catch(error) {
  const reason=error.code?'Private task files are inaccessible':error instanceof SyntaxError?'Invalid private JSON':error.message.includes(root)||error.message.includes('Unsafe path:')?'Unsafe private task path':error.message;
  if(options.dryRun)return {status:'BLOCKED',blockers:[reason],executed:false,files:[]};
  throw new Error('Task lifecycle: '+reason);
 }
}
