import fs from 'node:fs';
import path from 'node:path';
import {ensureSafe,sha} from './project.js';
import {readPrompt} from './intake.js';
import {metadata,selectNext} from './registry.js';
import {contextPlan,readContextState} from './context-plan.js';
import {inspectResumeRecovery} from './resume-recovery.js';
import {checkGitIndex,readOnlyGit} from './project-source-guard.js';

const terminal=['DONE','VERIFIED','COMPLETED','CLOSED','RESOLVED'];
// This read-only allowlist is independent of task-transition's write permissions.
const runnable=['NOT_STARTED','READY','IN_PROGRESS','PARTIALLY_IMPLEMENTED','TODO','OPEN'];
const checkpointPath='.agent/state.json';
const taskKeys=['active_task','activeTask','next_task','nextTask'];

function boundedSnapshot() {
  const files=new Map();
  let count=0,used=0;
  return {
    files,
    read(file) {
      if(files.has(file))return files.get(file);
      if(++count>512)throw new Error();
      const info=fs.lstatSync(file,{throwIfNoEntry:false});
      if(!info) {files.set(file,null);return null;}
      if(!info.isFile()||info.nlink!==1||info.size>1024*1024||used+info.size>8*1024*1024)throw new Error();
      const bytes=readPrompt(file,{singleLink:true,maxRead:info.size});
      used+=bytes.length;
      files.set(file,bytes);
      return bytes;
    },
  };
}

function inspectGit(root) {
  const git=readOnlyGit(root);
  const refs=git(['remote','-v']);
  const github=refs.split('\n').some(line=>{
    const url=line.trim().split(/\s+/)[1]??'';
    return /^(?:https?:\/\/(?:[^/\s]+@)?github\.com\/|ssh:\/\/(?:[^/\s]+@)?github\.com\/|git@github\.com:)/i.test(url);
  });
  const head=git(['rev-parse','--verify','HEAD']).trim();
  checkGitIndex(git);
  const dirty=Boolean(git(['status','--porcelain=v1','-z','--untracked-files=no','--ignore-submodules=all']));
  if(git(['rev-parse','--verify','HEAD']).trim()!==head)throw new Error();
  return {head,dirty,github};
}

