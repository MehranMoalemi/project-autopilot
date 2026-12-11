import fs from 'node:fs';
import path from 'node:path';
import {referenceParts} from './context-plan.js';
import {scopedEntries} from './onboard.js';
import {ensureSafe} from './project.js';
import {resolveRoots} from './roots.js';

export const discoveryLimits = {maxPaths:2048,maxFiles:512,maxBytes:256*1024,maxMs:1500};
const maxDepth = 6;
const manifestLimit = 64*1024;
const ignored = /^(node_modules|vendor|dist|build|coverage|out|target|generated|__generated__|__pycache__|cache|tmp|temp|fixtures|examples)$/i;
const sensitive = /(?:secret|credential|password|token|master[ _.-]*prompt|original[ _.-]*project[ _.-]*prompt)|\.(?:pem|key|pfx|p12|keystore)$/i;
const generated = /(?:\.(?:generated|min)\.|\.lock$|^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|next-env\.d\.ts)$)/i;
const privatePaths = /(?:^|\/)docs\/(?:intake|visual-report|progress|project-plans)(?:\/|$)|(?:^|\/)(?:FEATURE_REGISTRY|BUG_REGISTRY)\.json$/i;
const frameworks = {next:'Next.js',react:'React',vue:'Vue',nuxt:'Nuxt',svelte:'Svelte',
  '@sveltejs/kit':'SvelteKit',express:'Express','@angular/core':'Angular','@nestjs/core':'NestJS',astro:'Astro'};
const knownDependencies = [...Object.keys(frameworks),'typescript','vite','webpack','vitest','jest','playwright','eslint','tailwindcss'];
const knownScripts = ['build','dev','lint','start','test','typecheck','verify'];
const languages = {js:'JavaScript',mjs:'JavaScript',cjs:'JavaScript',jsx:'JavaScript',ts:'TypeScript',
  tsx:'TypeScript',mts:'TypeScript',cts:'TypeScript',py:'Python',go:'Go',rs:'Rust',rb:'Ruby',java:'Java',kt:'Kotlin',
  cs:'C#',swift:'Swift',php:'PHP',c:'C',cpp:'C++',html:'HTML',css:'CSS',sh:'Shell'};
const otherManifests = /^(?:pyproject\.toml|requirements\.txt|Pipfile|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(?:\.kts)?|composer\.json|[^/]+\.csproj)$/i;
const workspaceFiles = /^(?:pnpm-workspace\.yaml|lerna\.json|nx\.json|turbo\.json)$/i;
const configuration = /(?:config|settings)\.(?:[\w.]+)$|^(?:Dockerfile(?:\..+)?|Makefile|(?:docker-)?compose\.ya?ml)$/i;

function exclusion(relative,name) {
  if (privatePaths.test(relative) || /^phase\d+.*(?:evidence|draft).*\.json$/i.test(name)) return 'PRIVATE_STATE';
  if (sensitive.test(name) || /^\.?env(?:\.|$)/i.test(name)) return 'SENSITIVE_NAME';
  if (name.startsWith('.')) return 'HIDDEN';
  if (ignored.test(name) || generated.test(name)) return 'GENERATED_VENDOR_OR_UNRELATED';
  if (/[\x00-\x1f\x7f]/.test(name)) return 'UNSAFE_PATH';
  try { referenceParts(relative); }
  catch { return 'UNSAFE_PATH'; }
}

function manifest(file, stat, countBytes, expired, capacity) {
  const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.nlink!==1 || opened.dev!==stat.dev || opened.ino!==stat.ino || opened.size!==stat.size) {
      throw new Error('Manifest changed');
    }
    const buffer = Buffer.alloc(Math.min(stat.size+1,capacity,manifestLimit));
    let used = 0;
    while (used<stat.size) {
      if (expired()) throw new Error('Deadline reached');
      const count = fs.readSync(fd,buffer,used,stat.size-used,null);
      if (!count) break;
      used += count;
      countBytes(count);
    }
    const after = fs.fstatSync(fd);
    if (used!==stat.size || after.size!==stat.size || after.mtimeMs!==opened.mtimeMs || after.ctimeMs!==opened.ctimeMs) {
      throw new Error('Manifest changed');
    }
    const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,used)));
    if (!object(data)) throw new Error('Invalid manifest');
    return data;
  } finally { fs.closeSync(fd); }
}

