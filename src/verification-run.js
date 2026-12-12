import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {ensureSafe, fileJSON} from './project.js';
import {readContextState} from './context-plan.js';
import {findTaskRecord, selectNext} from './registry.js';
import {isGitCheckout} from './roots.js';
import {acquireOperationLock} from './operation-lock.js';
import {verificationPlan} from './verification.js';
import {measurement} from './analytics.js';

const totalTimeoutMs = 900000;
const outputLimit = 2 * 1024 * 1024;
const check = (script, timeoutMs) => Object.freeze({
  executable: process.execPath,
  args: Object.freeze(['--workspaces=false', 'run', script]),
  script,
  cwd: 'sourceRoot',
  timeoutMs,
  outputLimit,
  onFailure: 'stop',
});
const checks = Object.freeze({
  docs: check('check:docs', 120000),
  affected: check('test:affected', 300000),
  static: check('check', 120000),
  privacy: check('privacy:check', 120000),
  full: check('verify', 600000),
});
const tierChecks = {
  documentation: ['docs', 'privacy'],
  application: ['affected', 'static', 'privacy'],
  integration: ['full', 'privacy'],
  full: ['full', 'privacy'],
};
const tiers = Object.keys(tierChecks);
const boundaries = ['incremental', 'integration', 'pr', 'release', 'publication'];

function npmCli(sourceRoot, stateRoot) {
  const dir = path.dirname(process.execPath);
  const candidates = [
    path.join(dir, 'node_modules/npm/bin/npm-cli.js'),
    path.join(dir, '../lib/node_modules/npm/bin/npm-cli.js'),
    path.join(dir, 'npm'),
  ];
  for (const candidate of candidates) {
    try {
      const file = fs.realpathSync(candidate);
      const outside = root => {
        const relative = path.relative(root,file);
        return path.isAbsolute(relative) || relative === '..' || relative.startsWith('..'+path.sep);
      };
      if (path.basename(file) === 'npm-cli.js' && outside(sourceRoot) &&
          outside(stateRoot) && fs.statSync(file).isFile()) return file;
    } catch { /* npm may be absent from this layout */ }
  }
  return null;
}

function readPlan(roots, options, readFile) {
  const {stateRoot, sourceRoot} = roots;
  const snapshot = readContextState(roots, readFile);
  const {registry} = snapshot;
  const selection = options.taskId ? null : selectNext(stateRoot, registry, snapshot);
  const taskId = options.taskId ?? selection?.task?.id;
  const record = taskId && findTaskRecord(registry, taskId);
  if (!record || registry.records.some(item=>!item || typeof item!=='object' || Array.isArray(item))) throw new Error('Verification requires a task in the project Registry');
  const matches = registry.records.filter(item=>item&&String(item.id||item.feature_id||item.task_id||item.bug_id||'').trim()===taskId);
  if (matches.length !== 1) throw new Error('Verification task identity is ambiguous');
  const config = fileJSON(stateRoot,'.autopilot/config.json',readFile);
  const policy = config?.verification ?? {};
  const extra = policy.requiredChecks ?? [];
  if (typeof policy !== 'object' || Array.isArray(policy) ||
      !Array.isArray(extra) || extra.some(id=>!Object.hasOwn(checks,id))) {
    throw new Error('Invalid project verification policy');
  }
  const boundary = options.boundary ?? 'incremental';
  if (!boundaries.includes(boundary)) throw new Error('Invalid verification boundary');
  // Task risk may raise the floor, but arbitrary prose is never parsed as commands.
  const risk = options.risk ?? record.verificationRisk;
  const floors = [options.minimumRisk, policy.minimumRisk, process.env.AUTOPILOT_VERIFICATION_MINIMUMRISK, process.env.AUTOPILOT_VERIFICATION_MINIMUM_RISK,
    ...(options.risk === undefined ? [] : [record.verificationRisk])];
  const strongest = floors.reduce((tier, floor)=>Math.max(tier,tiers.indexOf(verificationPlan(risk,boundary,floor).tier)),0);
  const manifestFile = ensureSafe(sourceRoot,'package.json');
  if (fs.lstatSync(manifestFile).isSymbolicLink() || !fs.statSync(manifestFile).isFile()) {
    throw new Error('Verification requires a regular project manifest');
  }
  const manifest = readFile(manifestFile);
  const packageData = JSON.parse(manifest);
  const available = id => Object.hasOwn(packageData.scripts ?? {},checks[id].script) &&
    typeof packageData.scripts[checks[id].script] === 'string' && !!packageData.scripts[checks[id].script].trim();
  let tier = tiers[strongest];
  // Preserve the historic fallback outside explicitly opted-in lean mode.
  // In lean mode missing focused scripts are a blocker, not permission to
  // run an unrelated full suite or mark the required checks as passed.
  const lean = config?.documentation?.mode === 'lean';
  if ((!lean || extra.includes('full')) && strongest < 2 && tierChecks[tier].some(id=>!available(id))) tier = 'full';
  const ids = [...new Set([...tierChecks[tier],...extra])];
  const npm = npmCli(sourceRoot,stateRoot);
  const blockers = ids.filter(id=>!available(id)).map(id=>`Missing project script for ${id}`);
  if (!npm) blockers.push('npm CLI not found alongside the active Node installation');
  if (!roots.split || sourceRoot === stateRoot || isGitCheckout(stateRoot)) {
    blockers.push('Execution requires an external private stateRoot');
  }
  return {taskId,tier,boundary,ids,npm,blockers,manifestFile,manifest};
}

