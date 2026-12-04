import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ensureSafe,sha} from './project.js';
import {metadata} from './registry.js';
import {contextPlan,readContextState} from './context-plan.js';

// Diagnostics never authenticate stale locks or infer completed work from Git.
export function resumePlan(roots,{taskId}={}) {
  const reasons=[],actions=[],evidence=[],review=[];
  const result={status:'INSUFFICIENT_EVIDENCE',task:null,git:'UNKNOWN',reasons,actions,evidence,context:null};
  const add=(list,reason,action)=>{if(list.length<12&&!list.includes(reason))list.push(reason);if(actions.length<12&&!actions.includes(action))actions.push(action);};
  let snapshot;
  try {snapshot=readContextState(roots);}catch{add(evidence,'Authoritative state unavailable or unsafe','Inspect Registry and checkpoint locally');return {...result,reasons:evidence};}
  const {registry,state,policy}=snapshot;
  if(!state||typeof state!=='object'||Array.isArray(state)){add(evidence,'Malformed checkpoint','Review checkpoint without overwriting it');}
  const active=state?.active_task??state?.activeTask;
  if(state?.active_task&&state?.activeTask&&state.active_task!==state.activeTask)add(review,'Conflicting active task fields','Reconcile checkpoint explicitly with task evidence');
  const selected=taskId||active||undefined;
  const plan=contextPlan(roots,{taskId:selected},snapshot);result.context={ready:plan.ready,total:plan.total,blockers:plan.blockers.slice(0,8),warnings:plan.warnings.slice(0,4)};result.task=plan.task;
  if(!plan.ready)add(evidence,'Required context or selection evidence is incomplete','Resolve context-plan blockers before resuming');
  const tasks=registry.records.filter(r=>r&&typeof r==='object').map(metadata),task=tasks.find(t=>t.id===plan.task?.id);
  const next=state?.next_task??state?.nextTask;
  if(state?.next_task&&state?.nextTask&&state.next_task!==state.nextTask)add(review,'Conflicting next task fields','Review checkpoint without rewriting it');
  if(next&&!tasks.some(t=>t.id===next&&!['DONE','VERIFIED','COMPLETED','CLOSED','RESOLVED'].includes(t.status)))add(review,'Checkpoint next task is missing or already closed','Reconcile checkpoint explicitly with task evidence');
  if(!plan.required.some(e=>e.classification==='checkpoint'))add(evidence,'No checkpoint evidence exists','Confirm continuation state before implementation');
  if(active&&!tasks.some(t=>t.id===active))add(review,'Checkpoint references a missing task','Review stale checkpoint; do not create an inferred task');
  if(active&&taskId&&active!==taskId)add(review,'Explicit task differs from checkpoint active task','Confirm intended work before switching tasks');
  if(task) {
    if(['DONE','VERIFIED','COMPLETED','CLOSED','RESOLVED','CANCELLED','DEFERRED','DUPLICATE','BLOCKED'].includes(task.status))add(review,'Selected task is closed or blocked','Review task status; do not infer completion or reopen automatically');
    if(!['NOT_STARTED','READY','IN_PROGRESS','TODO','OPEN'].includes(task.status))add(review,'Task status does not establish resumability','Confirm the project status contract');
    if(task.dependencies.some(d=>!['DONE','VERIFIED','COMPLETED','CLOSED','RESOLVED'].includes(tasks.find(t=>t.id===(typeof d==='string'?d:d?.id))?.status)))add(review,'Task prerequisites are not completed','Resolve dependency blockers before implementation');
    if(policy?.mode&&policy.mode!=='legacy'&&(!['priority','mvp-first'].includes(policy.mode)||(policy.milestone&&task.milestone!==policy.milestone)||(policy.allowedIds&&(!Array.isArray(policy.allowedIds)||!policy.allowedIds.includes(task.id)))||(policy.mode==='mvp-first'&&task.mvp==='POST_MVP')))add(review,'Task needs project selection policy review','Use the authoritative project selector before resuming');
  }
  function read(rel) {
    const file=ensureSafe(roots.stateRoot,rel);
    try {const stat=fs.lstatSync(file);if(!stat.isFile()||stat.size>1024*1024)throw new Error();}
    catch(e){if(e.code==='ENOENT')return null;throw e;}
    const record=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!record||typeof record!=='object'||Array.isArray(record))throw new Error();
    return record;
  }
  const recovery=[];
  try {
    for(const rel of ['.autopilot/.update.lock','.autopilot/.update.lock.handoff']) {
      const file=ensureSafe(roots.stateRoot,rel);try{fs.lstatSync(file);add(recovery,'An operation lock or handoff receipt exists','Inspect lock ownership and recovery evidence; never remove a stale lock automatically');}catch(e){if(e.code!=='ENOENT')throw e;}
    }
    const taskOperation=read('.autopilot/backups/task-transition.json');
    if(taskOperation&&(!['complete','undone'].includes(taskOperation.status)||taskOperation.schema!==1||taskOperation.root!==roots.stateRoot))add(recovery,'Pending or invalid task transition','Inspect task undo --dry-run; preserve Registry and checkpoint');
    const registration=read('.autopilot/backups/registry-add.json');
    if(registration) {
      if(registration.schema!==1||!/^docs\/(?:features\/)?FEATURE_REGISTRY\.json$/.test(registration.path??'')||!/^([a-f0-9]{64})$/.test(registration.afterHash??'')||registration.root!==roots.stateRoot||!['pending','complete','undone'].includes(registration.status)||typeof registration.before!=='string'||sha(Buffer.from(registration.before,'base64'))!==registration.beforeHash)throw new Error();
      if(registration.status==='pending')add(recovery,'Pending Registry addition','Inspect registry undo --dry-run before any approved recovery');
    }
    const upgrade=read('.autopilot/upgrade/current.json');
    if(upgrade&&(upgrade.schemaVersion!==1||!['prepared','installing','previewing-migration','migrating','checking-doctor','complete','failed'].includes(upgrade.phase)||sha(Buffer.from(upgrade.manifestBefore??'','base64'))!==upgrade.manifestBeforeHash||sha(Buffer.from(upgrade.lockBefore??'','base64'))!==upgrade.lockBeforeHash))throw new Error();
    if(upgrade&&upgrade.phase!=='complete')add(recovery,'Incomplete or failed npm upgrade','Inspect upgrade recovery; npm dependency rollback is separate from managed-file rollback');
    const install=read('.autopilot/install.json');
    if(install&&install.schemaVersion!==1)throw new Error();
    if(install?.lastOperation) {
      if(typeof install.lastOperation!=='string'||!/^\.autopilot\/backups\/[^/]+\/operation\.json$/.test(install.lastOperation))throw new Error();
      const operation=read(install.lastOperation);
      if(!operation||!Array.isArray(operation.changed)||operation.changed.length>128)throw new Error();
      for(const entry of operation.changed) {
        if(typeof entry.path!=='string'||entry.path.split(/[\\/]/).includes('..')||path.isAbsolute(entry.path)||entry.path.includes(':'))throw new Error();
        const file=ensureSafe(roots.stateRoot,entry.path);
        if(fs.existsSync(file)&&(!fs.statSync(file).isFile()||fs.statSync(file).size>1024*1024))throw new Error();
        if(!operation.rolledBackAt&&entry.path!=='AGENTS.md'&&(!fs.existsSync(file)||sha(fs.readFileSync(file))!==entry.afterHash))add(review,'Managed files differ from recorded update','Run doctor and inspect rollback --dry-run; preserve user changes');
      }
    }
    for(const rel of ['docs/visual-report.stage','docs/visual-report.backup']) {
      try{fs.lstatSync(ensureSafe(roots.stateRoot,rel));add(recovery,'Interrupted default report replacement','Validate report ownership and backups before manual recovery');}catch(e){if(e.code!=='ENOENT')throw e;}
    }
  }catch{add(recovery,'Recovery metadata is malformed, unsafe or unavailable','Inspect private recovery records manually; do not repair automatically');}
  const git=spawnSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',roots.sourceRoot,'status','--porcelain','--untracked-files=no','--ignore-submodules=all'],{encoding:'utf8',timeout:3000,maxBuffer:65536,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}});
  if(git.error||git.status!==0)add(evidence,'Git metadata unavailable','Inspect source checkout manually');
  else {result.git=git.stdout.trim()?'DIRTY_TRACKED':'CLEAN_TRACKED';if(git.stdout.trim())add(review,'Tracked source changes exist','Review uncommitted changes; never reset or clean automatically');}
  result.status=recovery.length?'BLOCKED_RECOVERY':evidence.length?'INSUFFICIENT_EVIDENCE':review.length?'NEEDS_REVIEW':'SAFE_TO_RESUME';
  reasons.push(...recovery,...evidence,...review);
  if(!reasons.length){reasons.push('Task and inspected evidence are consistent');actions.push('Read planned policies and context, then resume the selected task');}
  result.warnings=['Tracked Git state only; untracked files, arbitrary historical journals and custom report destinations were not scanned.','No proof of task completion is inferred; evidence is a point-in-time diagnostic.'];
  return result;
}
