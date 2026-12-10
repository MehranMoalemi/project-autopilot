import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {END, START, ensureSafe, fileJSON, hasManagedPolicy, readText} from './project.js';
import {adapter} from './registry.js';
import {resolveRoots} from './roots.js';

const maxEntries = 256;
const maxDepth = 4;
const maxStateBytes = 256 * 1024;
const excluded = /^(?:node_modules|vendor|dist|build|coverage|out|target|generated|__pycache__)$/i;
const sourceFile = /\.(?:[cm]?js|[cm]?ts|jsx|tsx|py|rb|go|rs|java|cs|swift|php)$/i;
const entryFile = /^(?:app|main|index|server)\.[^.]+$/i;
const routeScaffold = /^(?:page|layout|loading|error|not-found|template|default|route)\.[^.]+$/i;
const documentation = /(?:readme|specification|requirements|product|master.?prompt|original[_-]project[_-]prompt).*\.(?:md|txt)$/i;
const modes = ['new','adopt','inspect'];
const pending = 'Onboarding is read-only. Master Prompt archiving, planning, adoption and Registry registration are not available through this command yet.';

function boundedRead(file) {
  const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxStateBytes) throw new Error('Unsupported state file');
    const bytes = Buffer.alloc(maxStateBytes+1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd,bytes,length,bytes.length-length,null);
      if (!count) break;
      length += count;
    }
    if (length > maxStateBytes) throw new Error('State file exceeded budget');
    return bytes.subarray(0,length);
  } finally { fs.closeSync(fd); }
}

function regular(root, rel) {
  const file = ensureSafe(root,rel);
  const stat = fs.lstatSync(file,{throwIfNoEntry:false});
  if (stat && !stat.isFile()) throw new Error('Expected regular file');
  return stat;
}

function managementState(root) {
  try {
    const registries = ['docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json'].filter(rel=>regular(root,rel));
    if (registries.length > 1 || registries.some(rel=>['missing','unrecognized'].includes(adapter(fileJSON(root,rel,boundedRead)).shape))) {
      throw new Error('Invalid Registry');
    }
    const markers = ['.agent/state.json','.autopilot/config.json'].filter(rel=>regular(root,rel));
    for (const rel of markers) {
      const value = fileJSON(root,rel,boundedRead);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid state metadata');
    }
    const manifest = regular(root,'.autopilot/install.json');
    const policy = regular(root,'.autopilot/POLICY.md');
    const bridge = regular(root,'AGENTS.md') ? readText(root,'AGENTS.md',boundedRead) : '';
    if (manifest) {
      if (!policy || !hasManagedPolicy(root,boundedRead)) throw new Error('Invalid managed state');
      return {state:'MANAGED',reason:'The managed bridge and policy match their install manifest.'};
    }
    if (policy || bridge?.includes(START) || bridge?.includes(END)) throw new Error('Ambiguous managed ownership');
    return registries.length || markers.length
      ? {state:'LEGACY',reason:'Recognizable Registry or state metadata exists without a managed install manifest.'}
      : {state:'UNINITIALIZED',reason:'No recognized Autopilot state was found in the inspection root.'};
  } catch {
    return {state:'INVALID_OR_UNCERTAIN',reason:'State files are conflicting, invalid, unsafe, or exceed the read limit. Review ownership before setup.'};
  }
}

const unsafePart = part => /[:\\]/.test(part) || (process.platform==='win32' && /[ .]$/.test(part));

function promptReference(roots, reference) {
  if (reference===undefined) return null;
  if (!reference || reference.split(/[\\/]/).includes('..')) throw new Error('Unsafe prompt reference');
  const file=path.resolve(roots.sourceRoot,reference);
  for (const root of new Set([roots.sourceRoot,roots.stateRoot])) {
    const rel=path.relative(root,file);
    if (!rel || path.isAbsolute(rel) || rel==='..' || rel.startsWith('..'+path.sep)) continue;
    const parts=rel.split(path.sep);
    if (parts.some(part=>unsafePart(part)||part.startsWith('.')||excluded.test(part))) break;
    if (/\.(?:md|markdown|txt)$/i.test(rel) && regular(root,rel)?.size > 0) return file;
    break;
  }
  throw new Error('Invalid prompt reference');
}

