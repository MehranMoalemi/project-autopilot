import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mappedState} from './config.js';

function canonical(target) {
  const absolute = path.resolve(target);
  let existing = absolute;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const real = fs.realpathSync(existing);
  return path.join(real, path.relative(existing, absolute));
}

function existingAncestor(target) {
  let current = target;
  while (!fs.existsSync(current)) current = path.dirname(current);
  return current;
}

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function worktrees(source, options) {
  try {
    const listing = execFileSync('git', ['-C', source, 'worktree', 'list', '--porcelain'], {encoding:'utf8',stdio:['ignore','pipe','ignore'],...options});
    return listing.split('\n').filter(line => line.startsWith('worktree ')).map(line => canonical(line.slice(9)));
  } catch (error) {
    if(options && error.code)throw error;
    return [source];
  }
}

export function resolveRoots(project, stateDir, {inspection=false,metadataOnly=false}={}) {
  if ((inspection || metadataOnly) && fs.lstatSync(project, {throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Project root must not be a symlink');
  if (fs.existsSync(project) && fs.lstatSync(project).isSymbolicLink()) throw new Error('Project root must not be a symlink');
  const sourceRoot = canonical(project);
  if (!fs.statSync(sourceRoot).isDirectory()) throw new Error('Project root must be a directory');
  if (!stateDir) {
    // Onboarding only inspects the supplied scope. It neither looks up mappings nor reads package contents.
    if (inspection || metadataOnly) return {sourceRoot, stateRoot:sourceRoot, split:false};
    const mapped=mappedState(sourceRoot);
    if(mapped)return resolveRoots(sourceRoot,mapped);
    const ownSource=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
    const packageFile=path.join(sourceRoot,'package.json');
    let samePackage=false;
    try { samePackage=JSON.parse(fs.readFileSync(packageFile,'utf8')).name==='project-autopilot-docs-cli'; }
    catch { /* preserve single-root behavior for unrelated projects */ }
    if (sourceRoot===ownSource || samePackage) throw new Error('Self-hosting this public source requires --state-dir outside the repository');
    return {sourceRoot, stateRoot:sourceRoot, split:false};
  }
  if (inspection || metadataOnly) {
    const direct = fs.lstatSync(stateDir, {throwIfNoEntry:false});
    if (direct && !direct.isDirectory()) throw new Error('Private state root must be a directory without symlinks');
  }
  if (fs.existsSync(stateDir) && fs.lstatSync(stateDir).isSymbolicLink()) throw new Error('Private state directory must not be a symlink');
  const stateRoot = canonical(stateDir);
  if(inspection || metadataOnly) {
    for(let directory=existingAncestor(stateRoot);;directory=path.dirname(directory)) {
      if(fs.lstatSync(path.join(directory,'.git'),{throwIfNoEntry:false})) {
        throw new Error('Private state directory must not be inside a Git repository');
      }
      if(path.dirname(directory)===directory)break;
    }
  }
  if(metadataOnly) {
    if (contains(sourceRoot,stateRoot) || contains(stateRoot,sourceRoot)) {
      throw new Error('Private state directory must not overlap the source');
    }
  } else {
    const gitOptions = inspection ? {timeout:3000,maxBuffer:256*1024} : undefined;
    if (worktrees(sourceRoot,gitOptions).some(tree => contains(tree, stateRoot) || contains(stateRoot, tree))) {
      throw new Error('Private state directory must not overlap the source or a linked Git worktree');
    }
    try {
      execFileSync('git', ['-C', existingAncestor(stateRoot), 'rev-parse', '--show-toplevel'], {stdio:'ignore',...gitOptions});
      throw new Error('Private state directory must not be inside a Git repository');
    } catch (error) {
      if (error.message === 'Private state directory must not be inside a Git repository' || (inspection && error.code)) throw error;
    }
  }
  if (fs.existsSync(stateRoot) && process.platform !== 'win32' && (fs.statSync(stateRoot).mode & 0o077)) {
    throw new Error('Private state directory permissions must restrict group and other access');
  }
  return {sourceRoot, stateRoot, split:true};
}

export function isGitCheckout(source) {
  for (let directory=source; ; directory=path.dirname(directory)) {
    if (fs.existsSync(path.join(directory,'.git'))) return true;
    if (path.dirname(directory)===directory) break;
  }
  try {execFileSync('git',['-C',source,'rev-parse','--show-toplevel'],{stdio:['ignore','pipe','ignore']});return true;}
  catch {return false;}
}
