import fs from 'node:fs';
import path from 'node:path';
import {isGitCheckout} from './roots.js';
import {migrationPlan} from './registry.js';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {acquireOperationLock} from './operation-lock.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PACKAGE = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
export const START = '<!-- PROJECT_AUTOPILOT_NPM_V3_START -->';
export const END = '<!-- PROJECT_AUTOPILOT_NPM_V3_END -->';
const MANIFEST = '.autopilot/install.json';
const MANAGED_POLICY = '.autopilot/POLICY.md';
const CONTROLLED = new Set(['AGENTS.md', MANAGED_POLICY]);
const template = name => fs.readFileSync(path.join(ROOT, 'templates', name), 'utf8');
export const sha = input => crypto.createHash('sha256').update(input).digest('hex');

export function ensureSafe(root, relative) {
  const abs = path.resolve(root, relative);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`Unsafe path: ${relative}`);
  let cur = root;
  for (const component of path.relative(root, abs).split(path.sep)) {
    if (!component || component === '.') continue;
    cur = path.join(cur, component);
    const stat = fs.lstatSync(cur, {throwIfNoEntry:false});
    if (stat?.isSymbolicLink()) throw new Error(`Symlink not supported in managed path: ${relative}`);
  }
  return abs;
}
function read(root, rel, readFile=fs.readFileSync) {
  const p = ensureSafe(root, rel);
  return fs.existsSync(p) ? readFile(p) : null;
}
function write(root, rel, buffer) {
  const p = ensureSafe(root, rel);
  fs.mkdirSync(path.dirname(p), {recursive:true});
  const tmp = `${p}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try { fs.writeFileSync(tmp, buffer, {flag:'wx', mode:0o600}); fs.renameSync(tmp, p); }
  finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
function remove(root, rel) {
  const p = ensureSafe(root, rel);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}
function json(root, rel, readFile) { const b=read(root,rel,readFile); if (!b) return null; try { return JSON.parse(b.toString('utf8')); } catch { throw new Error(`Invalid JSON: ${rel}`); } }
const agentBlock = () => template('AGENT_BRIDGE.md').trim();
function extractBridge(text) {
  const start = text.indexOf(START), end = text.indexOf(END);
  if (start < 0 && end < 0) return null;
  if (start < 0 || end < 0 || end < start || text.indexOf(START,start+START.length)>=0 || text.indexOf(END,end+END.length)>=0) throw new Error('Malformed or duplicated AGENTS.md Autopilot markers');
  return {start, end:end+END.length, text:text.slice(start,end+END.length)};
}
function replaceBridge(original, content) {
  const o = original ?? '';
  const old = extractBridge(o);
  if (old) return o.slice(0,old.start)+content+o.slice(old.end);
  return o + (o && !o.endsWith('\n')?'\n':'')+'\n'+content+'\n';
}
export function detect(root) {
  if (read(root, MANIFEST)) return 'managed';
  if (read(root, 'docs/PROJECT_SPECIFICATION.md') || read(root,'docs/FEATURE_REGISTRY.json') || read(root,'docs/features/FEATURE_REGISTRY.json') || read(root,'AGENTS.md')) return 'legacy';
  return 'new';
}
function initialFiles() {
  return {
    'docs/PROJECT_SPECIFICATION.md':'# Project Specification\n\nStatus: INTAKE_REQUIRED\n\nPopulate with all real requirements, stable feature IDs, acceptance criteria, risk/security/NFR, dependencies, and evidence. Do not remove historical requirements.\n',
    'docs/DEVELOPMENT_PLAN.md':'# Development Plan\n\n## Phase 0 — Intake\nCapture requirements once; ship the first runnable vertical slice as quickly as reasonable.\n\n## Release Milestones\nAt a real releasable milestone, optionally register evidence-backed refactoring and a mandatory scoped release quality gate.\n',
    'docs/ARCHITECTURE.md':'# Minimal Architecture\n\nDefine only necessary components, boundaries, data flows and security assumptions for the first working vertical slice.\n',
    'docs/FEATURE_REGISTRY.json':JSON.stringify({schema_version:'3',classification_defaults:{priority:'UNCLASSIFIED',mvp:'UNCLASSIFIED'},features:[]},null,2)+'\n',
    'docs/bugs/BUG_REGISTRY.json':JSON.stringify({schema_version:'3',bugs:[]},null,2)+'\n',
    '.agent/state.json':JSON.stringify({phase:'0',active_task:null,next_task:null},null,2)+'\n',
    'docs/progress/PROJECT_STATUS.md':'# Project Status\n\nInitial intake pending; no feature has been verified.\n',
    'docs/progress/INCOMPLETE_FEATURES.md':'# Incomplete Features\n\nDerived from the registry. Refresh according to project reporting policy.\n',
    'docs/intake/.gitkeep':'', 'docs/decisions/.gitkeep':'', 'docs/progress/PROMPT_REPORTS/.gitkeep':'',
  };
}
export function plan(root, {init=false}={}) {
  const existing = json(root,MANIFEST);
  const mode = detect(root);
  if (existing && (!existing.managed || typeof existing.managed['AGENTS.md']!=='string' || typeof existing.managed[MANAGED_POLICY]!=='string')) throw new Error('Incomplete v3 managed manifest; refuse unsafe update');
  if (existing?.schemaVersion > 1) throw new Error('Project managed manifest is from a newer schema; upgrade CLI before modifying');
  if (existing?.packageVersion && /^\d+\.\d+\.\d+/.test(existing.packageVersion) && /^\d+\.\d+\.\d+/.test(PACKAGE.version) && Number(existing.packageVersion.split('.')[0])>Number(PACKAGE.version.split('.')[0])) throw new Error('Project was managed by newer major package version; refuse downgrade');
  if (init && mode==='legacy') throw new Error('Existing project detected. Use `autopilot update` to adopt without rewriting canonical files.');
  const actions=[];
  const oldAgents = (read(root,'AGENTS.md')||Buffer.alloc(0)).toString('utf8');
  const bridge = extractBridge(oldAgents);
  const managed = existing?.managed || {};
  if (bridge && !existing) throw new Error('Existing v3 bridge without install manifest: manual recovery needed; refuse modification');
  if (bridge && existing && managed['AGENTS.md'] && sha(bridge.text)!==managed['AGENTS.md']) throw new Error('AGENTS managed block modified by user; refuse overwrite');
  if (existing && !bridge) throw new Error('Managed AGENTS block was deleted; refuse overwrite');
  const nextAgents=replaceBridge(oldAgents,agentBlock());
  if (nextAgents!==oldAgents) actions.push({path:'AGENTS.md', before:read(root,'AGENTS.md'), after:Buffer.from(nextAgents)});
  const policy=Buffer.from(template('POLICY.md'));
  const oldPolicy=read(root,MANAGED_POLICY);
  if (!oldPolicy && existing) throw new Error('Managed-file conflict: canonical policy is missing; review and restore it from trusted evidence before updating');
  if (oldPolicy && existing && managed[MANAGED_POLICY] && sha(oldPolicy)!==managed[MANAGED_POLICY]) throw new Error('Managed policy customized; refuse overwrite');
  if (oldPolicy && !existing) throw new Error('Existing unmanaged .autopilot/POLICY.md: refuse overwrite');
  if (!oldPolicy || !policy.equals(oldPolicy)) actions.push({path:MANAGED_POLICY,before:oldPolicy,after:policy});
  const config='.autopilot/config.json';
  if (!read(root,config)) {
    const freshInit = init && mode==='new' && !Object.keys(initialFiles()).some(file =>
      fs.existsSync(ensureSafe(root,file)));
    actions.push({path:config,before:null,after:Buffer.from(JSON.stringify({schema_version:1,profile:'lean',...(freshInit?{documentation:{mode:'lean'}}:{}),preferred_model:null,report:{gsap_cdn:false}},null,2)+'\n')});
  }
  if (mode==='new') {
    for (const [file,body] of Object.entries(initialFiles())) if (!read(root,file)) actions.push({path:file,before:null,after:Buffer.from(body)});
  }
  for (const a of actions) ensureSafe(root,a.path);
  const nextManaged={'AGENTS.md':sha(agentBlock()),[MANAGED_POLICY]:sha(policy)};
  const packageVersion=PACKAGE.version;
  const needsManifest = !existing || actions.length>0 || existing.packageVersion!==packageVersion;
  return {mode,old:existing,actions,needsManifest,nextManaged,packageVersion};
}
export function apply(root, {init=false,dryRun=false,grant,sourceRoot,migratePriorities=false}={}) {
  root=path.resolve(root);
  if (fs.existsSync(root) && !fs.statSync(root).isDirectory()) throw new Error('Project root must be a directory');
  if (migratePriorities && isGitCheckout(root)) throw new Error('Registry migration requires private state outside Git');
  function updatePlan() {
    const planned=plan(root,{init});
    if (!migratePriorities) return planned;
    const {report,action}=migrationPlan(root);
    planned.migration=report;
    if (report.ambiguities.length && !dryRun) throw new Error('Registry migration refused: '+report.ambiguities.join(', '));
    if (action) {planned.actions.push(action);planned.needsManifest=true;}
    return planned;
  }
  let p=updatePlan();
  if (migratePriorities && !p.needsManifest && !dryRun) return {changed:false,operations:[],migration:p.migration};
  if (dryRun) return {changed:false,migration:p.migration,mode:p.mode,operations:p.actions.map(x=>x.path),needsManifest:p.needsManifest,packageVersion:p.packageVersion};
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const unlock=acquireOperationLock(root,init?'init':'update',grant,sourceRoot);
  let written=[];let journal=null;
  try {
    const original=migratePriorities && p.actions.find(a=>a.before && a.path.endsWith('FEATURE_REGISTRY.json'));
    p=updatePlan();
    if (original && !original.before.equals(read(root,original.path) || Buffer.alloc(0))) throw new Error('Registry changed during planning');
    if (!p.needsManifest) return {changed:false,migration:p.migration,mode:p.mode,operations:[],packageVersion:p.packageVersion};
    const id= new Date().toISOString().replace(/[:.]/g,'-')+'-'+crypto.randomBytes(4).toString('hex');
    const journalRel=`.autopilot/backups/${id}/operation.json`;
    const history={id,packageVersion:p.packageVersion,priorManifest:p.old,changed:p.actions.map(a=>({path:a.path,beforeExists:a.before!==null,beforeBase64:a.before?.toString('base64')||null,beforeHash:a.before?sha(a.before):null,afterHash:sha(a.after)}))};
    // Journal first, so even interrupted runs have exact bytes for recovery.
    write(root,journalRel,Buffer.from(JSON.stringify(history,null,2)+'\n')); journal=journalRel;
    for (const a of p.actions) {
      const current=read(root,a.path);
      if ((current===null)!==(a.before===null) || (current && !current.equals(a.before))) throw new Error(`Concurrent modification detected: ${a.path}`);
      write(root,a.path,a.after); written.push(a);
    }
    const install={schemaVersion:1,packageVersion:p.packageVersion,installedAt:new Date().toISOString(),managed:p.nextManaged,lastOperation:journalRel,detectedSource:p.mode};
    write(root,MANIFEST,Buffer.from(JSON.stringify(install,null,2)+'\n'));
    return {changed:true,migration:p.migration,mode:p.mode,operations:p.actions.map(a=>a.path),journal:journalRel,packageVersion:p.packageVersion};
  } catch(e) {
    for (const a of [...written].reverse()) {
      try {const current=read(root,a.path);if (current && sha(current)===sha(a.after)) a.before===null?remove(root,a.path):write(root,a.path,a.before);} catch { /* leave journal for safe recovery */ }
    }
    throw e;
  } finally {unlock();}
}
export function rollback(root, {dryRun=false}={}) {
  root=path.resolve(root);
  if (!json(root,MANIFEST)?.lastOperation) throw new Error('No managed update available to roll back');
  const unlock=dryRun?null:acquireOperationLock(root,'rollback');
  try {
  const m=json(root,MANIFEST);
  if (!m?.lastOperation) throw new Error('No managed update available to roll back');
  const op=json(root,m.lastOperation);
  if (!op?.changed || op.packageVersion!==m.packageVersion) throw new Error('Invalid rollback journal');
  const conflicts=[];
  for(const a of op.changed) {
    let cur=read(root,a.path);
    if (!cur) {conflicts.push(`${a.path}: missing`);continue;}
    if(a.path==='AGENTS.md') {
      const b=extractBridge(cur.toString('utf8'));
      if (!b || sha(b.text)!==m.managed['AGENTS.md']) conflicts.push(`${a.path}: managed block changed`);
    } else if(sha(cur)!==a.afterHash) conflicts.push(`${a.path}: user changed`);
  }
  if (conflicts.length) throw new Error('Rollback blocked to preserve edits: '+conflicts.join('; '));
  if (dryRun) return {changed:false,restores:op.changed.map(a=>a.path),priorVersion:op.priorManifest?.packageVersion||null};
    // Safely restore just managed section in AGENTS; preserve any unrelated edits.
    for(const a of [...op.changed].reverse()) {
      if (a.path==='AGENTS.md') {
        const cur=read(root,'AGENTS.md').toString('utf8');const b=extractBridge(cur);
        const old=a.beforeExists?Buffer.from(a.beforeBase64,'base64').toString('utf8'):'';
        const oldB=extractBridge(old);
        let next=cur===replaceBridge(old,agentBlock())?old:cur.slice(0,b.start)+(oldB?.text||'')+cur.slice(b.end);
        if(!a.beforeExists && !next.trim()) remove(root,'AGENTS.md'); else write(root,'AGENTS.md',Buffer.from(next));
      } else if(a.beforeExists) write(root,a.path,Buffer.from(a.beforeBase64,'base64'));
      else remove(root,a.path);
    }
    if (op.priorManifest) write(root,MANIFEST,Buffer.from(JSON.stringify(op.priorManifest,null,2)+'\n'));
    else remove(root,MANIFEST);
    const record = {...op,rolledBackAt:new Date().toISOString()};
    write(root,m.lastOperation,Buffer.from(JSON.stringify(record,null,2)+'\n'));
    return {changed:true,restored:op.changed.map(a=>a.path),priorVersion:op.priorManifest?.packageVersion||null};
  } finally {unlock?.();}
}
export function inspect(root) {
  root=path.resolve(root);const m=json(root,MANIFEST);const issues=[];
  if (!m) issues.push('Package is not adopted; run autopilot update (or init for empty repository)');
  else {
    if (m.packageVersion!==PACKAGE.version) issues.push(`Project metadata version ${m.packageVersion} differs from CLI ${PACKAGE.version}; run autopilot update`);
    const expected=currentManagedHashes();
    for (const f of CONTROLLED) if (typeof m.managed?.[f] !== 'string') issues.push(`Managed manifest entry missing: ${f}`);
    for (const [f,hash] of Object.entries(m.managed||{})) {
      try {
        const data=read(root,f);
        const actual=f==='AGENTS.md'?extractBridge(data?.toString('utf8')||'')?.text:data;
        if (!actual || sha(actual)!==hash) issues.push(`Managed content modified or missing: ${f}`);
        else if (CONTROLLED.has(f) && hash !== expected[f]) issues.push(`Managed template differs from current CLI: ${f}; run autopilot update --dry-run`);
      } catch (e){issues.push(e.message);}
    }
  }
  return {status:issues.length?'WARN':'PASS',installedVersion:m?.packageVersion||null,cliVersion:PACKAGE.version,source:detect(root),issues};
}
export function fileJSON(root,rel,readFile) {return json(path.resolve(root),rel,readFile);}
export function readText(root,rel,readFile) {return read(path.resolve(root),rel,readFile)?.toString('utf8')||null;}

function currentManagedHashes() {
  return {'AGENTS.md':sha(agentBlock()),[MANAGED_POLICY]:sha(template('POLICY.md'))};
}
// Separate template freshness from ownership: a valid older installation is
// still eligible for the guarded update and must never be treated as user edits.
export function hasCurrentPolicy(root) {
  try {
    const manifest=json(root,MANIFEST);
    return Object.entries(currentManagedHashes()).every(([file,hash])=>manifest?.managed?.[file]===hash);
  } catch {return false;}
}

export function hasManagedPolicy(root,readFile) {
  try {
    const manifest = json(root, MANIFEST,readFile);
    if (manifest?.schemaVersion !== 1) return false;
    const bridge = extractBridge(readText(root, 'AGENTS.md',readFile) ?? '');
    const policy = read(root, MANAGED_POLICY,readFile);
    return !!(bridge && policy &&
      sha(bridge.text) === manifest.managed?.['AGENTS.md'] &&
      sha(policy) === manifest.managed?.[MANAGED_POLICY]);
  } catch {
    return false;
  }
}