const object = value=>value!==null && typeof value==='object' && !Array.isArray(value);

function stateMarkers(root) {
  const paths = ['.autopilot/install.json','.autopilot/POLICY.md','.autopilot/config.json','.agent/state.json',
    'docs/FEATURE_REGISTRY.json','docs/features/FEATURE_REGISTRY.json'];
  try {
    const present = paths.filter(rel=>{
      const stat = fs.lstatSync(ensureSafe(root,rel),{throwIfNoEntry:false});
      if (stat && !stat.isFile()) throw new Error('Unsafe marker');
      return Boolean(stat);
    });
    const managed = paths.slice(0,2).filter(rel=>present.includes(rel)).length;
    const state = managed===1 || paths.slice(-2).every(rel=>present.includes(rel)) ? 'CONFLICTING'
      : managed===2 ? 'MANAGED_INDICATORS' : present.length ? 'LEGACY_INDICATORS' : 'NO_MARKERS_OBSERVED';
    return {state,paths:present,validation:'METADATA_ONLY'};
  } catch { return {state:'UNKNOWN',paths:[],validation:'METADATA_ONLY'}; }
}

export function discover(project,stateDir,{subproject,limits=discoveryLimits,now=()=>performance.now()}={}) {
  const start=now();
  const excluded={};
  const gaps=new Set();
  const usage={paths:0,files:0,bytesRead:0};
  const expired=()=>{
    if (now()-start<limits.maxMs) return false;
    gaps.add('TIME_LIMIT');
    return true;
  };
  const skip=reason=>{excluded[reason]=(excluded[reason]??0)+1;};
  let roots, scope;
  try {
    if ([project,stateDir].some(value=>value && (/^[\\/]{2}/.test(value) || value.split(/[\\/]/).includes('..')))) {
      throw new Error('Unsafe root path');
    }
    roots=resolveRoots(project,stateDir,{inspection:true,metadataOnly:true});
    scope=roots.sourceRoot;
  } catch { return {code:'INVALID_ROOTS'}; }
  if (subproject!==undefined) {
    try {
      const parts=referenceParts(subproject);
      if (parts.length>maxDepth || parts.some((part,i)=>exclusion(parts.slice(0,i+1).join('/'),part))) throw new Error('Excluded scope');
      scope=ensureSafe(scope,subproject);
      if (!fs.lstatSync(scope).isDirectory()) throw new Error('Invalid scope');
      let directory=roots.sourceRoot;
      for (const part of parts) {
        directory=path.join(directory,part);
        if (fs.lstatSync(path.join(directory,'.git'),{throwIfNoEntry:false})) throw new Error('Nested checkout');
      }
    } catch { return {code:'INVALID_SCOPE'}; }
  }
  const inventory=[];
  const findings=[];
  const packages=[];
  const directories=[{relative:'.',depth:0}];
  for (const {relative,depth} of directories) {
    if (expired()) break;
    const full=usage.paths===limits.maxPaths;
    if (full) { gaps.add('PATH_LIMIT'); break; }
    let entries;
    try {
      entries=scopedEntries(scope,relative,limits.maxPaths-usage.paths,{
        beforeRead:()=>!expired(),
        onEntry:()=>{usage.paths++;},
      });
    } catch { skip('DIRECTORY_UNAVAILABLE'); gaps.add('DIRECTORY_UNAVAILABLE'); continue; }
    if (!entries) {
      if (!gaps.has('TIME_LIMIT')) gaps.add('PATH_LIMIT');
      break;
    }
    if (depth && entries.some(entry=>entry.name.toLowerCase()==='.git')) {
      skip('NESTED_CHECKOUT');
      continue;
    }
    for (const entry of entries) {
      if (expired()) break;
      const rel=relative==='.'?entry.name:`${relative}/${entry.name}`;
      const reason=exclusion(rel,entry.name);
      if (reason) { skip(reason); continue; }
      if (entry.isSymbolicLink()) { skip('LINK'); continue; }
      try {
        const file=ensureSafe(scope,rel);
        const stat=fs.lstatSync(file);
        if (stat.isDirectory() && entry.isDirectory()) {
          if (depth===maxDepth) { skip('DEPTH_LIMIT'); gaps.add('DEPTH_LIMIT'); }
          else directories.push({relative:rel,depth:depth+1});
          continue;
        }
        if (!stat.isFile() || !entry.isFile() || stat.nlink!==1) { skip('SPECIAL_OR_CHANGED'); continue; }
        if (usage.files===limits.maxFiles) { skip('FILE_LIMIT'); gaps.add('FILE_LIMIT'); continue; }
        usage.files++;
        const name=entry.name;
        const ext=path.extname(name).slice(1).toLowerCase();
        const language=Object.hasOwn(languages,ext)?languages[ext]:undefined;
        const kind=name==='package.json'||otherManifests.test(name)?'manifest'
          : workspaceFiles.test(name)||configuration.test(name)?'configuration'
          : /^(?:architecture|adr[-_]|decisions?\b)/i.test(name) || /(?:^|\/)decisions\//i.test(rel)?'architecture'
          : /\.(?:md|rst|adoc|txt)$/i.test(name)?'documentation'
          : /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|\.(?:test|spec)\.[^.]+$/i.test(rel)?'test'
          : language?'source':'other';
        inventory.push({path:rel,status:'CONFIRMED',kind,bytes:stat.size,...(language?{language}:{})});
        if (name!=='package.json') continue;
        const capacity=limits.maxBytes-usage.bytesRead;
        if (stat.size>manifestLimit || stat.size>capacity) {
          const why=stat.size>manifestLimit?'MANIFEST_SIZE_LIMIT':'BYTE_LIMIT';
          skip(why); gaps.add(why); continue;
        }
        try {
          const data=manifest(file,stat,count=>{usage.bytesRead+=count;},expired,capacity);
          const deps=new Set(['dependencies','devDependencies','peerDependencies','optionalDependencies']
            .flatMap(key=>object(data[key])?Object.keys(data[key]):[]));
          const scripts=object(data.scripts)?Object.keys(data.scripts):[];
          const workspace=Array.isArray(data.workspaces)||object(data.workspaces);
          packages.push({path:rel,dependencyCount:deps.size,knownDependencies:knownDependencies.filter(name=>deps.has(name)),
            scriptCount:scripts.length,knownScripts:knownScripts.filter(name=>scripts.includes(name)),workspace});
          for (const [name,framework] of Object.entries(frameworks)) {
            if (deps.has(name)) findings.push({status:'INFERRED',framework,path:rel,evidence:'DECLARED_DEPENDENCY'});
          }
        } catch { skip('MANIFEST_UNAVAILABLE'); gaps.add('MANIFEST_UNAVAILABLE'); }
      } catch { skip('ENTRY_UNAVAILABLE'); gaps.add('ENTRY_UNAVAILABLE'); }
    }
  }
  for (const item of inventory) {
    const name=path.posix.basename(item.path);
    const hint=/^(next|nuxt|vue|svelte|astro)\.config\./i.exec(name)?.[1].toLowerCase();
    if (hint) {
      const related=packages.find(pkg=>path.posix.dirname(pkg.path)===path.posix.dirname(item.path));
      const declared=related?.knownDependencies.includes(hint) || (hint==='svelte' && related?.knownDependencies.includes('@sveltejs/kit'));
      findings.push({status:related&&!declared?'CONFLICTING':'INFERRED',
        framework:frameworks[hint],path:item.path,evidence:'CONFIG_FILENAME',...(related?{manifest:related.path}:{})});
    }
  }
  const management=expired()?{state:'UNKNOWN',paths:[],validation:'METADATA_ONLY'}:stateMarkers(roots.split?roots.stateRoot:scope);
  expired();
  const workspace=inventory.filter(item=>workspaceFiles.test(path.posix.basename(item.path))).map(item=>item.path);
  return {schema:1,code:'DISCOVERED',coverage:gaps.size?'PARTIAL':'COMPLETE_WITHIN_SCOPE',scope:subproject??'.',
    limits:{...limits,maxDepth,maxManifestBytes:manifestLimit},usage,excluded,gaps:[...gaps],
    management:{root:roots.split?'state':'source',...management},
    structure:{status:workspace.length||packages.some(pkg=>pkg.workspace)||packages.length>1?'INFERRED':'UNKNOWN',
      workspaceFiles:workspace,manifestPaths:inventory.filter(item=>item.kind==='manifest').map(item=>item.path)},
    inventory,packages,frameworks:findings.length?findings:[{status:'UNKNOWN',evidence:'INSUFFICIENT_SIGNALS'}]};
}
