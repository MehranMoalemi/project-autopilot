import fs from 'node:fs';
import path from 'node:path';
import {hasManagedPolicy, ensureSafe, sha} from './project.js';
import {acquireOperationLock} from './operation-lock.js';
import {resolveRoots} from './roots.js';

const maxBytes = 256 * 1024;
export const archivePath = 'docs/intake/MASTER_PROMPT';
export const originalName = 'ORIGINAL_PROJECT_PROMPT.md';
const suspect = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk[-_]|AKIA|ASIA)[\w-]{12,}|\bBearer\s+[\w.~+/-]{8,}|\b(?:password|passwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret|secret)\s*[:=]\s*["']?[^\s"'`]{4,}/i;

function fail(code) {
  throw new Error(code);
}

function noSymlinks(absolute, code) {
  for (let current=absolute;;current=path.dirname(current)) {
    if (fs.lstatSync(current,{throwIfNoEntry:false})?.isSymbolicLink()) fail(code);
    if (path.dirname(current)===current) return;
  }
}

export function readPrompt(file,{singleLink=false,maxRead=maxBytes}={}) {
  const before = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!before) fail('INPUT_MISSING');
  if (!before.isFile()) fail('UNSAFE_INPUT');
  if (before.size > maxRead) fail('INPUT_TOO_LARGE');
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(file, flags);
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || (singleLink && opened.nlink!==1) || opened.dev !== before.dev || opened.ino !== before.ino) fail('INPUT_CHANGED');
    const buffer = Buffer.alloc(maxRead + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = fs.readSync(fd, buffer, used, buffer.length - used, null);
      if (!count) break;
      used += count;
    }
    if (used > maxRead) fail('INPUT_TOO_LARGE');
    const after = fs.fstatSync(fd);
    if (after.size !== used || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) fail('INPUT_CHANGED');
    return buffer.subarray(0, used);
  } finally {
    fs.closeSync(fd);
  }
}

function decode(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
  catch { fail('INVALID_ENCODING'); }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) fail('INVALID_TEXT');
  if (!text.trim()) fail('EMPTY_INPUT');
  if (suspect.test(text)) fail('SECRET_REVIEW_REQUIRED');
  return text;
}

function draft(text, digest) {
  const sections = {goals:[], requirements:[], assumptions:[], questions:[], milestones:[], dependencies:[]};
  const headings = new Map([
    ['goals','goals'], ['objectives','goals'], ['اهداف','goals'],
    ['requirements','requirements'], ['نیازمندی‌ها','requirements'],
    ['assumptions','assumptions'], ['فرضیات','assumptions'],
    ['questions','questions'], ['open questions','questions'], ['پرسش‌ها','questions'],
    ['milestones','milestones'], ['dependencies','dependencies'],
  ]);
  let section = 'requirements';
  let start = -1;
  let count = 0;
  const lines = text.split(/\r\n|\r|\n/);
  function close(end) {
    if (start < 0) return;
    if (++count > 200) fail('PLAN_LIMIT_EXCEEDED');
    const entries = sections[section];
    entries.push({id:`${section}-L${start+1}`,source:{sha256:digest,startLine:start+1,endLine:end},
      text:lines.slice(start,end).join('\n')});
    start = -1;
  }
  for (const [index,line] of lines.entries()) {
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      close(index);
      section = headings.get(heading[1].toLowerCase()) ?? 'requirements';
      if (!headings.has(heading[1].toLowerCase())) start = index;
    } else if (!line.trim()) {
      close(index);
    } else {
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) close(index);
      if (start < 0) start = index;
    }
  }
  close(lines.length);
  return {
    schema:1, status:'DRAFT', humanReview:'REQUIRED', method:'STRUCTURAL_EXTRACTION', sourceSections:sections,
    openQuestions:sections.requirements.length ? ['Which extracted blocks are binding requirements?']
      : ['Which goal or source passage defines the first candidate requirement?'],
    recommendations:{
      milestones:[{id:'M-01',title:'Review intake and select the first verifiable slice',status:'DRAFT'}],
      candidates:sections.requirements.map(({id, source})=>({
        id:`C-${source.startLine}`, requirementId:id, source, status:'DRAFT',
        acceptanceCriteria:['Demonstrate the behavior in the cited source lines after the owner confirms its scope and success conditions.'],
        openQuestions:['Which behaviors, constraints and edge cases must be verified?'],
        dependencies:null, priority:'UNCLASSIFIED', mvp:'UNCLASSIFIED', milestone:null,
      })),
    },
  };
}