export function scopedEntries(root, directory, limit, {beforeRead=()=>true,onEntry=()=>{}}={}) {
  const safe = ensureSafe(root,directory);
  if (!fs.lstatSync(safe).isDirectory()) throw new Error('Unsafe directory');
  const handle = fs.opendirSync(safe);
  try {
    const entries=[];
    while (entries.length<limit) {
      if (!beforeRead()) return null;
      const entry=handle.readSync();
      if (entry===null) return entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
      entries.push(entry);
      onEntry();
    }
    return null;
  } finally { handle.closeSync(); }
}

function developmentState(root, prompt) {
  const found={source:0,tests:0,entry:0,docs:0,other:0,git:false};
  const issues=new Set();
  const directories=[{rel:'.',depth:0}];
  let remaining=maxEntries;
  let limitReached=false;
  for (const {rel,depth} of directories) {
    let entries;
    try {entries=scopedEntries(root,rel,remaining);}
    catch {issues.add('A directory was inaccessible or unsafe.');continue;}
    if (!entries) {limitReached=true;issues.add('Directory entry budget reached.');break;}
    remaining-=entries.length;
    if (depth && entries.some(entry=>entry.name.toLowerCase()==='.git')) {
      issues.add('A nested Git scope was excluded.');
      continue;
    }
    for (const entry of entries) {
      const {name}=entry;
      if (!depth && name.toLowerCase()==='.git' && (entry.isFile()||entry.isDirectory())) found.git=true;
      if (excluded.test(name) || name.startsWith('.')) continue;
      if (unsafePart(name) || entry.isSymbolicLink()) {issues.add('Unsafe or linked entries were excluded.');continue;}
      const child=path.join(rel,name);
      if (entry.isDirectory()) {
        if (depth===maxDepth) {limitReached=true;issues.add('Directory depth budget reached.');}
        else directories.push({rel:child,depth:depth+1});
        continue;
      }
      if (!entry.isFile()) {issues.add('Unsupported filesystem entries were excluded.');continue;}
      if (path.join(root,child)===prompt) continue;
      if (documentation.test(name)||child.split(path.sep).slice(0,-1).some(part=>/^(?:docs|examples)$/i.test(part))) {found.docs++;continue;}
      if (!sourceFile.test(name) || /(?:\.config|\.generated|\.min|\.d)\.[^.]+$/i.test(name)) {
        found.other++;
        continue;
      }
      try {
        if (!regular(root,child)?.size) {issues.add('An empty or changed source file could not support a finding.');continue;}
      } catch {issues.add('A source file was unsafe or inaccessible.');continue;}
      if (/(?:^|[\\/])(?:__tests__|tests?|specs?)(?:[\\/]|$)/i.test(child)||/\.(?:test|spec)\.[^.]+$/i.test(name)) found.tests++;
      else if (entryFile.test(name)||(routeScaffold.test(name)&&child.split(path.sep).slice(0,-1).includes('app'))) found.entry++;
      else found.source++;
    }
  }
  const developed=found.source>0 && (found.tests>0 || found.entry>0 || found.source>1);
  const empty=!found.source&&!found.tests&&!found.entry&&!found.docs&&!found.other;
  const stage=developed?'DEVELOPMENT_UNDERWAY':prompt&&empty&&!issues.size?'NEW_INTENT':'UNCERTAIN';
  const reasons=[];
  if (found.source) reasons.push(`Non-entry source files: ${found.source}.`);
  if (found.tests) reasons.push(`Test-like files: ${found.tests}. Tests were not run.`);
  if (found.entry) reasons.push(`Entry/scaffold-like files: ${found.entry}.`);
  if (found.docs) reasons.push(`Potential project documents: ${found.docs}. Their authority was not assessed.`);
  if (found.git) reasons.push('A Git marker is present; it does not establish development stage.');
  if (found.other) reasons.push(`Other in-scope files: ${found.other}. Format and contents were not assessed.`);
  if (prompt) reasons.push('An explicit Master Prompt reference was found; its contents were not read.');
  if (empty&&!issues.size) reasons.push('No other development signals were found in the inspected scope.');
  if (stage==='UNCERTAIN') issues.add('Evidence is insufficient to recommend new or adopt confidently.');
  if (developed&&prompt) issues.add('The designated prompt coexists with developed project signals.');
  return {stage,reasons,limitations:[...issues],limitReached};
}