function childEnvironment() {
  const allowed = /^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR|LANG|LC_ALL|CI|NPM_CONFIG_CACHE)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.test(key)));
}

function executeCheck(spec, npm, sourceRoot, signal, meter) {
  return new Promise(resolve=>{
    if (signal.aborted) {resolve({status:signal.reason,outputBytes:0});return;}
    const grouped = process.platform !== 'win32';
    meter?.recordInvocation();
    const child = spawn(spec.executable,[npm,...spec.args],{
      cwd:sourceRoot, env:childEnvironment(), shell:false, windowsHide:true,
      detached:grouped, stdio:['ignore','pipe','pipe'],
    });
    let outputBytes = 0;
    let forced;
    let timer;
    function finish(status, code) {
      clearTimeout(timer);
      signal.removeEventListener('abort',interrupt);
      resolve({status,exitCode:code??null,outputBytes,...(forced && {cleanup:'DESCENDANT_TERMINATION_UNVERIFIED'})});
    }
    function stop(status) {
      if (forced) return;
      forced = status;
      if (child.pid && grouped) {
        try {process.kill(-child.pid,'SIGKILL');}catch {child.kill('SIGKILL');}
      } else if (child.pid && process.env.SystemRoot) {
        const killer = spawn(path.join(process.env.SystemRoot,'System32','taskkill.exe'),
          ['/PID',String(child.pid),'/T','/F'],{shell:false,windowsHide:true,stdio:'ignore'});
        killer.once('error',()=>child.kill('SIGKILL'));
        killer.once('exit',code=>{if(code!==0)child.kill('SIGKILL');});
        const limit=setTimeout(()=>{killer.kill();child.kill('SIGKILL');},3000);
        killer.once('close',()=>clearTimeout(limit));
      } else {
        child.kill('SIGKILL');
      }
      child.stdout.destroy();
      child.stderr.destroy();
    }
    function interrupt() {stop(signal.reason ?? 'INTERRUPTED');}
    function count(chunk) {
      outputBytes += chunk.length;
      if (outputBytes > spec.outputLimit) stop('OUTPUT_LIMIT');
    }
    child.stdout.on('data',count);
    child.stderr.on('data',count);
    child.once('error',()=>finish(forced??'SPAWN_ERROR'));
    child.once('close',(code,signalName)=>finish(forced??(signalName?'INTERRUPTED':code===0?'PASS':'FAIL'),code));
    signal.addEventListener('abort',interrupt,{once:true});
    timer = setTimeout(()=>stop('TIMEOUT'),spec.timeoutMs);
  });
}