// A resume snapshot is a read-only handoff, with no approval or lifecycle authority.
export function resumePlan(roots,{taskId,maxFiles,maxBytes,expectResumeSha256}={}) {
  const reasons=[],actions=[],evidence=[],review=[],recovery=[];
  const result={status:'INSUFFICIENT_EVIDENCE',task:null,git:'UNKNOWN',reasons,actions,evidence,context:null,canContinue:false};
  const add=(list,reason,action)=>{if(list.length<12&&!list.includes(reason))list.push(reason);if(actions.length<12&&!actions.includes(action))actions.push(action);};
  const {files,read}=boundedSnapshot();
  const stateRead=relative=>read(ensureSafe(roots.stateRoot,relative));
  let noEligible=false,snapshot,plan,head;
  try {
    const registries=['docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json'].filter(relative=>stateRead(relative));
    if(registries.length!==1)throw new Error();
    snapshot=readContextState(roots,file=>{
      const bytes=read(file);
      if(bytes===null)throw Object.assign(new Error(),{code:'ENOENT'});
      return bytes;
    });
    if(['missing','unrecognized'].includes(snapshot.registry.shape)||snapshot.registry.records.length>512) {
      snapshot=null;
      throw new Error();
    }
  } catch {add(evidence,'Authoritative state unavailable or unsafe','Inspect Registry and checkpoint locally');}
  if(snapshot) {
    const {registry,state,policy}=snapshot;
    const rawCheckpoint=stateRead(checkpointPath);
    let checkpoint;
    try {checkpoint=rawCheckpoint?JSON.parse(rawCheckpoint):null;} catch {checkpoint=null;}
    if(!checkpoint||typeof checkpoint!=='object'||Array.isArray(checkpoint)||
       taskKeys.some(key=>checkpoint[key]!=null&&(typeof checkpoint[key]!=='string'||!checkpoint[key].trim()))) {
      add(evidence,'Checkpoint is missing, malformed or unsafe','Review checkpoint without overwriting it');
    }
    const active=state?.active_task??state?.activeTask, next=state?.next_task??state?.nextTask;
    if((state?.active_task&&state?.activeTask&&state.active_task!==state.activeTask)||
       (state?.next_task&&state?.nextTask&&state.next_task!==state.nextTask)) {
      add(review,'Conflicting checkpoint task fields','Reconcile checkpoint explicitly with task evidence');
    }
    const tasks=registry.records.filter(r=>r&&typeof r==='object').map(record=>({
      ...metadata(record),
      hasBlockers:Object.hasOwn(record,'blockers')&&(!Array.isArray(record.blockers)||record.blockers.length>0),
    }));
    const byId=new Map(tasks.map(item=>[item.id,item]));
    const eligible=item=>item&&!item.hasBlockers&&runnable.includes(item.status)&&item.dependencies.every(dep=>terminal.includes(byId.get(typeof dep==='string'?dep:dep?.id)?.status));
    if(active&&!eligible(byId.get(active))) add(review,'Checkpoint active task is missing, closed or blocked','Review the checkpoint and task dependencies');
    if(next&&!eligible(byId.get(next))) add(review,'Checkpoint next task is missing, closed or blocked','Review the checkpoint and task dependencies');
    if(active&&taskId&&active!==taskId)add(review,'Explicit task differs from checkpoint active task','Confirm intended work before switching tasks');
    const selected=taskId||(typeof active==='string'?active:undefined);
    plan=contextPlan(roots,{taskId:selected,maxFiles,maxBytes},snapshot);
    result.context={ready:plan.ready,total:plan.total,limits:plan.limits,additionalCapacity:plan.additionalCapacity,
      blockers:plan.blockers.slice(0,8),warnings:plan.warnings.slice(0,4)};
    result.task=plan.task;
    noEligible=!selected&&plan.blockers.length===1&&plan.blockers[0]==='No eligible task; inspect project selection constraints';
    if(!plan.ready&&!noEligible)add(evidence,'Required context or selection evidence is incomplete','Resolve context-plan blockers before resuming');
    const selectedTask=byId.get(plan.task?.id);
    if(selectedTask?.hasBlockers) add(review,'Selected task has declared blockers or invalid blocker metadata','Review task blockers in the Registry');
    else if(plan.task&&!eligible(selectedTask)) add(review,'Selected task is closed, blocked, has an unsupported status or has unfinished dependencies','Review task status and prerequisites');
    if((selected||noEligible)&&policy?.mode&&policy.mode!=='legacy') {
      try {
        const selection=selectNext(roots.stateRoot,registry,{state,policy});
        if((selected&&selection.task?.id!==selected)||(noEligible&&selection.problem!=='No eligible work in the configured scope')) {
          add(review,'Task needs project selection policy review','Use next to inspect the configured selector');
        }
      } catch {add(evidence,'Invalid project task-selection metadata','Inspect the configured selector');}
    }
    if(plan.ready) {
      try {
        for(const entry of [...plan.required,...plan.optional]) {
          if(!entry.included)continue;
          const split=entry.resource.indexOf(':');
          const root=entry.resource.slice(0,split)==='state'?roots.stateRoot:roots.sourceRoot;
          const content=read(ensureSafe(root,entry.resource.slice(split+1)));
          if(!content||content.length!==entry.bytes)throw new Error();
        }
      } catch {add(evidence,'Planned context changed or exceeded snapshot limits','Regenerate and review the context plan');}
    }
  }
  try {
    inspectResumeRecovery(roots.stateRoot,stateRead,{
      block:(reason,action)=>add(recovery,reason,action),review:(reason,action)=>add(review,reason,action),
    });
  } catch {add(recovery,'Recovery metadata or backup is malformed, unsafe or unavailable','Inspect private recovery records manually');}
  result.closeout={status:'GITHUB_CI_EVIDENCE_REQUIRED',remote:'UNKNOWN'};
  try {
    const git=inspectGit(roots.sourceRoot);
    head=git.head;
    result.git=git.dirty?'DIRTY_TRACKED':'CLEAN_TRACKED';
    result.closeout.remote=git.github?'GITHUB_REMOTE_OBSERVED':'NO_GITHUB_REMOTE_OBSERVED';
    if(git.dirty)add(review,'Tracked source changes exist','Review uncommitted changes; preserve local files');
  } catch {add(evidence,'Git metadata unavailable or unsafe','Inspect source checkout manually');}
  if(snapshot&&head) {
    result.resumeSha256=sha(JSON.stringify([roots.sourceRoot,roots.stateRoot,head,result.git,result.task?.id??null,plan.limits,
      [...files].map(([file,bytes])=>[file,bytes===null?null:sha(bytes)]).sort(([a],[b])=>a<b?-1:a>b?1:0)]));
  }
  if(expectResumeSha256!==undefined&&(!/^[a-f0-9]{64}$/.test(expectResumeSha256)||expectResumeSha256!==result.resumeSha256)) {
    add(review,'Continuation snapshot is stale or unavailable','Regenerate resume-plan and review the changed evidence');
  }
  result.status=recovery.length?'BLOCKED_RECOVERY':evidence.length?'INSUFFICIENT_EVIDENCE':review.length?'NEEDS_REVIEW'
    :noEligible?'NO_ELIGIBLE_TASK':'SAFE_TO_RESUME';
  result.canContinue=result.status==='SAFE_TO_RESUME';
  reasons.push(...recovery,...evidence,...review);
  if(result.canContinue) {
    reasons.push('Task and inspected evidence are consistent');
    actions.push('Read mandatory instructions from both roots and review the verification preview');
  } else if(result.status==='NO_ELIGIBLE_TASK') reasons.push('No eligible task in the existing selector');
  result.warnings=['Tracked Git state only; untracked files, submodules and custom report destinations were not scanned.',
    'Continuation uses a bounded point-in-time snapshot. Current DONE closeout requires a GitHub PR, passing CI evidence and human approval; local previews cannot supply them.'];
  return result;
}