export function formatOnboarding(result) {
  return [
    result.code,
    result.management&&`Autopilot: ${result.management.state}. ${result.management.reason}`,
    result.development&&`Development: ${result.development.stage}`,
    ...(result.development?.reasons??[]),
    ...(result.development?.limitations??[]),
    result.development&&`Recommended mode: ${result.recommendedMode??'none'}`,
    result.selectedMode&&`Selected mode: ${result.selectedMode}`,
    result.next,
  ].filter(Boolean).join('\n');
}

async function askMode(input,output) {
  const rl=createInterface({input,output,terminal:true});
  const cancelOnEof=()=>rl.close();
  try {
    return await new Promise(resolve=>{
      rl.once('line',line=>resolve(line.trim().toLowerCase()));
      rl.once('close',()=>resolve('cancel'));
      rl.once('SIGINT',()=>rl.close());
      // Readline can emit an unterminated line on EOF. A choice requires Enter.
      input.prependOnceListener('end',cancelOnEof);
      rl.setPrompt('Select a mode (new / adopt / inspect / cancel): ');
      rl.prompt();
    });
  } finally {
    input.removeListener('end',cancelOnEof);
    rl.close();
  }
}

export async function onboard(project,stateDir,{
  mode,masterPrompt,json=false,ci=!!process.env.CI,input=process.stdin,output=process.stdout,
}={}) {
  const result={code:'INSPECTED',recommendedMode:null,selectedMode:null,canApply:false,next:pending};
  let roots,prompt;
  try {roots=resolveRoots(project,stateDir,{inspection:true});}
  catch {return {...result,code:'INVALID_ROOTS',next:'Use an existing project directory and, if supplied, a non-overlapping private --state-dir.'};}
  try {prompt=promptReference(roots,masterPrompt);}
  catch {return {...result,code:'INVALID_MASTER_PROMPT',next:'Designate a nonempty regular Markdown or text file within the project or private state root.'};}
  result.management=managementState(roots.stateRoot);
  result.development=developmentState(roots.sourceRoot,prompt);
  const stage=result.development.stage;
  result.recommendedMode=stage==='NEW_INTENT'?'new':stage==='DEVELOPMENT_UNDERWAY'?'adopt':null;
  if (mode===undefined) {
    if (json || ci || !input.isTTY || !output.isTTY) {
      return {...result,code:'MODE_REQUIRED',next:'Pass --mode new, --mode adopt or --mode inspect. No mode was selected.'};
    }
    output.write(formatOnboarding(result)+'\n');
    mode=await askMode(input,output);
    if (mode==='cancel') return {...result,code:'CANCELLED',next:'No mode was selected and no project state was changed.'};
  }
  if (!modes.includes(mode)) return {...result,code:'INVALID_MODE',next:'Use --mode new, --mode adopt or --mode inspect.'};
  result.selectedMode=mode;
  if (mode==='inspect') return result;
  if (mode==='new' && stage==='DEVELOPMENT_UNDERWAY') {
    return {...result,code:'MODE_CONFLICT',next:'Existing development evidence conflicts with new. Choose adopt, or inspect a separate project. No apply action is available.'};
  }
  if (result.management.state==='INVALID_OR_UNCERTAIN') {
    return {...result,code:'STATE_REVIEW_REQUIRED',next:'Review the existing managed files and private state before setup. No state was changed.'};
  }
  const instruction=result.management.state==='MANAGED'
    ? 'Managed state already exists. Review it with doctor and resume-plan before any separate setup decision.'
    : mode==='new'
    ? prompt?'Preview the designated original with autopilot intake after private state setup.':'Designate the original with --master-prompt, then preview it separately with autopilot intake.'
    :'Identify the applicable specification, if any, before future adoption.';
  return {...result,code:'MODE_SELECTED',next:`${instruction} ${pending}`};
}
