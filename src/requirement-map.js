import fs from 'node:fs';
import path from 'node:path';
import {referenceParts} from './context-plan.js';
import {discover} from './discovery.js';
import {archivePath,originalName,readPrompt} from './intake.js';
import {ensureSafe,sha} from './project.js';
import {findRegistry,metadata} from './registry.js';
import {resolveRoots} from './roots.js';

const digestPattern=/^[a-f0-9]{64}$/;
const idPattern=/^R-[a-f0-9]{32}$/;
const maxCandidates=128;
const maxReadBytes=1024*1024;
const sensitive=/(?:secret|credential|password|token|master[ _.-]*prompt)|\.(?:pem|key|p12|pfx)$/i;
const excluded=/^(?:node_modules|vendor|dist|build|coverage|generated|out|target|cache|tmp)$/i;
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const stableId=(prefix,value)=>prefix+sha(JSON.stringify(value)).slice(0,32);
const text=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const sameRef=(a,b)=>a.root===b.root&&a.path===b.path;
function reject(code) { throw new Error(code); }

function validPath(relative) {
  if (typeof relative!=='string' || relative.length>512) reject('UNSAFE_REFERENCE');
  let parts;
  try { parts=referenceParts(relative); } catch { reject('UNSAFE_REFERENCE'); }
  if (parts.some(part=>part.startsWith('.') || /^env(?:\.|$)/i.test(part) || /[\p{Cc}\p{Cf}]/u.test(part) || sensitive.test(part) || excluded.test(part)) ||
      /(?:^|\/)docs\/(?:intake|progress|visual-report)(?:\/|$)|(?:^|\/)(?:FEATURE_REGISTRY|BUG_REGISTRY)\.json$/i.test(relative)) {
    reject('UNSAFE_REFERENCE');
  }
}

export function readInputs(roots) {
  const cache=new Map();
  let used=0;
  return function read(ref,{internal=false}={}) {
    if (!object(ref) || !['source','state'].includes(ref.root)) reject('UNSAFE_REFERENCE');
    if (!internal) validPath(ref.path);
    if (ref.root==='source'&&/(?:^|\/)docs\/project-plans(?:\/|$)/i.test(ref.path)) reject('UNSAFE_REFERENCE');
    const root=ref.root==='state'?roots.stateRoot:roots.sourceRoot;
    const key=JSON.stringify([root,ref.path]);
    if (cache.has(key)) return cache.get(key);
    const file=ensureSafe(root,ref.path);
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if (!stat) reject('MISSING');
    if (!stat.isFile() || stat.nlink!==1) reject('UNSAFE_REFERENCE');
    if (stat.size>256*1024 || used+stat.size>maxReadBytes) reject('READ_LIMIT');
    const bytes=readPrompt(file,{singleLink:true,maxRead:Math.min(stat.size,maxReadBytes-used)});
    used+=bytes.length;
    const result={bytes,sha256:sha(bytes)};
    cache.set(key,result);
    return result;
  };
}

function parseClauses(body,ref,version,capacity) {
  const candidates=[];
  const issues=new Set();
  let headingLine=null, fence=null, comment=false;
  for (const [index,line] of body.split(/\r\n|\r|\n/).entries()) {
    const trimmed=line.trim();
    const delimiter=/^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (delimiter&&!comment) {
      if (!fence) fence=delimiter;
      else if (delimiter[0]===fence[0] && delimiter.length>=fence.length && trimmed===delimiter) fence=null;
      issues.add('CODE_BLOCK_EXCLUDED');
      continue;
    }
    if (fence) continue;
    if (comment || trimmed.includes('<!--')) {
      comment=!trimmed.includes('-->');
      issues.add('COMMENT_EXCLUDED');
      continue;
    }
    if (!trimmed) continue;
    if (/^#{1,6}\s/.test(trimmed)) { headingLine=index+1; continue; }
    if(candidates.length===capacity) {issues.add('CLAUSE_LIMIT');break;}
    const content=trimmed.replace(/^(?:[-*+]|\d+[.)])\s+/,'');
    const label=/^\[([A-Z][A-Z0-9]*-[A-Z0-9-]{1,39})\]\s+/.exec(content)?.[1];
    const wording=(label?content.replace(/^\[[^\]]+\]\s+/,''):content).normalize('NFKC').replace(/\s+/g,' ').trim();
    const unsupported=[...wording].some(char=>/\p{L}/u.test(char)&&!/[\p{Script=Latin}\p{Script=Arabic}]/u.test(char));
    if (unsupported) issues.add('UNSUPPORTED_LANGUAGE_SIGNAL');
    const source={...ref,sha256:version,headingLine,startLine:index+1,endLine:index+1};
    candidates.push({id:stableId('R-',[ref.root,ref.path,index+1]),origin:label?'DECLARED':'SPEC_EXCERPT',
      source,wording,label,flags:[...(!label?['AMBIGUOUS']:[]),...(unsupported?['UNSUPPORTED_LANGUAGE']:[])],evidence:[],dependencyCandidates:[]});
  }
  if (!candidates.length) issues.add('NO_CLAUSES');
  if (candidates.some(item=>item.flags.includes('AMBIGUOUS'))) issues.add('UNLABELLED_PASSAGES');
  return {candidates,issues:[...issues]};
}

