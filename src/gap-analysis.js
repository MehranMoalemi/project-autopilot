import {mapRequirements,readInputs} from './requirement-map.js';
import {resolveRoots} from './roots.js';

const digest=/^[a-f0-9]{64}$/;
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const matches=(test,entry)=>test.kind==='test'&&test.match==='EXPLICIT_MARKER'&&
  test.path===entry.path&&test.line===entry.line&&test.sha256===entry.sha256;

function observations(project,stateDir,file,mapping) {
  const entries=new Map(),rejected=[];
  const info={status:'NOT_SUPPLIED',provenance:'PRIVATE_RECORDED_TEST_RESULTS'};
  if (file===undefined) return {entries,rejected,info};
  if (typeof file!=='string'||!/\.json$/i.test(file)) {
    return {entries,rejected,info:{...info,status:'UNSUPPORTED'}};
  }
  let artifact;
  try {
    const roots=resolveRoots(project,stateDir,{metadataOnly:true});
    if (!roots.split) return {entries,rejected,info:{...info,status:'PRIVATE_STATE_REQUIRED'}};
    artifact=readInputs(roots)({root:'state',path:file});
  } catch { return {entries,rejected,info:{...info,status:'UNAVAILABLE'}}; }
  info.sha256=artifact.sha256;
  let data;
  try { data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(artifact.bytes)); }
  catch { return {entries,rejected,info:{...info,status:'UNSUPPORTED'}}; }
  if (!object(data)||data.schema!==1||data.kind!=='REQUIREMENT_TEST_RESULTS'||typeof data.snapshotSha256!=='string'||
      !digest.test(data.snapshotSha256)||!Array.isArray(data.results)||!data.results.length||data.results.length>128) {
    return {entries,rejected,info:{...info,status:'UNSUPPORTED'}};
  }
  info.snapshotSha256=data.snapshotSha256;
  info.status=data.snapshotSha256===mapping.snapshot.sha256?'CURRENT':'STALE';
  const byId=new Map(mapping.requirements.map(item=>[item.id,item]));
  for (const [index,entry] of data.results.entries()) {
    const item=object(entry)?byId.get(entry.requirement):null;
    const test=item?.evidence.find(test=>matches(test,entry));
    let reason;
    if (info.status==='STALE') reason='STALE_SNAPSHOT';
    else if (!item?.source || item.source.sha256!==entry.specSha256 || !test) reason='UNATTRIBUTABLE_RESULT';
    else if (entry.executed!==true || entry.status==='NOT_RUN') reason='NOT_RUN';
    else if (!((entry.status==='PASS'&&entry.exitCode===0) ||
        (entry.status==='FAIL'&&Number.isSafeInteger(entry.exitCode)&&entry.exitCode>0&&entry.exitCode<=255))) {
      reason='INSUFFICIENT_RESULT';
    }
    if (reason) {
      rejected.push({index,...(item&&{requirement:item.id}),
        ...(['PASS','FAIL','NOT_RUN'].includes(entry?.status)&&{reportedStatus:entry.status}),reason});
      continue;
    }
    if (!entries.has(item.id)) entries.set(item.id,[]);
    entries.get(item.id).push({index,status:entry.status,executed:true,exitCode:entry.exitCode,test});
  }
  return {entries,rejected,info};
}

function classify(item,document,results,snapshot,review,rejected) {
  const pass=results.some(result=>result.status==='PASS');
  const fail=results.some(result=>result.status==='FAIL');
  if (item.flags.includes('CONFLICTING') || (pass&&fail)) {
    return ['CONFLICT',pass&&fail?'CONTRADICTORY_TEST_RESULTS':'CONFLICTING_CLAUSE_LABEL'];
  }
  if (review.status==='STALE' || !snapshot.complete) {
    return ['UNKNOWN',review.status==='STALE'?'STALE_SNAPSHOT':'INCOMPLETE_SNAPSHOT'];
  }
  if (item.origin!=='DECLARED'||document?.status!=='READ'||item.flags.length) return ['UNKNOWN','AMBIGUOUS_OR_INCOMPLETE_REQUIREMENT'];
  if (pass && item.evidence.some(ref=>ref.kind==='source'&&ref.match==='EXPLICIT_MARKER')) {
    return ['VERIFIED','MATCHED_EXECUTED_PASS_AND_SOURCE'];
  }
  if (item.evidence.length) return ['PARTIAL',fail?'MATCHED_TEST_FAILURE':'MATCHED_LINKS_WITHOUT_SUFFICIENT_EXECUTED_EVIDENCE'];
  if (rejected || !['CURRENT','NOT_SUPPLIED'].includes(review.status)) return ['UNKNOWN','EVIDENCE_UNAVAILABLE_OR_REJECTED'];
  return ['NOT_FOUND','NO_MATCHED_EVIDENCE_IN_SCOPE'];
}

export function analyzeGaps(project,stateDir,{evidence,...options}={}) {
  const mapping=mapRequirements(project,stateDir,{...options,fingerprint:true});
  if (mapping.code!=='MAPPING_PREVIEW') return mapping;
  const {entries,rejected,info}=observations(project,stateDir,evidence,mapping);
  const findings=mapping.requirements.map(item=>{
    const document=mapping.documents.find(doc=>doc.root===item.source?.root&&doc.path===item.source?.path);
    const results=entries.get(item.id)??[];
    const [status,reason]=classify(item,document,results,mapping.snapshot,info,
      mapping.rejectedLinks.length>0||rejected.some(entry=>entry.requirement===item.id||!entry.requirement));
    return {requirement:item.id,featureId:item.featureId,origin:item.origin,status,reason,
      ownerReview:'REQUIRED',...(item.source&&{source:item.source}),evidence:item.evidence,
      flags:item.flags,related:item.related??[],dependencyCandidates:item.dependencyCandidates,results};
  });
  return {schema:1,code:'GAP_ANALYSIS_PREVIEW',ownerReview:'REQUIRED',scope:mapping.discovery.scope,
    snapshot:mapping.snapshot,reviewEvidence:info,documents:mapping.documents,discovery:mapping.discovery,
    gaps:mapping.gaps,rejectedLinks:mapping.rejectedLinks,rejectedResults:rejected,
    coverage:mapping.coverage==='PARTIAL'||!mapping.snapshot.complete||rejected.length||!['CURRENT','NOT_SUPPLIED'].includes(info.status)
      ?'PARTIAL':'REVIEW_REQUIRED',findings};
}
