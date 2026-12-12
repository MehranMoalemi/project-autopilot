import fs from 'node:fs';
import path from 'node:path';
import {ensureSafe, START, END} from './project.js';

// This is a bounded advisory for known inherited routine patterns, not a
// Markdown interpreter, semantic authority resolver or permission to edit.
const paths = ['AGENTS.md','CLAUDE.md','AGENT_RULES.md','.agent/RECOVERY_RULES.md',
  '.agent/QUALITY_GATES.md','.agent/delivery/LEAN_DELIVERY_POLICY.md',
  '.agent/delivery/RISK_BASED_TESTING.md','.agent/delivery/COMPACT_REPORTING.md','docs/TEST_STRATEGY.md'];
const maxBytes = 128 * 1024;
const rules = [
  ['ROUTINE_MODEL_RECOMMENDATION', /(?:after\s+\*{0,2}each\s+(?:completed\s+)?task|in\s+\*{0,2}chat\*{0,2}\s+state).*(?:ECONOMICAL|HIGHER_ACCURACY)/i],
  ['BROAD_RECOVERY_READ', /(?:recovery on session restart|on (?:each |every )?(?:session )?restart).*(?:PROJECT_SPECIFICATION\.md).*(?:FEATURE_REGISTRY\.json).*(?:DEVELOPMENT_PLAN\.md)/i],
  ['ROUTINE_RECORDING_REVIEW', /(?:for each item|after each task).*update evidence\/status.*report/i],
  ['ROUTINE_REPORT_REVIEW', /(?:create|write|generate|refresh|update).*(?:report|progress summar|NEXT_TASK).*\b(?:after|for|on)\s+(?:each|every)\s+(?:task|prompt|iteration)\b/i],
  ['ROUTINE_FULL_TEST_REVIEW', /(?:run|execute).*(?:full|all|entire).*(?:test|verification|suite).*\b(?:after|for|on)\s+(?:each|every)\s+(?:task|prompt|iteration|change)\b/i],
  ['ROUTINE_NEW_TEST_REVIEW', /(?:write|add|create).*(?:test).*\b(?:after|for|on)\s+(?:each|every)\s+(?:task|prompt|iteration|change)\b/i],
];

function readBounded(root, relative) {
  const file = ensureSafe(root,relative);
  const before = fs.lstatSync(file,{throwIfNoEntry:false});
  if (!before) return null;
  if (!before.isFile() || before.nlink !== 1 || before.size > maxBytes) throw new Error('unsupported');
  const fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat=fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink!==1 || stat.dev!==before.dev || stat.ino!==before.ino || stat.size>maxBytes) throw new Error('changed');
    const bytes=Buffer.alloc(maxBytes+1);
    let count=0;
    while(count<bytes.length) {
      const n=fs.readSync(fd,bytes,count,bytes.length-count,null);
      if(!n)break;
      count+=n;
    }
    const after=fs.fstatSync(fd);
    if(count>maxBytes || count!==stat.size || after.size!==stat.size || after.mtimeMs!==stat.mtimeMs || after.ctimeMs!==stat.ctimeMs) throw new Error('changed');
    return bytes.subarray(0,count).toString('utf8');
  } finally {fs.closeSync(fd);}
}

export function policyAudit({sourceRoot,stateRoot}) {
  const findings=[], unavailable=[], inspected=[], seen=new Set();
  let truncated=false;
  for(const [name,root,files] of [['source',sourceRoot,paths],['state',stateRoot,[...paths,'.autopilot/POLICY.md']]]) {
    for(const relative of files) {
      const absolute=path.join(root,relative);
      if(seen.has(absolute))continue;
      seen.add(absolute);
      const resource=`${name}:${relative}`;
      let text;
      try {text=readBounded(root,relative);} catch {unavailable.push(resource);continue;}
      if(text===null)continue;
      inspected.push(resource);
      let fence=null, managed=false, comment=false;
      for(const [index,line] of text.split(/\r?\n/).entries()) {
        const marker=line.match(/^\s*(`{3,}|~{3,})/);
        if(marker){if(!fence)fence=marker[1][0];else if(fence===marker[1][0])fence=null;continue;}
        if(fence)continue;
        if(!comment && line.trim()===START){managed=true;continue;}
        if(!comment && line.trim()===END){managed=false;continue;}
        if(comment || line.trimStart().startsWith('<!--')){comment=!line.includes('-->');continue;}
        if(/^\s*>/.test(line))continue;
        if(line.length>4096){truncated=true;continue;}
        // Check sentences independently: a later caution must not hide an
        // earlier unconditional instruction on the same Markdown line.
        const sentences=line.split(/(?<=[.!?])\s+/).filter(sentence=>
          !/\b(?:do not|never|avoid|only when|only on request|unless|when required|if required)\b/i.test(sentence));
        for(const [category,pattern] of rules)if(sentences.some(sentence=>pattern.test(sentence))) {
          if(findings.length>=100){truncated=true;break;}
          findings.push({resource,line:index+1,category,scope:managed||relative==='.autopilot/POLICY.md'?'managed-candidate':'project-owned-review'});
        }
      }
    }
  }
  return {status:findings.length?'REVIEW_REQUIRED':(unavailable.length||truncated)?'INCOMPLETE':'NO_KNOWN_PATTERNS',inspected,unavailable,findings,truncated,
    advisory:'Heuristic review only. Preserve explicit project requirements; inspect flagged lines locally. No policy, report or Registry was changed. Scoped instructions outside this fixed list are not audited.'};
}
