import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {readPrompt} from './intake.js';
import {sha} from './project.js';

const scaffold=new Set(['README.md','LICENSE','LICENSE.md','.gitignore']);
const digest=/^[a-f0-9]{64}$/;
function fail(code) { throw new Error(code); }

function newSource(root,manifest) {
  if (manifest?.schema!==1 || !Array.isArray(manifest.files) || manifest.files.length>scaffold.size) fail('INVALID_SOURCE_MANIFEST');
  const expected=new Map();
  for (const entry of manifest.files) {
    if (!scaffold.has(entry?.path)||expected.has(entry.path)||typeof entry.sha256!=='string'||!digest.test(entry.sha256)) {
      fail('INVALID_SOURCE_MANIFEST');
    }
    expected.set(entry.path,entry.sha256);
  }
  for(let dir=root;;dir=path.dirname(dir)) {
    if(fs.lstatSync(path.join(dir,'.git'),{throwIfNoEntry:false})) fail('NEW_SOURCE_HAS_GIT');
    if(path.dirname(dir)===dir)break;
  }
  const directory=fs.opendirSync(root),files=[];
  try {
    for(let entry=directory.readSync();entry;entry=directory.readSync()) {
      if (!entry.isFile()||!expected.has(entry.name)) fail('SOURCE_MANIFEST_MISMATCH');
      const bytes=readPrompt(path.join(root,entry.name),{singleLink:true,maxRead:64*1024});
      if(sha(bytes)!==expected.get(entry.name)) fail('SOURCE_MANIFEST_MISMATCH');
      files.push(entry.name);
    }
  } finally { directory.closeSync(); }
  if(files.length!==expected.size) fail('SOURCE_MANIFEST_MISMATCH');
  return {kind:'NEW_SOURCE_MANIFEST',sha256:sha(JSON.stringify(files.sort().map(name=>[name,expected.get(name)])))};
}

export function readOnlyGit(root) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
  env.GIT_OPTIONAL_LOCKS='0';
  env.GIT_TERMINAL_PROMPT='0';
  return function git(args,input) {
    const result=spawnSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-C',root,...args],
      {env,input,encoding:'utf8',timeout:3000,maxBuffer:1024*1024});
    if(result.error||result.status!==0) fail('SOURCE_GIT_UNAVAILABLE');
    return result.stdout;
  };
}

export function checkGitIndex(git) {
  const staged=git(['ls-files','-v','--stage','-z']).split('\0').filter(Boolean);
  if(staged.some(entry=>!entry.startsWith('H ')||/^H 160000 /.test(entry)||!entry.includes('\t'))) fail('SOURCE_GIT_INDEX_UNSUPPORTED');
  const files=staged.map(entry=>entry.slice(entry.indexOf('\t')+1));
  if(files.length) {
    const attributes=git(['check-attr','-z','--stdin','filter'],files.join('\0')+'\0').split('\0');
    if(attributes.length!==files.length*3+1||files.some((file,index)=>
      attributes[index*3]!==file||attributes[index*3+1]!=='filter'||attributes[index*3+2]!=='unspecified')) {
      fail('SOURCE_GIT_FILTERS_UNSUPPORTED');
    }
  }
}

function adoptSource(root) {
  const git=readOnlyGit(root);
  const top=git(['rev-parse','--show-toplevel']).trim();
  if(fs.realpathSync.native(top)!==fs.realpathSync.native(root)) fail('SOURCE_GIT_ROOT_REQUIRED');
  if(git(['worktree','list','--porcelain']).split('\n').filter(line=>line.startsWith('worktree ')).length!==1) fail('MULTIPLE_CHECKOUTS');
  checkGitIndex(git);
  const head=git(['rev-parse','--verify','HEAD']).trim();
  if(git(['status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=none'])) fail('SOURCE_GIT_DIRTY');
  if(git(['rev-parse','--verify','HEAD']).trim()!==head) fail('SOURCE_GIT_DIRTY');
  return {kind:'CLEAN_GIT',sha256:sha(head)};
}

export function projectSourceGuard(root,mode,manifest) {
  return mode==='new'?newSource(root,manifest):adoptSource(root);
}