function relationships(candidates) {
  for(const [index,item] of candidates.entries()) {
    const normalized=item.wording.toLowerCase();
    for(const other of candidates.slice(0,index)) {
      const previous=other.wording.toLowerCase();
      const kind=normalized===previous?'DUPLICATE'
        : item.label && item.label===other.label?'CONFLICTING'
        : Math.min(normalized.length,previous.length)>=16 && (normalized.startsWith(previous+' ') || previous.startsWith(normalized+' '))
          ?'POSSIBLE_OVERLAP':null;
      if (!kind) continue;
      for(const [a,b] of [[item,other],[other,item]]) {
        a.flags.push(kind);
        (a.related??=[]).push({id:b.id,kind});
      }
    }
  }
}

function registryRefs(roots,read,documents) {
  if (!roots.split) return {status:'NOT_INSPECTED',references:[]};
  try {
    const registry=findRegistry(roots.stateRoot,'feature',file=>{
      const relative=path.relative(roots.stateRoot,file).split(path.sep).join('/');
      return read({root:'state',path:relative},{internal:true}).bytes;
    });
    if (!registry.path || registry.shape==='unrecognized') return {status:registry.path?'UNSUPPORTED':'MISSING',references:[]};
    if (registry.records.length>512) return {status:'LIMIT',references:[]};
    const references=[];
    for (const record of registry.records) {
      if (!object(record)) continue;
      const id=metadata(record).id;
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)||sensitive.test(id)||!Array.isArray(record.source_refs)) continue;
      for (const item of documents) {
        if (record.source_refs.some(ref=>typeof ref==='string'
          ?item.root==='source'&&item.path===ref
          :object(ref)&&sameRef(ref,item))) references.push({id,document:{root:item.root,path:item.path}});
      }
    }
    return {status:'REFERENCE_ONLY',references};
  } catch { return {status:'UNAVAILABLE',references:[]}; }
}

