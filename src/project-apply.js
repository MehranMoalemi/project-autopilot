import {projectPlan} from './project-plan.js';
import {registryAdd} from './registry-add.js';
import {resolveRoots} from './roots.js';

export function applyProjectPlan(project,stateDir,{expectPlanSha256,dryRun=false,...options}={}) {
  if(!stateDir)return {status:'blocked',code:'PRIVATE_STATE_REQUIRED'};
  if(typeof expectPlanSha256!=='string'||expectPlanSha256.length!==64||!/^[a-f0-9]+$/.test(expectPlanSha256)) {
    return {status:'blocked',code:'INVALID_EXPECTED_PLAN'};
  }
  let roots;
  try {
    if([project,stateDir].some(root=>/^[\\/]{2}/.test(root)||root.split(/[\\/]/).includes('..')))throw new Error();
    roots=resolveRoots(project,stateDir,{metadataOnly:true});
  } catch {return {status:'blocked',code:'INVALID_ROOTS'};}
  let failure='REGISTRY_OPERATION_BLOCKED';
  function prepare(underRegistryLock) {
    const result=projectPlan(project,stateDir,{...options,prepareApply:true,underRegistryLock,privatePreview:true});
    if(result.code!=='PROJECT_PLAN_PREVIEW')failure=result.code;
    else if(result.planSha256!==expectPlanSha256)failure='STALE_PLAN';
    else if(result.review.status!=='APPROVED'||!result.batch?.length)failure='PLAN_NOT_APPROVED';
    else return result;
    throw new Error(failure);
  }
  try {
    return {...registryAdd(roots.stateRoot,{dryRun,prepareApproved:prepare}),planSha256:expectPlanSha256};
  } catch {return {status:'blocked',code:failure};}
}
