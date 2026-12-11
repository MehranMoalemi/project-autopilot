import fs from 'node:fs';
import {ensureSafe,sha} from './project.js';

const featurePath=/^docs\/(?:features\/)?FEATURE_REGISTRY\.json$/;
const checkpointPath='.agent/state.json';
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const complete=['complete','undone'];
const archives=/^(?:task|registry-add)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;
const parse=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));

function checkedImage(value,hash) {
  if(typeof value!=='string'||!digest(hash)) throw new Error();
  const bytes=Buffer.from(value,'base64');
  if(bytes.toString('base64')!==value||sha(bytes)!==hash)throw new Error();
}

function transaction(root,record,task) {
  if(record.schema!==1||record.root!==root||![...complete,'pending'].includes(record.status))throw new Error();
  const files=task?record.files:[record];
  if(!Array.isArray(files)||!files.length||files.length>(task?2:1)||
      !files.some(row=>featurePath.test(row?.path??''))||new Set(files.map(row=>row?.path)).size!==files.length)throw new Error();
  for(const row of files) {
    if(!featurePath.test(row.path)&&(!task||row.path!==checkpointPath))throw new Error();
    checkedImage(row.before,row.beforeHash);
    if(!digest(row.afterHash))throw new Error();
    if(task)checkedImage(row.after,row.afterHash);
  }
  if(!task&&record.plan!==undefined) {
    const plan=record.plan;
    if(!plan||![plan.sha256,plan.approvalSha256,plan.checkpointHash].every(digest)||
        !Array.isArray(plan.addedIds)||!plan.addedIds.length||plan.addedIds.length>128||
        new Set(plan.addedIds).size!==plan.addedIds.length||
        !plan.addedIds.every(id=>typeof id==='string'&&/^[-\w]{1,120}$/.test(id)))throw new Error();
  }
  return files;
}

export function inspectResumeRecovery(root,read,{block,review}) {
  function json(relative) {
    const bytes=read(relative);
    if(bytes===null)return null;
    const value=parse(bytes);
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();
    return value;
  }
  const present=relative=>Boolean(fs.lstatSync(ensureSafe(root,relative),{throwIfNoEntry:false}));
  if(['.autopilot/.update.lock','.autopilot/.update.lock.handoff'].some(present)) {
    block('An operation lock or handoff receipt exists','Inspect lock ownership; preserve all files');
  }
  const edges=new Map(),claims=[];
  function record(relative,task,archived=false) {
    const data=json(relative);
    if(!data) {if(archived)throw new Error();return;}
    const rows=transaction(root,data,task);
    if(archived&&data.status==='pending')throw new Error();
    if(data.status==='pending') {
      const exact=rows.every(row=>{
        const bytes=read(row.path);
        return bytes&&[row.beforeHash,row.afterHash].includes(sha(bytes));
      });
      block(exact?(task?'Pending task transition':'Pending Registry addition'):'Pending recovery conflicts with current file bytes',
        task?'Inspect task undo --dry-run; preserve Registry and checkpoint':'Inspect registry undo --dry-run before any approved recovery');
    }
    for(const row of rows) {
      if(data.status==='complete') {
        const prior=edges.get(row.path)??[];
        prior.push([row.beforeHash,row.afterHash]);
        edges.set(row.path,prior);
      }
      if(!archived&&data.status!=='pending')claims.push([row.path,data.status==='complete'?row.afterHash:row.beforeHash]);
    }
  }
  record('.autopilot/backups/task-transition.json',true);
  record('.autopilot/backups/registry-add.json',false);
  const mismatches=claims.filter(([relative,expected])=>{
    const current=read(relative);
    return !current||sha(current)!==expected;
  });
  if(mismatches.length) {
    const dir=fs.opendirSync(ensureSafe(root,'.autopilot/backups'));
    const names=[];
    try {
      let count=0;
      for(let entry=dir.readSync();entry;entry=dir.readSync()) {
        if(++count>128)throw new Error();
        if(archives.test(entry.name))names.push(entry.name);
      }
    } finally {dir.closeSync();}
    for(const name of names.sort())record(`.autopilot/backups/${name}`,name.startsWith('task-'),true);
    for(const [relative,expected] of mismatches) {
      const current=read(relative),currentHash=current&&sha(current);
      const reached=new Set([expected]);
      for(const hash of reached) {
        for(const [before,after] of edges.get(relative)??[]) if(before===hash)reached.add(after);
      }
      if(!reached.has(currentHash))review('Current bytes do not match the recorded recovery chain','Review changes and preserve both the current files and backups');
    }
  }
  const upgrade=json('.autopilot/upgrade/current.json');
  if(upgrade) {
    if(upgrade.schemaVersion!==1)throw new Error();
    checkedImage(upgrade.manifestBefore,upgrade.manifestBeforeHash);
    checkedImage(upgrade.lockBefore,upgrade.lockBeforeHash);
    if(upgrade.phase!=='complete')block('Incomplete or failed npm upgrade','Inspect upgrade recovery separately');
  }
  const install=json('.autopilot/install.json');
  if(install&&install.schemaVersion!==1)throw new Error();
  if(install?.lastOperation) {
    if(typeof install.lastOperation!=='string'||!/^\.autopilot\/backups\/[^/]+\/operation\.json$/.test(install.lastOperation))throw new Error();
    const operation=json(install.lastOperation);
    if(!operation||!Array.isArray(operation.changed)||operation.changed.length>128)throw new Error();
    for(const entry of operation.changed) {
      if(typeof entry.path!=='string'||entry.path.split(/[\\/]/).some(part=>['.','..',''].includes(part))||entry.path.includes(':')||
          !digest(entry.afterHash)||typeof entry.beforeExists!=='boolean')throw new Error();
      if(entry.beforeExists)checkedImage(entry.beforeBase64,entry.beforeHash);
      else if(entry.beforeBase64!==null||entry.beforeHash!==null)throw new Error();
      const current=read(entry.path);
      if(!operation.rolledBackAt&&entry.path!=='AGENTS.md'&&(!current||sha(current)!==entry.afterHash)) {
        if(featurePath.test(entry.path)&&current&&claims.some(([relative])=>relative===entry.path))continue;
        review('Managed files differ from recorded update','Run doctor and inspect rollback --dry-run; preserve user changes');
      }
    }
  }
  if(['docs/visual-report.stage','docs/visual-report.backup'].some(present)) {
    block('Interrupted default report replacement','Validate report ownership and backups before manual recovery');
  }
}
