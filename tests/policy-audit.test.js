import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {apply, START, END} from '../src/project.js';
import {policyAudit} from '../src/policy-audit.js';

const cli=fileURLToPath(new URL('../bin/autopilot.js',import.meta.url));
function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'policy-audit-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(rel,contents)=>{const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,contents);};
  const snapshot=()=>fs.readdirSync(root,{recursive:true}).sort().map(rel=>{
    const file=path.join(root,rel), stat=fs.lstatSync(file);
    return [rel,stat.mtimeMs,stat.isFile()?fs.readFileSync(file).toString('base64'):null];
  });
  return {root,put,snapshot,run:()=>policyAudit({sourceRoot:root,stateRoot:root})};
}

test('audit identifies known legacy routines without altering or exposing instructions',t=>{
  const f=fixture(t);
  f.put('AGENTS.md',[
    'When told to continue, do not repeatedly ask. For each item: inspect → update evidence/status → report → choose next.',
    '**Recovery on session restart:** read `AGENTS.md`, `docs/PROJECT_SPECIFICATION.md`, `docs/FEATURE_REGISTRY.json`, `docs/DEVELOPMENT_PLAN.md`, linked evidence. Do not rely on chat memory alone.',
    '- After **each completed Task**, report ECONOMICAL and HIGHER_ACCURACY options. Never switch providers.',
    'Explicit weekly report and security gate remain required.',
    '```md','Write new tests after every task.','```',
    '> Run the full test suite after every task.',
    'Do not generate reports after every prompt.',
    '<!-- Write a report after every task. -->',
    'Local marker confidential-example',
  ].join('\n'));
  f.put('.agent/QUALITY_GATES.md','Run the full test suite after every task.');
  f.put('docs/progress/PROMPT_REPORTS/REPORT_001.md','Write a report after every task.');
  apply(f.root);
  const before=f.snapshot();
  const output=spawnSync(process.execPath,[cli,'policy-audit','--json'],{cwd:f.root,encoding:'utf8'});
  assert.equal(output.status,0,output.stderr);
  const result=JSON.parse(output.stdout);
  assert.equal(result.status,'REVIEW_REQUIRED');
  assert.deepEqual(result.findings.map(x=>[x.line,x.category]),[
    [1,'ROUTINE_RECORDING_REVIEW'],[2,'BROAD_RECOVERY_READ'],[3,'ROUTINE_MODEL_RECOMMENDATION'],[1,'ROUTINE_FULL_TEST_REVIEW'],
  ]);
  assert.ok(result.findings.every(x=>x.scope==='project-owned-review'));
  assert.ok(!output.stdout.includes('confidential-example'));
  assert.ok(!result.inspected.some(x=>x.includes('REPORT_001')));
  assert.deepEqual(f.snapshot(),before);
});

test('audit distinguishes old managed lines and ignores examples and modern defaults',t=>{
  const f=fixture(t);
  apply(f.root,{init:true});
  assert.equal(f.run().status,'NO_KNOWN_PATTERNS');
  f.put('AGENTS.md',`${START}\n- After **each completed Task**, report ECONOMICAL and HIGHER_ACCURACY options.\n${END}\n`);
  f.put('.autopilot/POLICY.md','In **chat** state the selected Next Task ID/title and concise ECONOMICAL and HIGHER_ACCURACY suggestions.');
  const result=f.run();
  assert.equal(result.status,'REVIEW_REQUIRED');
  assert.equal(result.findings.length,2);
  assert.ok(result.findings.every(x=>x.scope==='managed-candidate'));
});

test('audit skips oversized and linked inputs and bounds the number of findings', {skip:process.platform==='win32'},t=>{
  const f=fixture(t);
  f.put('AGENTS.md','x'.repeat(128*1024+1));
  f.put('outside.md','Write new tests after every task.');
  fs.symlinkSync(path.join(f.root,'outside.md'),path.join(f.root,'CLAUDE.md'));
  const incomplete=f.run();
  assert.equal(incomplete.status,'INCOMPLETE');
  assert.equal(incomplete.unavailable.length,2);
  f.put('AGENT_RULES.md','Write new tests after every task.\n'.repeat(150));
  const bounded=f.run();
  assert.equal(bounded.findings.length,100);
  assert.equal(bounded.truncated,true);
});
