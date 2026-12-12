#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import {apply,rollback,inspect,PACKAGE} from '../src/project.js';
import {selectNext,recommend,status,milestoneApply,findRegistry,findTaskRecord,metadata} from '../src/registry.js';
import {report} from '../src/report.js';
import {openReport} from '../src/report-open.js';
import {resolveRoots} from '../src/roots.js';
import {verificationPlan} from '../src/verification.js';
import {verificationRun} from '../src/verification-run.js';
import {documentationPlan} from '../src/documentation.js';
import {upgrade} from '../src/upgrade.js';
import {configValue} from '../src/config.js';
import {config} from '../src/config.js';
import {registryAdd} from '../src/registry-add.js';
import {contextPlan} from '../src/context-plan.js';
import {resumePlan} from '../src/resume-plan.js';
import {taskTransition} from '../src/task-transition.js';
import {agentProfile} from '../src/agent-profile.js';
import {policyAudit} from '../src/policy-audit.js';
import {contextAnalytics} from '../src/analytics.js';
import {formatOnboarding,onboard} from '../src/onboard.js';
import {intake} from '../src/intake.js';
import {discover,discoveryLimits} from '../src/discovery.js';
import {mapRequirements} from '../src/requirement-map.js';
import {analyzeGaps} from '../src/gap-analysis.js';
import {projectPlan} from '../src/project-plan.js';
import {applyProjectPlan} from '../src/project-apply.js';