function archiveStatus(root, bytes, digest) {
  if (fs.lstatSync(ensureSafe(root,`docs/intake/${originalName}`),{throwIfNoEntry:false})) fail('ARCHIVE_CONFLICT');
  const destination = ensureSafe(root,archivePath);
  const existing = fs.lstatSync(destination,{throwIfNoEntry:false});
  if (!existing) return 'AVAILABLE';
  if (!existing.isDirectory()) fail('ARCHIVE_CONFLICT');
  try {
    if (!readPrompt(ensureSafe(root,`${archivePath}/${originalName}`)).equals(bytes)) fail('ARCHIVE_CONFLICT');
    const receipt = JSON.parse(readPrompt(ensureSafe(root,`${archivePath}/receipt.json`)).toString('utf8'));
    if (receipt.schema !== 1 || receipt.sha256 !== digest || receipt.bytes !== bytes.length ||
        !fs.lstatSync(ensureSafe(root,`${archivePath}/plan.json`),{throwIfNoEntry:false})?.isFile()) fail('ARCHIVE_CONFLICT');
  } catch { fail('ARCHIVE_CONFLICT'); }
  return 'UNCHANGED';
}

function checkRecovery(root) {
  for (const [relative,key,finished] of [
    ['.autopilot/backups/registry-add.json','status',['complete','undone']],
    ['.autopilot/upgrade/current.json','phase',['complete']],
  ]) {
    const file = ensureSafe(root,relative);
    if (fs.lstatSync(file,{throwIfNoEntry:false}) && !finished.includes(JSON.parse(fs.readFileSync(file,'utf8'))?.[key])) {
      fail('OPERATION_BLOCKED');
    }
  }
}

function publish(root, bytes, receipt, plan) {
  const destination = ensureSafe(root,archivePath);
  const stage = fs.mkdtempSync(path.join(path.dirname(destination),'.master-prompt-'));
  try {
    for (const [name,content] of [
      [originalName,bytes], ['receipt.json',JSON.stringify(receipt,null,2)+'\n'], ['plan.json',JSON.stringify(plan,null,2)+'\n'],
    ]) {
      const fd = fs.openSync(path.join(stage,name),'wx',0o600);
      try {
        fs.writeFileSync(fd,content);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    }
    if (fs.lstatSync(destination,{throwIfNoEntry:false})) fail('ARCHIVE_CONFLICT');
    fs.renameSync(stage,destination);
  } finally {
    fs.rmSync(stage,{recursive:true,force:true});
  }
}

export function intake(project, stateDir, {from, bootstrap=false}={}) {
  let code = 'INVALID_ROOT';
  let wrote = false;
  try {
    if (!stateDir) fail('PRIVATE_STATE_REQUIRED');
    if (stateDir.split(/[\\/]/).includes('..')) fail('INVALID_ROOT');
    noSymlinks(path.resolve(stateDir),code);
    const {sourceRoot,stateRoot} = resolveRoots(project,stateDir,{inspection:true});
    code = 'MANAGED_STATE_REQUIRED';
    if (!hasManagedPolicy(stateRoot)) fail(code);
    const area = ensureSafe(stateRoot,'docs/intake');
    if (!fs.statSync(area).isDirectory()) fail(code);
    code = 'UNSAFE_INPUT';
    if (!from || from.split(/[\\/]/).includes('..') || /[\x00-\x1f]/.test(from)) fail(code);
    if (/^[\\/]{2}/.test(from) || (process.platform==='win32' && /:/.test(from.slice(path.parse(from).root.length)))) fail(code);
    if (!['.md','.markdown','.txt'].includes(path.extname(from).toLowerCase())) fail('UNSUPPORTED_INPUT_TYPE');
    const absolute = path.resolve(sourceRoot,from);
    noSymlinks(absolute,code);
    code = 'INPUT_UNREADABLE';
    const bytes = readPrompt(absolute);
    const digest = sha(bytes);
    const plan = draft(decode(bytes),digest);
    const receipt = {schema:1,sourceName:path.basename(absolute),sha256:digest,bytes:bytes.length};
    code = 'ARCHIVE_CONFLICT';
    let status = archiveStatus(stateRoot,bytes,digest);
    if (bootstrap) {
      code = 'OPERATION_BLOCKED';
      const unlock = acquireOperationLock(stateRoot,'intake');
      try {
        checkRecovery(stateRoot);
        code = 'ARCHIVE_CONFLICT';
        status = archiveStatus(stateRoot,bytes,digest);
        if (status==='AVAILABLE') {
          code = 'ARCHIVE_WRITE_FAILED';
          publish(stateRoot,bytes,receipt,plan);
          wrote = true;
          status = 'ARCHIVED';
        }
      } finally {
        try { unlock(); }
        catch { fail('LOCK_CLEANUP_FAILED'); }
      }
    }
    const sourceSections = Object.fromEntries(Object.entries(plan.sourceSections).map(([key,entries])=>
      [key,entries.map(({id,source})=>({id,source}))]));
    return {status:bootstrap?status:'PREVIEW', archive:status, wrote,
      source:{sha256:digest,bytes:bytes.length}, plan:{...plan,sourceSections}, archivePath};
  } catch (error) {
    return {status:'BLOCKED',code:/^[A-Z_]+$/.test(error.message)?error.message:code,wrote};
  }
}