export function mapRequirements(project,stateDir,{from,includeIntake=false,subproject,fingerprint=false,intakeOnly=false}={}) {
  try {
    if ([project,stateDir].some(value=>value&&(/^[\\/]{2}/.test(value)||value.split(/[\\/]/).includes('..')))) reject('INVALID_ROOTS');
    const roots=resolveRoots(project,stateDir,{metadataOnly:true});
    if (includeIntake&&!roots.split) reject('PRIVATE_STATE_REQUIRED');
    const read=readInputs(roots);
    let config={}, descriptorSha256=null;
    if (from!==undefined) {
      const root=from.startsWith('state:')?'state':'source';
      const relative=from.replace(/^(?:state|source):/,'');
      if (root==='state'&&!roots.split) reject('PRIVATE_STATE_REQUIRED');
      if (!relative.endsWith('.json')) reject('INVALID_MAPPING_INPUT');
      try {
        const descriptor=read({root,path:relative});
        descriptorSha256=descriptor.sha256;
        config=JSON.parse(text(descriptor.bytes));
      }
      catch { reject('INVALID_MAPPING_INPUT'); }
    }
    if (!object(config) || Object.keys(config).some(key=>!['specifications','links','dependencies'].includes(key))) reject('INVALID_MAPPING_INPUT');
    const {specifications=[],links=[],dependencies=[]}=config;
    if (![specifications,links,dependencies].every(Array.isArray)||specifications.length>8||links.length>128||dependencies.length>128) reject('INVALID_MAPPING_INPUT');
    const inventory=intakeOnly?{code:'DISCOVERED',scope:'.',coverage:'NOT_APPLICABLE',inventory:[],excluded:{},gaps:[]}
      :discover(project,stateDir,{subproject});
    if (inventory.code!=='DISCOVERED') reject(inventory.code);
    const codeFiles=new Map(inventory.inventory.filter(item=>item.bytes>0&&['source','test'].includes(item.kind))
      .map(item=>[subproject?`${subproject}/${item.path}`:item.path,item]));
    const documents=[], candidates=[], gaps=new Set();
    const inputs=specifications.map(ref=>{
      if (!object(ref)||!['source','state'].includes(ref.root)||(ref.root==='state'&&!roots.split)) reject('UNSAFE_REFERENCE');
      validPath(ref.path);
      return {root:ref.root,path:ref.path,language:ref.language,expected:ref.sha256};
    });
    if(includeIntake) inputs.push({root:'state',path:`${archivePath}/${originalName}`,internal:true,language:'en-fa'});
    for(const {root,path:relative,language,expected,internal} of inputs) {
      const ref={root,path:relative};
      const report={...ref,status:'READ',issues:[]};
      if(documents.some(item=>sameRef(item,ref))) reject('DUPLICATE_DOCUMENT_REFERENCE');
      documents.push(report);
      if (!/\.(?:md|markdown|txt)$/i.test(relative)||!['en','fa','en-fa'].includes(language)) {
        report.status='UNSUPPORTED'; continue;
      }
      try {
        const original=read(ref,{internal});
        report.sha256=original.sha256;
        if(internal) {
          const receipt=JSON.parse(text(read({root:'state',path:`${archivePath}/receipt.json`},{internal:true}).bytes));
          if (receipt?.schema!==1||receipt.sha256!==original.sha256||receipt.bytes!==original.bytes.length) reject('STALE');
        }
        if(expected!==undefined&&(!digestPattern.test(expected)||expected!==original.sha256)) reject('STALE');
        let body;
        try { body=text(original.bytes); } catch { reject('UNSUPPORTED'); }
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body)) reject('UNSUPPORTED');
        const parsed=parseClauses(body,ref,original.sha256,maxCandidates-candidates.length);
        candidates.push(...parsed.candidates);
        report.issues=parsed.issues;
        if (parsed.issues.length) report.status='INCOMPLETE';
      } catch(error) {
        report.status=['MISSING','STALE','READ_LIMIT','UNSUPPORTED'].includes(error.message)?error.message:'UNAVAILABLE';
      }
    }
    relationships(candidates);
    const conflicted=new Set(candidates.filter(item=>item.flags.includes('CONFLICTING')).map(item=>JSON.stringify([item.source.root,item.source.path])));
    for (const doc of documents) {
      if (conflicted.has(JSON.stringify([doc.root,doc.path]))) {
        doc.status='CONFLICTING';
        doc.issues.push('CONFLICTING_CLAUSE_LABEL');
      }
    }
    const byId=new Map(candidates.map(item=>[item.id,item]));
    const rejectedLinks=[];
    for (const [index,link] of links.entries()) {
      let failure='INVALID_REFERENCE';
      try {
        if(!object(link)||!idPattern.test(link.requirement)||!digestPattern.test(link.specSha256)||!digestPattern.test(link.sha256)||
           !Number.isSafeInteger(link.line)||link.line<1) reject(failure);
        validPath(link.path);
        const item=byId.get(link.requirement);
        if (item?.source?.sha256!==link.specSha256) reject('STALE_REQUIREMENT');
        if (!codeFiles.has(link.path)) reject('EVIDENCE_NOT_OBSERVED');
        failure='EVIDENCE_UNAVAILABLE';
        const evidence=read({root:'source',path:link.path});
        if (evidence.sha256!==link.sha256) reject('STALE_EVIDENCE');
        const line=text(evidence.bytes).split(/\r\n|\r|\n/)[link.line-1]?.trim();
        const marker=/^(?:\/\/|#|--|;)\s*@requirement\s+(R-[a-f0-9]{32})$/.exec(line??'');
        if (marker?.[1]!==item.id) reject('MARKER_MISMATCH');
        const result={root:'source',path:link.path,sha256:evidence.sha256,line:link.line,kind:codeFiles.get(link.path).kind,match:'EXPLICIT_MARKER'};
        if (!item.evidence.some(prior=>prior.path===result.path&&prior.line===result.line)) item.evidence.push(result);
      } catch(error) {
        rejectedLinks.push({index,reason:/^[A-Z_]+$/.test(error.message)?error.message:failure});
      }
    }
    const rejectedDependencies=[];
    for(const [index,pair] of dependencies.entries()) {
      const item=object(pair)?byId.get(pair.requirement):null;
      if (!item||!byId.has(pair.requires)||pair.requirement===pair.requires) {rejectedDependencies.push(index);continue;}
      if (!item.dependencyCandidates.includes(pair.requires)) item.dependencyCandidates.push(pair.requires);
    }
    if (!inputs.length) {
      for (const [relative,item] of codeFiles) {
        if(candidates.length===maxCandidates) {gaps.add('CANDIDATE_LIMIT');break;}
        try { validPath(relative); } catch { gaps.add('UNSAFE_OBSERVATION_PATH');continue; }
        candidates.push({id:stableId('R-',['observed',relative]),origin:'INFERRED',flags:['BEHAVIOR_UNKNOWN'],
          evidence:[{root:'source',path:relative,kind:item.kind,match:'DISCOVERY_METADATA'}],dependencyCandidates:[]});
      }
      if (!candidates.length) gaps.add('NO_CODE_OR_TEST_OBSERVATIONS');
    }
    const requirements=candidates.map(({wording,label,...item})=>({...item,flags:[...new Set(item.flags)],
      featureId:stableId('P-',item.id),status:'DRAFT',ownerReview:'REQUIRED',
      coverage:item.flags.length||item.origin==='INFERRED'?'UNCERTAIN':item.evidence.length?'MAPPED':'UNMAPPED',
      acceptanceCriteria:[item.origin==='INFERRED'?'Review the observed file to establish behavior and define a testable condition.'
        :'Confirm the cited clause and define an observable condition before accepting the proposal.']}));
    const result={schema:1,code:'MAPPING_PREVIEW',coverage:inventory.coverage==='PARTIAL'||gaps.size||documents.some(doc=>doc.status!=='READ')||rejectedLinks.length||rejectedDependencies.length
      ?'PARTIAL':'REVIEW_REQUIRED',specification:inputs.length?'DESIGNATED':'ABSENT',documents,requirements,rejectedLinks,rejectedDependencies,
      gaps:[...gaps],discovery:{scope:inventory.scope,coverage:inventory.coverage,gaps:inventory.gaps,
        ...(inventory.excluded.NESTED_CHECKOUT&&{nestedCheckouts:inventory.excluded.NESTED_CHECKOUT})},
      registry:registryRefs(roots,read,documents)};
    if (fingerprint) {
      const versions=[];
      let unpinned=0;
      for (const item of inventory.inventory) {
        if (!['source','test','configuration','manifest'].includes(item.kind)) continue;
        const relative=subproject?`${subproject}/${item.path}`:item.path;
        try { versions.push([relative,read({root:'source',path:relative}).sha256]); }
        catch { unpinned++; }
      }
      result.snapshot={sha256:sha(JSON.stringify({
        descriptorSha256,versions,inventory:{scope:inventory.scope,coverage:inventory.coverage,files:inventory.inventory,
          excluded:inventory.excluded,gaps:inventory.gaps},
        documents,requirements,rejectedLinks,rejectedDependencies,gaps:result.gaps,
      })),complete:inventory.coverage!=='PARTIAL'&&unpinned===0,unpinned};
    }
    return result;
  } catch(error) {
    const publicCodes=['INVALID_ROOTS','INVALID_SCOPE','INVALID_MAPPING_INPUT','PRIVATE_STATE_REQUIRED','UNSAFE_REFERENCE','DUPLICATE_DOCUMENT_REFERENCE'];
    return {code:publicCodes.includes(error.message)?error.message:'MAPPING_UNAVAILABLE'};
  }
}
