import fs from 'node:fs';
import path from 'node:path';
import {analyzeGaps} from './gap-analysis.js';
import {readPrompt} from './intake.js';
import {mapRequirements,readInputs} from './requirement-map.js';
import {ensureSafe,sha} from './project.js';
import {metadata} from './registry.js';
import {previewRegistryAddition,registry} from './registry-add.js';
import {resolveRoots} from './roots.js';
import {projectSourceGuard} from './project-source-guard.js';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const priorities=['P0','P1','P2','P3'];
const classifications=['REQUIRED','OPTIONAL','POST_MVP'];
const taskId=/^[-\w]{1,120}$/;
const completeStatuses=['DONE','VERIFIED','COMPLETED','CLOSED','RESOLVED'];
const parse=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
const validText=(value,limit)=>typeof value==='string'&&value.length<=limit&&Boolean(value.trim())&&!/[\p{Cc}\p{Cf}]/u.test(value);
const hash=value=>sha(JSON.stringify(value));

function fail(code) { throw new Error(code); }

function privateInput(read,file,code) {
  try {
    if(typeof file!=='string'||!/\.json$/i.test(file)) fail(code);
    const artifact=read({root:'state',path:file});
    return {value:parse(artifact.bytes),sha256:artifact.sha256};
  } catch { fail(code); }
}

function ensureNoRecovery(root,underRegistryLock) {
  let registryJournalSha256=null;
  for (const lock of ['.autopilot/.update.lock','.autopilot/.update.lock.handoff']) {
    if(underRegistryLock&&lock==='.autopilot/.update.lock')continue;
    if (fs.lstatSync(ensureSafe(root,lock),{throwIfNoEntry:false})) fail('RECOVERY_REQUIRED');
  }
  for (const [relative,field,finished] of [
    ['.autopilot/backups/registry-add.json','status',['complete','undone']],
    ['.autopilot/backups/task-transition.json','status',['complete','undone']],
    ['.autopilot/upgrade/current.json','phase',['complete']],
  ]) {
    const file=ensureSafe(root,relative);
    if (!fs.lstatSync(file,{throwIfNoEntry:false})) continue;
    try {
      const bytes=readPrompt(file,{singleLink:true,maxRead:1024*1024});
      if(!finished.includes(parse(bytes)?.[field])) fail('RECOVERY_REQUIRED');
      if(relative.endsWith('/registry-add.json'))registryJournalSha256=sha(bytes);
    } catch { fail('RECOVERY_REQUIRED'); }
  }
  return registryJournalSha256;
}

function normalization(decisions,candidates) {
  const known=new Set(candidates.map(item=>item.requirement));
  const result=new Map();
  if(!object(decisions)||decisions.schema!==1||!Array.isArray(decisions.decisions)||decisions.decisions.length>128) fail('INVALID_DECISIONS');
  for(const entry of decisions.decisions) {
    if(!object(entry)||!known.has(entry.candidate)||result.has(entry.candidate)||
       !['ACCEPT','MODIFY','REJECT','DEFER'].includes(entry.action)) fail('INVALID_DECISIONS');
    const selected=['ACCEPT','MODIFY'].includes(entry.action);
    const allowed=selected?['candidate','action','title','priority','mvp','acceptanceCriteria',
      ...(entry.action==='MODIFY'?['id','dependencies']:[])]:['candidate','action'];
    if (Object.keys(entry).some(key=>!allowed.includes(key))) fail('INVALID_DECISIONS');
    if (selected && (!validText(entry.title,160)||!priorities.includes(entry.priority)||!classifications.includes(entry.mvp)||
        !Array.isArray(entry.acceptanceCriteria)||!entry.acceptanceCriteria.length||entry.acceptanceCriteria.length>8||
        !entry.acceptanceCriteria.every(value=>validText(value,500)))) fail('INVALID_DECISIONS');
    if(entry.action==='MODIFY' && (typeof entry.id!=='string'||!taskId.test(entry.id)||!Array.isArray(entry.dependencies)||
      entry.dependencies.length>32||entry.dependencies.some(id=>typeof id!=='string'||!taskId.test(id))||
      new Set(entry.dependencies).size!==entry.dependencies.length)) fail('INVALID_DECISIONS');
    result.set(entry.candidate,entry);
  }
  return result;
}

function orderBatch(tasks,existing,blockers) {
  const ids=new Set(existing.keys()),proposed=new Set();
  for (const task of tasks) {
    if (ids.has(task.id)) blockers.add('REGISTRY_ID_COLLISION');
    if (proposed.has(task.id)) blockers.add('DUPLICATE_PROPOSED_ID');
    proposed.add(task.id);
  }
  if (blockers.has('REGISTRY_ID_COLLISION')||blockers.has('DUPLICATE_PROPOSED_ID')) return [];
  const known=new Set([...ids,...proposed]);
  if (tasks.some(task=>task.dependencies.some(id=>!known.has(id)))) {blockers.add('MISSING_DEPENDENCY');return [];}
  const pending=tasks.slice().sort((a,b)=>priorities.indexOf(a.priority)-priorities.indexOf(b.priority)||(a.id<b.id?-1:a.id>b.id?1:0));
  const ordered=[];
  while(pending.length) {
    const index=pending.findIndex(task=>task.dependencies.every(id=>ids.has(id)));
    if(index<0) {blockers.add('DEPENDENCY_CYCLE');return [];}
    const [task]=pending.splice(index,1);
    ordered.push(task);
    ids.add(task.id);
  }
  return ordered;
}