const HELP=`Project Autopilot CLI v${PACKAGE.version}

Usage: autopilot <command> [options]

  analytics        Measure one read-only context preview (verification-run supports --measure)
  onboard          Recommended first-run preview [--mode new|adopt|inspect] [--master-prompt FILE]
  intake --from FILE --state-dir DIR [--bootstrap]  Preview a Master Prompt or explicitly archive it privately
  discover         Read-only project inventory [--subproject REL] [--max-paths N] [--max-files N] [--max-bytes N] [--max-ms N]
  map-requirements Read-only requirements mapping [--from [state:]FILE.json] [--use-intake] [--subproject REL]
  gap-analysis     Read-only evidence classification [--from [state:]FILE.json] [--use-intake] [--subproject REL] [--evidence PRIVATE_JSON]
  project-plan     Read-only private registration planning --mode new|adopt [--prepare-apply] [--source-manifest FILE]

  init             Initialize a fresh project (refuse overwrite of legacy docs)
  update --migrate-priorities [--dry-run]  Fill missing registry classifications
  update           Adopt existing v2–v2.4 or synchronize v3 managed bridge/policy
  adopt            Alias of update for an older project
  doctor           Check installation health, registries and managed template freshness
  policy-audit     Read-only advisory for known legacy routine instruction conflicts
  verification-plan  Preview checks for --risk TYPE [--minimum-risk TYPE] [--boundary incremental|pr|release|publication]
  verification-run  Preview project checks [--execute --trust-checkout] [--task-id ID] [--risk TYPE] [--boundary TYPE]
  documentation-plan Preview records for --event no-change|task-completed|specification-changed|milestone
  status           Read-only project summary
  task transition --id ID --to STATUS --evidence PRIVATE_JSON [--dry-run]
  task undo [--dry-run]  Conflict-aware task recovery
  resume-plan      Read-only recovery diagnosis [--task-id ID] [--max-files N] [--max-bytes N] [--expect-resume-sha256 HEX]
  context-plan     Read-only task context preview [--task-id ID] [--max-files N] [--max-bytes N]
  registry add --from <private-json-file> [--dry-run]  Add tasks privately
  registry add --approved-plan --expect-plan-sha256 HEX [--dry-run]  Apply a reviewed project plan
               [--expect-registry-sha256 HEX] [--expect-checkpoint-sha256 HEX]
  registry undo [--dry-run]  Restore last addition if unchanged
  next             Read-only next eligible task and recommendation
  recommend        Recommend Codex or Claude for ONE already-selected --task-id
  milestone        Plan 1–2 release-quality tasks; --apply required to write
  report [--output <directory>] [--open]  Build/refresh and optionally open a private HTML report
  rollback         Revert last managed update, guarded against user edits
  upgrade          Resolve and install an exact npm version, then migrate safely
  config show|get|set|unset  Read or edit private project configuration
  prompt           Print first-project prompt, or use --agent codex|claude for read-only session guidance
  version          Show package version

Options: --project <path> (default cwd), --state-dir <external-private-path>, --json, --dry-run,
         --version <exact-version> or --channel stable|beta (upgrade),
         --task-id <ID>, --milestone <slug>, --refactor-evidence <text>, --output <private-directory>,
         --config-value <key=value> (config show/get override),
         --apply (milestone), --open (launch report), --gsap-cdn (opt-in network dependency in generated HTML)

Upgrade: autopilot upgrade --dry-run, then autopilot upgrade.
See docs/UPGRADE.md for recovery and supported npm layouts.
`;
const registryBaselineOptions=['expect-registry-sha256','expect-checkpoint-sha256'];
const onboardingOptions=['mode','master-prompt'];
const discoveryOptions=['subproject','max-paths','max-ms'];
function parse(argv,positional) {
  const options={};const valueOpts=new Set(['project','state-dir','task-id','milestone','refactor-evidence','version','channel','event','risk','boundary','minimum-risk','config-value','output','from','max-files','max-bytes','id','to','evidence','agent',...registryBaselineOptions,...onboardingOptions]);
  for(const key of [...discoveryOptions,'decisions','approval','source-manifest','expect-plan-sha256','expect-resume-sha256'])valueOpts.add(key);
  const flagOpts=new Set(['json','dry-run','migrate-priorities','apply','gsap-cdn','open','help','execute','trust-checkout','measure','bootstrap','use-intake','private-preview','prepare-apply','approved-plan']);
  for(let i=0;i<argv.length;i++) {
    const arg=argv[i];
    if(!arg.startsWith('--')){positional.push(arg);continue;}
    const key=arg.slice(2);
    if(onboardingOptions.includes(key)&&Object.hasOwn(options,key))throw new Error('Duplicate onboarding option');
    if(registryBaselineOptions.includes(key)&&Object.hasOwn(options,key))throw new Error('Duplicate Registry baseline option');
    if(key==='agent'&&Object.hasOwn(options,key))throw new Error('Agent profile requires exactly one --agent');
    if(Object.hasOwn(options,key)&&argv.includes('verification-run'))throw new Error('Duplicate verification option');
    if(Object.hasOwn(options,key)&&argv.includes('intake'))throw new Error('Duplicate intake option');
    if(Object.hasOwn(options,key)&&argv.includes('discover'))throw new Error('Duplicate discovery option');
    if(Object.hasOwn(options,key)&&argv.includes('map-requirements'))throw new Error('Duplicate mapping option');
    if(Object.hasOwn(options,key)&&argv.includes('gap-analysis'))throw new Error('Duplicate gap analysis option');
    if(Object.hasOwn(options,key)&&argv.includes('project-plan'))throw new Error('Duplicate project plan option');
    if(Object.hasOwn(options,key)&&argv.includes('--approved-plan'))throw new Error('Duplicate approved plan option');
    if(valueOpts.has(key)){if(!argv[i+1]||argv[i+1].startsWith('--'))throw new Error(`Missing value for --${key}`);options[key]=argv[++i];}
    else if(flagOpts.has(key))options[key]=true;
    else throw new Error(`Unknown option ${arg}`);
  }
  if(positional.length>1 && !['config','registry','task'].includes(positional[0]))throw new Error('Expected exactly one command');
  return {command:positional[0]||'help',args:positional.slice(1),options};
}
function print(v,json) { console.log(json?JSON.stringify(v,null,2):typeof v==='string'?v:JSON.stringify(v,null,2)); }
function recommendationText(task, reason, advice) {
  const lines=[`NEXT TASK: ${task.id} — ${task.title}`, `Reason: ${reason}`];
  for(const [tier, providers] of Object.entries(advice.tiers)) {
    lines.push(tier);
    for(const [provider, choice] of Object.entries(providers))
      lines.push(`${provider}: ${choice.id ? `${choice.id} / ${choice.effort} / ${choice.status}` : `${choice.status} (${choice.evidence})`}`);
  }
  if(Object.values(advice.tiers).some(providers=>Object.values(providers).some(choice=>['NO_CATALOG','NO_TARGET_ENVIRONMENT'].includes(choice.evidence))))
    lines.push('Setup: ask your agent to verify available models and configure the private model_catalog; see docs/COMPATIBILITY.md.');
  lines.push(`Why: ${advice.assessment.reason}`);
  return lines.join('\n');
}
function invalidOnboardingOption(json) {
  const result={code:'INVALID_OPTION',selectedMode:null,canApply:false,next:'Run autopilot help for supported onboarding options.'};
  print(json?result:formatOnboarding(result),json);
  process.exitCode=2;
}
function printIntake(result,json) {
  print(result,json);
  if(result.status==='BLOCKED')process.exitCode=2;
}
function printDiscovery(result,json) {
  const lines=[result.code];
  if(result.code==='DISCOVERED') {
    lines.push(`Coverage: ${result.coverage}; files: ${result.usage.files}; content bytes: ${result.usage.bytesRead}`,
      `Autopilot: ${result.management.state}; structure: ${result.structure.status}`,
      ...result.gaps.map(gap=>`Gap: ${gap}`),
      ...Object.entries(result.excluded).map(([reason,count])=>`Excluded: ${reason} (${count})`),
      ...result.frameworks.map(item=>`${item.status}: ${item.framework??item.evidence}${item.path?' — '+item.path:''}`),
      ...result.inventory.map(item=>`${item.kind}: ${item.path}`));
  } else process.exitCode=2;
  print(json?result:lines.join('\n'),json);
}
function printMapping(result,json) {
  if(result.code!=='MAPPING_PREVIEW')process.exitCode=2;
  print(json?result:[result.code,
    result.coverage&&`Coverage: ${result.coverage}; candidates: ${result.requirements.length}`,
    ...((result.documents??[]).map(doc=>`${doc.status}: ${doc.root}/${doc.path}`)),
    ...((result.requirements??[]).map(item=>`${item.id} ${item.origin} ${item.coverage} (${item.ownerReview})`)),
  ].filter(Boolean).join('\n'),json);
}
function printGaps(result,json) {
  if(result.code!=='GAP_ANALYSIS_PREVIEW')process.exitCode=2;
  print(json?result:[result.code,
    result.coverage&&`Coverage: ${result.coverage}; scope: ${result.scope}`,
    result.snapshot&&`Snapshot SHA-256: ${result.snapshot.sha256}`,
    result.reviewEvidence&&`Recorded evidence: ${result.reviewEvidence.status}`,
    ...((result.findings??[]).map(item=>`${item.requirement} ${item.status}: ${item.reason}`)),
  ].filter(Boolean).join('\n'),json);
}
function printPlan(result) {
  if(result.code!=='PROJECT_PLAN_PREVIEW')process.exitCode=2;
  print(result,true);
}
export async function run(argv=process.argv.slice(2), cwd=process.cwd()) {
  const positional=[];
  let parsed;
  try {parsed=parse(argv,positional);}
  catch(error) {
    if(positional[0]==='onboard')return invalidOnboardingOption(argv.includes('--json'));
    if(positional[0]==='intake')return printIntake({status:'BLOCKED',code:'INVALID_OPTION',wrote:false},argv.includes('--json'));
    if(positional[0]==='discover')return printDiscovery({code:'INVALID_OPTION'},argv.includes('--json'));
    if(positional[0]==='map-requirements')return printMapping({code:'INVALID_OPTION'},argv.includes('--json'));
    if(positional[0]==='gap-analysis')return printGaps({code:'INVALID_OPTION'},argv.includes('--json'));
    if(positional[0]==='project-plan')return printPlan({code:'INVALID_OPTION'});
    throw error;
  }
  const {command,args,options:o}=parsed;
  if(o['expect-resume-sha256']&&command!=='resume-plan')throw new Error('Expected resume digest requires resume-plan');
  const planOptions=['mode','from','use-intake','subproject','evidence','decisions','approval','source-manifest'];
  const planInput={mode:o.mode,from:o.from,includeIntake:!!o['use-intake'],subproject:o.subproject,evidence:o.evidence,
    decisions:o.decisions,approval:o.approval,sourceManifest:o['source-manifest']};
  if(command==='registry'&&args.length===1&&args[0]==='add'&&o['approved-plan']) {
    const allowed=['project','state-dir','json','dry-run','approved-plan','expect-plan-sha256',...planOptions];
    const result=Object.keys(o).some(key=>!allowed.includes(key))||o.project?.split(/[\\/]/).includes('..')
      ?{status:'blocked',code:'INVALID_OPTION'}
      :applyProjectPlan(path.resolve(cwd,o.project||'.'),o['state-dir'],{...planInput,dryRun:!!o['dry-run'],expectPlanSha256:o['expect-plan-sha256']});
    if(result.status==='blocked')process.exitCode=2;
    return print(result,true);
  }
  if(command==='project-plan') {
    const allowed=['project','state-dir','json','private-preview','prepare-apply',...planOptions];
    if(Object.keys(o).some(key=>!allowed.includes(key)))return printPlan({code:'INVALID_OPTION'});
    if(o.project?.split(/[\\/]/).includes('..'))return printPlan({code:'INVALID_ROOTS'});
    return printPlan(projectPlan(path.resolve(cwd,o.project||'.'),o['state-dir'],{...planInput,
      prepareApply:!!o['prepare-apply'],privatePreview:!!o['private-preview']}));
  }
  if(['decisions','approval','private-preview','prepare-apply','approved-plan','source-manifest','expect-plan-sha256'].some(key=>Object.hasOwn(o,key)))throw new Error('Plan options require project-plan or registry add --approved-plan');
  if(command==='map-requirements'||command==='gap-analysis') {
    const gap=command==='gap-analysis';
    const output=gap?printGaps:printMapping;
    const allowed=['project','state-dir','json','from','use-intake','subproject'];
    if(gap)allowed.push('evidence');
    if(Object.keys(o).some(key=>!allowed.includes(key)))return output({code:'INVALID_OPTION'},!!o.json);
    if(o.project?.split(/[\\/]/).includes('..'))return output({code:'INVALID_ROOTS'},!!o.json);
    const analyze=gap?analyzeGaps:mapRequirements;
    return output(analyze(path.resolve(cwd,o.project||'.'),o['state-dir'],
      {from:o.from,includeIntake:!!o['use-intake'],subproject:o.subproject,evidence:o.evidence}),!!o.json);
  }
  if(o['use-intake'])throw new Error('--use-intake requires map-requirements');
  if(command==='discover') {
    const allowed=['project','state-dir','json',...discoveryOptions,'max-files','max-bytes'];
    if(Object.keys(o).some(key=>!allowed.includes(key)))return printDiscovery({code:'INVALID_OPTION'},!!o.json);
    const limits={...discoveryLimits};
    for(const [option,key] of Object.entries({'max-paths':'maxPaths','max-files':'maxFiles','max-bytes':'maxBytes','max-ms':'maxMs'})) {
      if(o[option]===undefined)continue;
      const value=Number(o[option]);
      if(!/^\d+$/.test(o[option])||value<1||value>limits[key])return printDiscovery({code:'INVALID_BUDGET'},!!o.json);
      limits[key]=value;
    }
    if(o.project?.split(/[\\/]/).includes('..'))return printDiscovery({code:'INVALID_ROOTS'},!!o.json);
    return printDiscovery(discover(path.resolve(cwd,o.project||'.'),o['state-dir'],{subproject:o.subproject,limits}),!!o.json);
  }
  if(discoveryOptions.some(key=>Object.hasOwn(o,key)))throw new Error('Discovery options require discover');
  if(command==='intake') {
    const allowed=['project','state-dir','from','json','dry-run','bootstrap'];
    if(!o.from || (o.bootstrap && o['dry-run']) || Object.keys(o).some(key=>!allowed.includes(key))) {
      return printIntake({status:'BLOCKED',code:'INVALID_OPTION',wrote:false},!!o.json);
    }
    return printIntake(intake(path.resolve(cwd,o.project||'.'),o['state-dir'],{from:o.from,bootstrap:!!o.bootstrap}),!!o.json);
  }
  if(command==='onboard') {
    const allowed=['project','state-dir','json',...onboardingOptions];
    if(Object.keys(o).some(key=>!allowed.includes(key)))return invalidOnboardingOption(!!o.json);
    const result=await onboard(path.resolve(cwd,o.project||'.'),o['state-dir'],{mode:o.mode,masterPrompt:o['master-prompt'],json:!!o.json});
    print(o.json?result:formatOnboarding(result),!!o.json);
    if(!['INSPECTED','MODE_SELECTED','CANCELLED'].includes(result.code))process.exitCode=2;
    return;
  }
  if(onboardingOptions.some(key=>Object.hasOwn(o,key)))throw new Error('Use onboarding options with autopilot onboard');
  if(o.bootstrap)throw new Error('--bootstrap requires intake');
  if(registryBaselineOptions.some(key=>Object.hasOwn(o,key))&&(command!=='registry'||args[0]!=='add'))throw new Error('Registry baseline options are only for registry add');
  if(o.measure && command!=='verification-run')throw new Error('--measure requires verification-run');
  if(o.agent && command!=='prompt')throw new Error('Agent profile selection requires autopilot prompt');
  if(command==='help'||command==='--help') {console.log(HELP);return;}
  if(command==='version') {console.log(PACKAGE.version);return;}
  let roots;
  try {
    roots=resolveRoots(path.resolve(cwd,o.project||'.'),o['state-dir']);
  } catch(error) {
    if(command==='analytics' || o.measure) throw new Error('Analytics requires valid project and state roots');
    throw error;
  }
  const root=roots.stateRoot;
  const stringify=!!o.json;
  const migratePriorities=!!o['migrate-priorities'];
  if (migratePriorities && command!=='update') throw new Error('Registry migration requires update');
  if((o.execute || o['trust-checkout']) && command!=='verification-run')throw new Error('--execute requires verification-run');
  switch(command){
    case 'task':
      if(args.length!==1||!['transition','undo'].includes(args[0]))throw new Error('Use task transition or task undo');
      print(taskTransition(root,{id:o.id,to:o.to,evidenceFile:o.evidence,dryRun:!!o['dry-run'],undo:args[0]==='undo'}),stringify);return;
    case 'resume-plan':{
      const plan=resumePlan(roots,{taskId:o['task-id'],maxFiles:o['max-files'],maxBytes:o['max-bytes'],expectResumeSha256:o['expect-resume-sha256']});
      print(stringify?plan:[`Resume: ${plan.status} | Task: ${plan.task?.id??'none'} | Git: ${plan.git}`,
        ...(plan.resumeSha256?[`Resume SHA-256: ${plan.resumeSha256}`]:[]),
        `Closeout: ${plan.closeout.status} | ${plan.closeout.remote}`,
        ...plan.reasons.map(r=>`Reason: ${r}`),...plan.actions.map(a=>`Next: ${a}`),...(plan.warnings??[]).map(w=>`Warning: ${w}`)].join('\n'),stringify);return;
    }
    case 'context-plan':{
      const plan=contextPlan(roots,{taskId:o['task-id'],maxFiles:o['max-files'],maxBytes:o['max-bytes']});
      print(stringify?plan:[`Context: ${plan.task?.id??'none'} — ${plan.ready?'READY FOR AGENT REVIEW':'BLOCKED'}`,
        `Planned: ${plan.total?.files??0} files / ${plan.total?.bytes??0} bytes; limits ${plan.limits.files} / ${plan.limits.bytes}`,
        ...[...plan.required,...plan.optional].map(e=>`${e.included?'INCLUDED':'NOT_INCLUDED'} ${e.resource} (${e.bytes} bytes; ${e.contentRead?'content read':'metadata only'})`),
        ...plan.blockers.map(b=>`BLOCKER: ${b}`),...plan.warnings.map(w=>`WARNING: ${w}`)].join('\n'),stringify);return;
    }
    case 'registry':
      if(args.length!==1||!['add','undo'].includes(args[0]))throw new Error('Use registry add --from FILE or registry undo');
      print(registryAdd(root,{from:o.from,dryRun:!!o['dry-run'],undo:args[0]==='undo',
        expectRegistrySha256:o['expect-registry-sha256'],expectCheckpointSha256:o['expect-checkpoint-sha256']}),stringify);return;
    case 'config':{
      const [action,key,raw]=args;
      if(!['show','get','set','unset'].includes(action)||
         (action==='show'&&args.length!==1)||(action==='get'&&args.length!==2)||
         (action==='unset'&&args.length!==2)||(action==='set'&&args.length!==3))throw new Error('Use config show|get <key>|set <key> <value>|unset <key>');
      let value=raw;
      if(action==='set'){try{value=JSON.parse(raw);}catch{/* treat as a string */}}
      const overrides={};
      if(o['config-value']){
        if(!['show','get'].includes(action))throw new Error('--config-value requires config show or get');
        const index=o['config-value'].indexOf('=');
        if(index<1)throw new Error('Use --config-value key=value');
        const name=o['config-value'].slice(0,index),rawValue=o['config-value'].slice(index+1);
        let parsed=rawValue;try{parsed=JSON.parse(rawValue);}catch{/* string */}
        const names=name.split('.');let target=overrides;
        for(const part of names.slice(0,-1)){if(!/^[a-zA-Z][\w-]*$/.test(part))throw new Error('Invalid configuration key');target=target[part]??={};}
        target[names.at(-1)]=parsed;
      }
      print(config(roots,action,key,value,overrides),stringify);return;
    }
    case 'prompt':
      console.log(o.agent ? agentProfile(o.agent, roots) :
        fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../templates/START_PROMPT_FA.md'),'utf8'));
      return;
    case 'init':case 'update':case 'adopt':{
      let grant;
      if (process.env.AUTOPILOT_UPDATE_IPC==='1') {
        if (!process.connected || command!=='update' || o['dry-run']) throw new Error('Invalid upgrade handoff');
        grant=await new Promise((resolve,reject)=>{
          const disconnected=()=>reject(new Error('Upgrade parent disconnected'));
          process.once('disconnect',disconnected);
          process.once('message',message=>{process.off('disconnect',disconnected);resolve(message);});
        });
        if (!grant?.payload || !grant.signature) throw new Error('Invalid upgrade handoff');
      }
      const r=apply(root,{grant,migratePriorities,sourceRoot:roots.sourceRoot,init:command==='init',dryRun:!!o['dry-run']});print(r,stringify);
      if(!o['dry-run']&&r.changed&&!stringify) console.log(`Managed policy installed. Canonical project documents and history preserved. Next: ${command==='init'?'Open docs and send START_PROMPT_FA.md':'Continue in Codex/Claude or run autopilot doctor'}`);
      return;
    }
    case 'rollback':print(rollback(root,{dryRun:!!o['dry-run']}),stringify);return;
    case 'upgrade':{
      const localPackage=path.join(roots.sourceRoot,'node_modules',PACKAGE.name);
      const runningPackage=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
      if (!fs.existsSync(localPackage) || fs.realpathSync(localPackage)!==fs.realpathSync(runningPackage)) throw new Error('Upgrade must run from the project-local installed CLI');
      print(await upgrade(roots,{dryRun:!!o['dry-run'],version:o.version,channel:o.channel}),stringify);return;
    }
    case 'policy-audit':{
      if(Object.keys(o).some(key=>!['project','state-dir','json'].includes(key)))throw new Error('Invalid policy-audit option');
      print(policyAudit(roots),stringify);return;
    }
    case 'doctor':{
      const health=inspect(root),r=findRegistry(root),bugs=findRegistry(root,'bug');
      const issues=[...health.issues];
      if(['unrecognized','missing'].includes(r.shape))issues.push(`Feature registry shape: ${r.shape}; next/milestone may need native adapter`);
      if(['unrecognized','missing'].includes(bugs.shape))issues.push(`Bug registry shape: ${bugs.shape}; bug summary may be unavailable`);
      if(r.shape.startsWith('map'))issues.push('Map-format registry: read-only selection works; generic milestone writes disabled for safety');
      const result={...health,status:issues.length?'WARN':'PASS',featureSchema:r.shape,bugSchema:bugs.shape,issues};
      print(result,stringify);if(health.status!=='PASS')process.exitCode=2;return;
    }
    case 'analytics': {
      if(Object.keys(o).some(key=>!['project','state-dir','json'].includes(key)))throw new Error('Invalid analytics option');
      const result = contextAnalytics(roots);
      print(result,stringify);
      if(result.outcome==='BLOCKED')process.exitCode=1;
      return;
    }
    case 'verification-run': {
      const allowed=['execute','trust-checkout','dry-run','task-id','risk','minimum-risk','boundary','project','state-dir','json','measure'];
      if(Object.keys(o).some(key=>!allowed.includes(key)) || (o['trust-checkout']&&!o.execute))throw new Error('Invalid verification-run option');
      if (o.execute && o['dry-run']) throw new Error('Use either --execute or --dry-run');
      const result = await verificationRun(roots,{taskId:o['task-id'],risk:o.risk,minimumRisk:o['minimum-risk'],boundary:o.boundary,execute:o.execute,trustCheckout:o['trust-checkout'],measure:o.measure});
      print(result,stringify);
      if (!['PREVIEW','PASS'].includes(result.status)) process.exitCode = 1;
      return;
    }
    case 'verification-plan':print(verificationPlan(o.risk,o.boundary,o['minimum-risk']),stringify);return;
    case 'documentation-plan':print(documentationPlan(root,o.event),stringify);return;
    case 'status':print(status(root),stringify);return;
    case 'next':
    case 'recommend':{
      const next=command==='next';
      if(!next&&!o['task-id'])throw new Error('Provide --task-id already selected by actual task selector');
      const registry=findRegistry(root);
      const selection=next?selectNext(root,registry):null;
      if(next&&!selection.task){
        print(stringify?{...selection,recommendation:null}:`Next: none | Reason: ${selection.problem||'No eligible task; check blockers and dependencies'}`,stringify);
        return;
      }
      const record=findTaskRecord(registry,next?selection.task.id:o['task-id']);
      if(!next&&!record)throw new Error(`Task ID not found; refusing invented recommendation: ${o['task-id']}`);
      const task=next?selection.task:metadata(record);
      const catalog=configValue(root,'model_catalog')[1];
      const advice=recommend(task,{catalog,evidence:record??task});
      const reason=next?'Selected by the project eligibility and ordering rules.':'Selected by the supplied project task ID.';
      print(stringify?(next?{...selection,recommendation:advice}:{task,...advice}):recommendationText(task,reason,advice),stringify);
      return;
    }
    case 'milestone':{
      if(!o.milestone)throw new Error('Use --milestone NAME');
      const result=milestoneApply(root,{milestone:o.milestone,evidence:o['refactor-evidence']},{dryRun:!o.apply||!!o['dry-run']});
      print(result,stringify);return;
    }
    case 'report':{
      if(o['dry-run'])throw new Error('Report does not support --dry-run; it only writes docs/visual-report, never canonical docs');
      const [outputSource,configuredOutput]=configValue(root,'report.output',o.output);
      const output=['default','unset'].includes(outputSource)?undefined:configuredOutput;
      const result=report(root,{gsapCdn:!!o['gsap-cdn'],sourceRoot:roots.sourceRoot,output});
      if(o.open){
        try {result.browser=await openReport(root,result.entry);}
        catch(error){result.browser='NOT_OPENED';result.browserWarning=`Could not open browser: ${error.message}. Open the report entry manually.`;}
      }
      const relative=value=>path.relative(root,value).split(path.sep).join('/');
      print(roots.split?{...result,entry:relative(result.entry),output:relative(path.dirname(result.entry))}:{...result,output:path.dirname(result.entry)},stringify);return;
    }
    default:throw new Error(`Unknown command ${command}. Run autopilot help`);
  }
}
run().catch(e=>{
  const index=process.argv.indexOf('--state-dir');
  const split=index>=0;
  const safeError=/^(?:Task lifecycle|Private state directory|Private upgrade journal|Project root|Self-hosting|No managed update|Rollback blocked|Another operation lock|Incomplete upgrade|Automatic upgrade|Unsupported package manager|npm workspaces|Upgrade requires|Upgrade must|Installed package|Installed target|Local package|Non-registry|Managed-file conflict|Symlink in npm|Expected an exact|--version|--channel|Registry|Downgrade|Major upgrade|Implicit|Target release|Target CLI|Target update preview|Unable to resolve|npm install failed|package\.json or package-lock\.json|Report does not support|Feature registry|Milestone|Registry changed|Concurrent registry change|Unsupported or missing registry|Missing value|Unknown option|Unknown command|Expected exactly one command|Provide --task-id|Task ID not found)/;
  const message=split && (e.code || !(safeError.test(e.message) || e.message.startsWith('Agent profile ') || e.message==='Analytics requires valid project and state roots' || /^(?:Duplicate Registry baseline option|Stale Registry baseline:)/.test(e.message)))
    ? 'Private state operation failed; inspect the local workspace'
    : e.message;
  console.error('autopilot: '+message);
  process.exitCode=1;
});
