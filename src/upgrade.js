import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync, spawnSync, fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PACKAGE, plan, inspect, ensureSafe, sha} from './project.js';
import {acquireUpgradeLock} from './operation-lock.js';

const OWN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JOURNAL = '.autopilot/upgrade/current.json';
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;
const supportedNode = Number(process.versions.node.split('.')[0]) >= 20;

function parseVersion(value) {
  const match = VERSION.exec(value || '');
  if (!match) throw new Error('Expected an exact SemVer version');
  if (match[4]?.split('.').some(part=>/^0\d+$/.test(part))) throw new Error('Expected an exact SemVer version');
  return {numbers:match.slice(1,4).map(Number), pre:match[4]?.split('.') || []};
}
function compareVersions(left, right) {
  const a=parseVersion(left), b=parseVersion(right);
  for (let i=0;i<3;i++) if (a.numbers[i]!==b.numbers[i]) return Math.sign(a.numbers[i]-b.numbers[i]);
  if (!a.pre.length || !b.pre.length) return Math.sign(b.pre.length-a.pre.length);
  for (let i=0;i<Math.max(a.pre.length,b.pre.length);i++) {
    if (a.pre[i]===undefined) return -1;
    if (b.pre[i]===undefined) return 1;
    const an=/^\d+$/.test(a.pre[i]), bn=/^\d+$/.test(b.pre[i]);
    if (an && bn && Number(a.pre[i])!==Number(b.pre[i])) return Math.sign(Number(a.pre[i])-Number(b.pre[i]));
    if (an!==bn) return an?-1:1;
    if (a.pre[i]!==b.pre[i]) return a.pre[i]<b.pre[i]?-1:1;
  }
  return 0;
}
const channelOf = version => parseVersion(version).pre.length?'beta':'stable';
function readJson(file) { return JSON.parse(fs.readFileSync(file,'utf8')); }
function npm(args, cwd) {
  let command='npm', commandArgs=args;
  if (process.platform==='win32') {
    const directories=[path.dirname(process.execPath),...(process.env.PATH || '').split(path.delimiter)];
    const candidates=[process.env.AUTOPILOT_NPM_CLI,process.env.npm_execpath,...directories.map(directory=>path.join(directory,'node_modules/npm/bin/npm-cli.js'))];
    const cli=candidates.find(candidate=>/\.(?:c?js)$/.test(candidate || '') && fs.existsSync(candidate));
    if (!cli) throw new Error('npm CLI JavaScript entry was not found on Windows');
    command=process.execPath;commandArgs=[cli,...args];
  }
  try { return execFileSync(command, commandArgs, {cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:120000, maxBuffer:1024*1024}); }
  catch { throw new Error(`npm ${args[0]} failed; inspect local npm configuration and network`); }
}
function checkPath(file) {
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('Symlink in npm dependency path is unsupported');
}
function isGitCheckout(source) {
  for (let directory=source; ; directory=path.dirname(directory)) {
    if (fs.existsSync(path.join(directory,'.git'))) return true;
    if (path.dirname(directory)===directory) break;
  }
  try {execFileSync('git',['-C',source,'rev-parse','--show-toplevel'],{stdio:['ignore','pipe','ignore']});return true;}
  catch {return false;}
}
function workspaceMatches(pattern, relative) {
  const parts=pattern.replace(/^\.\//,'').replace(/\/$/,'').split('/');
  if (parts.some(part=>!part || part==='..' || /[\[\]{}()!+@\\]/.test(part))) throw new Error('Unsupported npm workspace pattern; resolve workspace configuration before upgrade');
  function matches(i,j) {
    if (i===parts.length) return j===relative.length;
    if (parts[i]==='**') return matches(i+1,j) || (j<relative.length && matches(i,j+1));
    const expression='^'+parts[i].replace(/[.\^$|]/g,'\\$&').replace(/\*/g,'[^/]*').replace(/\?/g,'[^/]')+'$';
    return j<relative.length && new RegExp(expression).test(relative[j]) && matches(i+1,j+1);
  }
  return matches(0,0);
}
function rejectAncestorWorkspace(source) {
  for (let directory=path.dirname(source); ; directory=path.dirname(directory)) {
    const file=path.join(directory,'package.json');
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink()) throw new Error('Unsupported symlinked ancestor package metadata');
      let manifest;
      try {manifest=readJson(file);} catch {throw new Error('Invalid ancestor package metadata; cannot determine workspace membership');}
      if (manifest.workspaces!==undefined) {
        const patterns=Array.isArray(manifest.workspaces)?manifest.workspaces:manifest.workspaces?.packages;
        if (!Array.isArray(patterns) || patterns.some(pattern=>typeof pattern!=='string')) throw new Error('Unsupported npm workspace configuration');
        const relative=path.relative(directory,source).split(path.sep);
        for (const pattern of patterns) {
          if (pattern.startsWith('!')) throw new Error('Unsupported npm workspace pattern; resolve workspace configuration before upgrade');
          for (let count=1;count<=relative.length;count++) {
            if (workspaceMatches(pattern,relative.slice(0,count))) {
              const member=path.join(directory,...relative.slice(0,count),'package.json');
              if (fs.existsSync(member)) throw new Error('npm workspaces are unsupported for upgrade');
            }
          }
        }
      }
    }
    if (path.dirname(directory)===directory) break;
  }
}
function preflight(roots) {
  const source=roots.sourceRoot;
  if (!supportedNode) throw new Error('Upgrade requires Node 20 or newer');
  if (!roots.split && isGitCheckout(source)) throw new Error('Upgrade of a Git checkout requires --state-dir outside the repository');
  const own=fs.realpathSync(OWN_ROOT);
  const manifestPath=path.join(source,'package.json');
  const manifest=readJson(manifestPath);
  if (source===own || (manifest.name===PACKAGE.name && manifest.repository?.url===PACKAGE.repository?.url)) throw new Error('Automatic upgrade of Project Autopilot source is disabled');
  for (const name of ['pnpm-lock.yaml','yarn.lock','.pnp.cjs','bun.lock','bun.lockb']) if (fs.existsSync(path.join(source,name))) throw new Error(`Unsupported package manager or lockfile: ${name}; upgrade supports npm only`);
  if (manifest.workspaces || fs.existsSync(path.join(source,'lerna.json'))) throw new Error('npm workspaces are unsupported for upgrade');
  rejectAncestorWorkspace(source);
  const dependency=manifest.dependencies?.[PACKAGE.name] ? 'dependencies' : manifest.devDependencies?.[PACKAGE.name] ? 'devDependencies' : null;
  if (!dependency || (manifest.dependencies?.[PACKAGE.name] && manifest.devDependencies?.[PACKAGE.name])) throw new Error('Upgrade requires one direct local npm dependency');
  const spec=manifest[dependency][PACKAGE.name];
  if (/^(?:file:|link:|git|https?:|npm:|workspace:)/.test(spec)) throw new Error('Non-registry dependency specifications are unsupported');
  const lockPath=path.join(source,'package-lock.json');
  if (!fs.existsSync(lockPath)) throw new Error('Upgrade requires package-lock.json');
  checkPath(manifestPath);checkPath(lockPath);
  try {
    const dirty=execFileSync('git',['-C',source,'status','--porcelain','--','package.json','package-lock.json'],{encoding:'utf8',stdio:['ignore','pipe','ignore']});
    if (dirty.trim()) throw new Error('package.json or package-lock.json has uncommitted changes');
  } catch (error) {
    if (error.message==='package.json or package-lock.json has uncommitted changes') throw error;
  }
  const installedPath=path.join(source,'node_modules',PACKAGE.name,'package.json');
  checkPath(path.join(source,'node_modules'));checkPath(path.join(source,'node_modules',PACKAGE.name));checkPath(installedPath);
  if (!fs.existsSync(installedPath)) throw new Error('Local package installation is missing');
  const installed=readJson(installedPath), lock=readJson(lockPath);
  const locked=lock.packages?.[`node_modules/${PACKAGE.name}`];
  if (installed.name!==PACKAGE.name || !locked || locked.version!==installed.version || lock.packages?.['']?.[dependency]?.[PACKAGE.name]!==spec) throw new Error('Installed package, manifest and npm lockfile disagree');
  parseVersion(installed.version);
  const npmVersion=npm(['--version'], source).trim();
  if (!/^\d+\.\d+\.\d+$/.test(npmVersion) || Number(npmVersion.split('.')[0])<9) throw new Error('Upgrade requires npm 9 or newer');
  const health=inspect(roots.stateRoot);
  if (health.issues.some(issue=>issue.startsWith('Managed content modified'))) throw new Error('Managed-file conflict; resolve it before upgrade');
  return {source, manifestPath, lockPath, installedPath, installed, dependency, spec, health, manifestBytes:fs.readFileSync(manifestPath), lockBytes:fs.readFileSync(lockPath)};
}
function resolveTarget(source, installedVersion, options) {
  if (options.version && options.channel) throw new Error('--version and --channel are mutually exclusive');
  const requested=options.version || options.channel || channelOf(installedVersion);
  if (options.channel && !['stable','beta'].includes(options.channel)) throw new Error('--channel must be stable or beta');
  if (options.version) parseVersion(options.version);
  const selector=options.version || (requested==='stable'?'latest':'beta');
  let metadata;
  try { metadata=JSON.parse(npm(['view',`${PACKAGE.name}@${selector}`,'--json'],source)); }
  catch { throw new Error('Unable to resolve target from npm registry'); }
  const version=metadata.version;
  parseVersion(version);
  if (metadata.name!==PACKAGE.name || (options.version && version!==options.version)) throw new Error('Registry returned unexpected package metadata');
  if (!options.version && channelOf(version)!==requested) throw new Error('Registry tag points to the wrong release channel');
  if (compareVersions(version,installedVersion)<0) throw new Error('Downgrade is not supported');
  if (!options.version && parseVersion(version).numbers[0]!==parseVersion(installedVersion).numbers[0]) throw new Error('Major upgrade requires an explicit --version');
  if (!options.version && options.channel===undefined && channelOf(version)!==channelOf(installedVersion)) throw new Error('Implicit release-channel change is not supported');
  if (!/^sha(?:256|384|512)-[A-Za-z0-9+/]+=*$/.test(metadata.dist?.integrity || '') || metadata.autopilotUpgradeProtocol!==1) throw new Error('Target release lacks integrity or compatible upgrade protocol');
  const minimum=/^>=\s*(\d+)(?:\.0(?:\.0)?)?$/.exec(metadata.engines?.node || '');
  if (!minimum || Number(minimum[1])>Number(process.versions.node.split('.')[0])) throw new Error('Target release does not support this Node version');
  return {version,channel:channelOf(version),integrity:metadata.dist.integrity};
}
function journalPath(root) {return ensureSafe(root,JOURNAL);}
function readJournal(root) {
  const file=journalPath(root);
  if (!fs.existsSync(file)) return null;
  const record=readJson(file);
  if (record.schemaVersion!==1 || !['prepared','installing','previewing-migration','migrating','checking-doctor','complete','failed'].includes(record.phase) || sha(Buffer.from(record.manifestBefore || '','base64'))!==record.manifestBeforeHash || sha(Buffer.from(record.lockBefore || '','base64'))!==record.lockBeforeHash) throw new Error('Private upgrade journal is invalid; inspect it manually');
  return record;
}
function saveJournal(root, record) {
  const file=journalPath(root);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  for (const destination of [file,ensureSafe(root,`.autopilot/upgrade/${record.id}.json`)]) {
    const temporary=`${destination}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {fs.writeFileSync(temporary,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,destination);}
    finally {if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  }
}
function checkCurrent(pre) {
  if (!fs.readFileSync(pre.manifestPath).equals(pre.manifestBytes) || !fs.readFileSync(pre.lockPath).equals(pre.lockBytes)) throw new Error('package.json or package-lock.json changed during upgrade');
}
function runTarget(pre, roots, command, lock) {
  const installed=readJson(pre.installedPath);
  if (installed.name!==PACKAGE.name || installed.autopilotUpgradeProtocol!==1) throw new Error('Installed target lacks compatible upgrade protocol');
  const binary=installed.bin?.autopilot;
  if (typeof binary!=='string' || path.isAbsolute(binary) || binary.startsWith('..')) throw new Error('Installed target CLI path is invalid');
  const entry=path.resolve(path.dirname(pre.installedPath),binary);
  if (!entry.startsWith(path.dirname(pre.installedPath)+path.sep)) throw new Error('Installed target CLI escapes package');
  if (!fs.existsSync(entry) || fs.lstatSync(entry).isSymbolicLink()) throw new Error('Installed target CLI is missing or symlinked');
  const args=[entry,command,'--project',roots.sourceRoot];
  if (roots.split) args.push('--state-dir',roots.stateRoot);
  args.push('--json');
  if (command==='update-preview') {args[1]='update';args.push('--dry-run');}
  if (command==='update') {
    return new Promise((resolve,reject)=>{
      const child=fork(entry,args.slice(1),{cwd:pre.source,execArgv:[],env:{...process.env,AUTOPILOT_UPDATE_IPC:'1'},stdio:['ignore','ignore','ignore','ipc']});
      const timer=setTimeout(()=>child.kill('SIGKILL'),120000);
      let failed=false;
      const abort=()=>{failed=true;child.kill('SIGKILL');};
      child.once('error',abort);
      child.once('spawn',()=>{
        try {child.send(lock.authorize(child,roots.sourceRoot),error=>{if(error) abort();});}
        catch {abort();}
      });
      child.once('close',code=>{
        clearTimeout(timer);
        if (!failed && code===0 && lock.consumed()) resolve();
        else reject(new Error('Target CLI update failed; inspect private recovery journal'));
      });
    });
  }
  const child=spawnSync(process.execPath,args,{cwd:pre.source,encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
  if (child.error || child.status!==0) throw new Error(`Target CLI ${command} failed; inspect private recovery journal`);
  try {return JSON.parse(child.stdout);} catch {throw new Error(`Target CLI ${command} returned invalid JSON`);}
}
export async function upgrade(roots, options={}) {
  const existing=readJournal(roots.stateRoot);
  if (existing && existing.phase!=='complete') {
    const stage=existing.errorStage || existing.phase;
    const step=stage==='prepared'?'No npm install was recorded; compare the current package files with the saved copies before retrying.':stage==='installing'?'npm may be partially installed; inspect the manifest, lockfile and local package version before any explicit repair.':stage==='previewing-migration'?'npm changed; resolve the target preview conflict before running target update.':stage==='migrating'?'Inspect the managed-file journal and user edits before any guarded rollback.':'Run the installed target doctor and inspect its findings before deciding on repair.';
    const recovery={status:'RECOVERY_REQUIRED',phase:stage,fromVersion:existing.fromVersion,toVersion:existing.toVersion,instructions:`${step} Compare private saved package files first. Managed-file rollback is separate: autopilot rollback --dry-run. Reinstalling the prior npm version is a separate explicit action. Archive the inspected journal and lock before retrying.`};
    if (options.dryRun) return recovery;
    throw new Error(`Incomplete upgrade at ${existing.phase}; inspect private upgrade journal and resolve recovery before retrying`);
  }
  const pre=preflight(roots);
  const target=resolveTarget(pre.source,pre.installed.version,options);
  const change=target.version!==pre.installed.version;
  const preview=change?null:plan(roots.stateRoot);
  const result={fromVersion:pre.installed.version,toVersion:target.version,channel:target.channel,dependency:pre.dependency,packageFiles:['package.json','package-lock.json'],npmInstall:change,managedOperations:preview?.actions.map(action=>action.path)??null,futureManagedChanges:change?'unknown until target CLI is installed':null,warning:'npm installation and managed-file migration are separate; no atomic rollback'};
  if (options.dryRun) return {status:'DRY_RUN',...result};
  const lock=acquireUpgradeLock(roots.stateRoot);
  let record;
  try {
    checkCurrent(pre);
    plan(roots.stateRoot);
    if (readJournal(roots.stateRoot)?.phase!=='complete' && readJournal(roots.stateRoot)) throw new Error('Another incomplete upgrade journal exists');
    record={schemaVersion:1,id:crypto.randomUUID(),phase:'prepared',fromVersion:pre.installed.version,toVersion:target.version,integrity:target.integrity,manifestBefore:pre.manifestBytes.toString('base64'),lockBefore:pre.lockBytes.toString('base64'),manifestBeforeHash:sha(pre.manifestBytes),lockBeforeHash:sha(pre.lockBytes),startedAt:new Date().toISOString()};
    saveJournal(roots.stateRoot,record);
    const phase=value=>{record.phase=value;saveJournal(roots.stateRoot,record);};
    if (change) {
      phase('installing');
      npm(['install',`${PACKAGE.name}@${target.version}`,'--save-exact','--ignore-scripts','--no-audit','--no-fund',pre.dependency==='devDependencies'?'--save-dev':'--save-prod'],pre.source);
      const installed=readJson(pre.installedPath);
      const updated=readJson(pre.lockPath);
      const locked=updated.packages?.[`node_modules/${PACKAGE.name}`];
      if (installed.name!==PACKAGE.name || installed.version!==target.version || locked?.version!==target.version || locked.integrity!==target.integrity || updated.packages?.['']?.[pre.dependency]?.[PACKAGE.name]!==target.version) throw new Error('npm install did not produce the exact target version and integrity');
    }
    phase('previewing-migration');
    const migration=runTarget(pre,roots,'update-preview',lock);
    if (!Array.isArray(migration.operations)) throw new Error('Target update preview is invalid');
    for (const operation of migration.operations) {
      if (typeof operation!=='string' || path.isAbsolute(operation) || operation.split(/[\\/]/).includes('..')) throw new Error('Target update preview contains an unsafe path');
      try {ensureSafe(roots.stateRoot,operation);} catch {throw new Error('Target update preview contains an unsafe path');}
    }
    phase('migrating');
    await runTarget(pre,roots,'update',lock);
    phase('checking-doctor');
    const doctor=runTarget(pre,roots,'doctor',lock);
    if (doctor.status!=='PASS' || doctor.installedVersion!==target.version) throw new Error('Target doctor failed after migration');
    phase('complete');
    return {status:'COMPLETE',...result,managedOperations:migration.operations};
  } catch(error) {
    if (record) {record.errorStage=record.phase;record.phase='failed';saveJournal(roots.stateRoot,record);}
    throw error;
  } finally {lock.release();}
}