function reviewApproval(read,file,planSha256,eligible,prepareApply) {
  if (file===undefined) return {status:'PENDING'};
  const {value,sha256}=privateInput(read,file,'INVALID_APPROVAL');
  if (!object(value)||value.schema!==1||!validText(value.by,120)||
      !['APPROVE','REJECT'].includes(value.decision)||typeof value.planSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.planSha256)) fail('INVALID_APPROVAL');
  if (prepareApply&&value.purpose!=='REGISTRY_BATCH') fail('INVALID_APPROVAL_PURPOSE');
  const status=value.planSha256!==planSha256?'STALE':value.decision==='REJECT'?'REJECTED':eligible?'APPROVED':'BLOCKED';
  return {status,sha256};
}

export function projectPlan(project,stateDir,{mode,from,includeIntake,subproject,evidence,decisions,approval,privatePreview=false,
  prepareApply=false,sourceManifest,underRegistryLock=false}={}) {
  try {
    if(!['new','adopt'].includes(mode)) fail('INVALID_PLAN_MODE');
    if(!stateDir) fail('PRIVATE_STATE_REQUIRED');
    if([project,stateDir].some(root=>/^[\\/]{2}/.test(root)||root.split(/[\\/]/).includes('..'))) fail('INVALID_ROOTS');
    if(mode==='new'&&(subproject||evidence)) fail('INVALID_PLAN_OPTIONS');
    if(sourceManifest&&(!prepareApply||mode!=='new')) fail('INVALID_PLAN_OPTIONS');
    let roots;
    try {roots=resolveRoots(project,stateDir,{metadataOnly:true});} catch {fail('INVALID_ROOTS');}
    const read=readInputs(roots);
    const registryJournalSha256=ensureNoRecovery(roots.stateRoot,underRegistryLock);
    const sourceGuard=prepareApply?projectSourceGuard(roots.sourceRoot,mode,
      sourceManifest?privateInput(read,sourceManifest,'INVALID_SOURCE_MANIFEST').value:undefined):null;
    const current=registry(roots.stateRoot,file=>read({
      root:'state',path:path.relative(roots.stateRoot,file).split(path.sep).join('/'),
    },{internal:true}).bytes);
    if(current.r.records.length>512) fail('REGISTRY_LIMIT');
    const checkpoint=read({root:'state',path:'.agent/state.json'},{internal:true});
    if(!object(parse(checkpoint.bytes))) fail('INVALID_CHECKPOINT');
    const existing=new Map(current.r.records.filter(object).map(record=>{
      const row=metadata(record);
      return [row.id,row.status];
    }));
    const input=mode==='new'?mapRequirements(project,stateDir,{from,includeIntake:true,intakeOnly:true,fingerprint:true})
      :analyzeGaps(project,stateDir,{from,includeIntake,subproject,evidence});
    if(!['MAPPING_PREVIEW','GAP_ANALYSIS_PREVIEW'].includes(input.code)) fail(input.code);
    const candidates=mode==='new'?input.requirements.map(item=>({
      requirement:item.id,featureId:item.featureId,source:item.source,origin:item.origin,
      status:'UNKNOWN',reason:'BROWNFIELD_NOT_APPLICABLE',evidence:[],flags:item.flags,dependencyCandidates:item.dependencyCandidates,
    })):input.findings;
    const decisionsData=decisions===undefined?null:privateInput(read,decisions,'INVALID_DECISIONS');
    const choices=decisionsData?normalization(decisionsData.value,candidates):new Map();
    const selected=new Map(candidates.filter(item=>['ACCEPT','MODIFY'].includes(choices.get(item.requirement)?.action))
      .map(item=>[item.requirement,choices.get(item.requirement).id??item.featureId]));
    const blockers=new Set(),tasks=[];
    if(mode==='new') {
      const intake=input.documents.at(-1);
      if(!intake||!['READ','INCOMPLETE','CONFLICTING'].includes(intake.status)) blockers.add('INTAKE_UNAVAILABLE');
    }
    if(input.gaps.length || input.discovery.gaps.length || !input.snapshot.complete) blockers.add('INCOMPLETE_EVIDENCE_SCOPE');
    if(input.reviewEvidence&&!['CURRENT','NOT_SUPPLIED'].includes(input.reviewEvidence.status)) blockers.add('REVIEW_EVIDENCE_UNAVAILABLE');
    if(prepareApply&&mode==='adopt'&&input.discovery.nestedCheckouts) blockers.add('MULTIPLE_CHECKOUTS');
    if(prepareApply&&(input.documents.some(doc=>!['READ','INCOMPLETE'].includes(doc.status)||
       doc.issues.some(issue=>['CLAUSE_LIMIT','UNSUPPORTED_LANGUAGE_SIGNAL'].includes(issue)))||
       input.rejectedLinks.length||input.rejectedResults?.length||input.rejectedDependencies?.length)) blockers.add('INVALID_APPLY_EVIDENCE');
    if(prepareApply&&candidates.some(item=>selected.has(item.requirement)&&item.status==='CONFLICT')) blockers.add('CONFLICTING_APPLY_EVIDENCE');
    const rows=candidates.map(item=>{
      const choice=choices.get(item.requirement);
      const id=selected.get(item.requirement);
      const dependencyCandidates=item.dependencyCandidates??[];
      let dependencies=[];
      if(id) {
        dependencies=choice.action==='MODIFY'?choice.dependencies:dependencyCandidates.map(candidate=>selected.get(candidate));
        if(dependencies.some(dep=>dep===undefined)) blockers.add('UNAPPROVED_DEPENDENCY');
        else {
          const sourceRefs=[item.source,...item.evidence].filter(Boolean).map(ref=>({root:ref.root,path:ref.path}));
          const unique=sourceRefs.filter((ref,index)=>sourceRefs.findIndex(previous=>previous.root===ref.root&&previous.path===ref.path)===index);
          tasks.push({id,title:choice.title,status:'NOT_STARTED',priority:choice.priority,mvp:choice.mvp,
            dependencies,acceptance_criteria:choice.acceptanceCriteria,source_refs:unique});
        }
      }
      return {candidate:item.requirement,suggestedId:item.featureId,action:choice?.action??'UNDECIDED',
        ...(id&&{id,priority:choice.priority,mvp:choice.mvp,dependencies:dependencies.filter(Boolean),
          implementationBlockers:dependencies.filter(dep=>existing.has(dep)&&!completeStatuses.includes(existing.get(dep)))}),
        dependencyCandidates,origin:item.origin,finding:{status:item.status,reason:item.reason},flags:item.flags,
        ...(item.source&&{source:item.source}),evidence:item.evidence,results:item.results??[],related:item.related??[]};
    });
    const ordered=orderBatch(tasks,existing,blockers);
    let after=null;
    if(ordered.length&&!blockers.size) {
      try {after=previewRegistryAddition(current,ordered,{preserveBytes:prepareApply});}
      catch {blockers.add('INVALID_REGISTRY_BATCH');}
    }
    if(prepareApply&&after?.length>256*1024) {
      after=null;
      blockers.add('REGISTRY_BYTE_LIMIT');
    }
    const binding={
      schema:1,mode,scope:input.discovery.scope,sourceSha256:input.snapshot.sha256,
      rootIdentitySha256:hash([roots.sourceRoot,roots.stateRoot]),
      evidenceSha256:hash({documents:input.documents,findings:candidates,reviewEvidence:input.reviewEvidence??null,
        rejected:input.rejectedResults??[],coverage:input.coverage}),
      registryBeforeSha256:sha(current.before),registryAfterSha256:after?sha(after):null,checkpointSha256:checkpoint.sha256,
      decisionsSha256:decisionsData?.sha256??null,
      ...(sourceGuard&&{sourceGuard,registryJournalSha256}),
    };
    const planSha256=hash({binding,rows,blockers:[...blockers]});
    const review=reviewApproval(read,approval,planSha256,Boolean(after),prepareApply);
    return {code:'PROJECT_PLAN_PREVIEW',binding,planSha256,review,coverage:input.coverage,rows,documents:input.documents,
      blockers:[...blockers],implementationOrder:ordered.map(task=>task.id),executed:false,
      registryPreview:{path:current.rel,additions:after?ordered.length:0,checkpointChanges:false,
        ...(after&&privatePreview&&{byteDiff:{encoding:'base64',before:current.before.toString('base64'),after:after.toString('base64')}})},
      ...(review.status==='APPROVED'&&privatePreview&&{batch:ordered})};
  } catch(error) {
    const known=['INVALID_PLAN_MODE','PRIVATE_STATE_REQUIRED','INVALID_PLAN_OPTIONS','INVALID_ROOTS','INVALID_SCOPE','RECOVERY_REQUIRED',
      'REGISTRY_LIMIT','INVALID_CHECKPOINT','INVALID_DECISIONS','INVALID_APPROVAL','INVALID_MAPPING_INPUT','UNSAFE_REFERENCE',
      'INVALID_APPROVAL_PURPOSE','INVALID_SOURCE_MANIFEST','NEW_SOURCE_HAS_GIT','SOURCE_MANIFEST_MISMATCH',
      'SOURCE_GIT_ROOT_REQUIRED','SOURCE_GIT_DIRTY','SOURCE_GIT_UNAVAILABLE','SOURCE_GIT_INDEX_UNSUPPORTED',
      'SOURCE_GIT_FILTERS_UNSUPPORTED','MULTIPLE_CHECKOUTS'];
    return {code:known.includes(error.message)?error.message:'PROJECT_PLAN_UNAVAILABLE'};
  }
}