export async function verificationRun(roots, options) {
  const meter = options.measure ? measurement('verification-run') : undefined;
  const result = await runVerification(roots, options, meter);
  if (meter) result.analytics = meter.finish(result.status);
  return result;
}

async function runVerification(roots, options, meter) {
  const readFile = meter?.readFile ?? fs.readFileSync;
  const plan = readPlan(roots,options,readFile);
  const relative = '.autopilot/backups/verification';
  let output;
  try {
    output=ensureSafe(roots.stateRoot,relative);
    if(fs.existsSync(output)&&!fs.lstatSync(output).isDirectory())throw new Error('Expected directory');
  }
  catch { plan.blockers.push('Unsafe private verification evidence path'); }
  if(options.execute&&!options.trustCheckout)plan.blockers.push('Execution requires --trust-checkout for reviewed project scripts');
  const {taskId,tier,boundary,ids,npm,blockers,manifest,manifestFile} = plan;
  const results = ids.map(id=>({id,status:'NOT_RUN'}));
  const result = {taskId,tier,boundary,executed:false,status:blockers.length?'BLOCKED':'PREVIEW',blockers,results};
  if (!options.execute || blockers.length) return result;

  if (fs.realpathSync(roots.stateRoot) !== roots.stateRoot || !fs.statSync(roots.stateRoot).isDirectory()) {
    throw new Error('Verification evidence requires an existing canonical private stateRoot');
  }
  const unlock = acquireOperationLock(roots.stateRoot,'verification');
  const interrupts = new AbortController();
  const interrupt = ()=>interrupts.abort('INTERRUPTED');
  const deadline=setTimeout(()=>interrupts.abort('DEADLINE_EXCEEDED'),totalTimeoutMs);
  process.on('SIGINT',interrupt);
  process.on('SIGTERM',interrupt);
  try {
    fs.mkdirSync(output,{recursive:true,mode:0o700});
    const rel = relative+'/'+randomUUID()+'.json';
    const evidenceFile = ensureSafe(roots.stateRoot,rel);
    // Keep an incomplete record if the verifier itself cannot finish.
    fs.writeFileSync(evidenceFile,JSON.stringify({...result,status:'INCOMPLETE'}),{flag:'wx',mode:0o600});
    const startedOn = new Date().toISOString();
    result.status = 'PASS';
    for (const entry of results) {
      if (interrupts.signal.aborted) {result.status=interrupts.signal.reason;break;}
      if (!readFile(ensureSafe(roots.sourceRoot,path.relative(roots.sourceRoot,manifestFile))).equals(manifest)) {
        result.status='BLOCKED';blockers.push('Project manifest changed during verification');break;
      }
      result.executed = true;
      Object.assign(entry,await executeCheck(checks[entry.id],npm,roots.sourceRoot,interrupts.signal,meter));
      if (entry.status !== 'PASS') {result.status=entry.status;break;}
      if (!readFile(ensureSafe(roots.sourceRoot,path.relative(roots.sourceRoot,manifestFile))).equals(manifest)) {
        result.status='BLOCKED';blockers.push('Project manifest changed during verification');break;
      }
    }
    result.evidence = rel;
    const temp = evidenceFile+'.tmp';
    try {
      fs.writeFileSync(temp,JSON.stringify({...result,startedOn,finishedOn:new Date().toISOString()},null,2)+'\n',{flag:'wx',mode:0o600});
      fs.renameSync(temp,evidenceFile);
    } finally {if (fs.existsSync(temp)) fs.unlinkSync(temp);}
    return result;
  } finally {
    clearTimeout(deadline);
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',interrupt);
    unlock();
  }
}
