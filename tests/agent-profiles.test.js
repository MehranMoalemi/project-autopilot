import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {END, sha, START} from '../src/project.js';

const cli = fileURLToPath(new URL('../bin/autopilot.js', import.meta.url));

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agent profile '));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const source = path.join(base, 'source');
  const state = path.join(base, 'private state');
  fs.mkdirSync(source);
  fs.mkdirSync(state, {mode:0o700});
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {cwd:source, encoding:'utf8'});
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const snapshot = (includeDirectoryTimes = true) => fs.readdirSync(base, {recursive:true}).sort().map(rel => {
    const file = path.join(base, rel);
    const info = fs.statSync(file);
    return [rel, info.isFile() ? [info.mtimeMs, sha(fs.readFileSync(file))] : includeDirectoryTimes ? info.mtimeMs : null];
  });
  return {source, state, run, ok, snapshot};
}

for (const [agent, label] of [['codex', 'Codex'], ['claude', 'Claude']]) {
  test(`fresh init supports an explicit read-only ${label} profile`, t => {
    const f = fixture(t);
    f.ok('init');
    const before = f.snapshot();
    const policy = fs.readFileSync(path.join(f.source, '.autopilot', 'POLICY.md'), 'utf8');
    assert.match(policy, /Skip timestamp-only and formatting-only rewrites/);
    assert.match(policy, /Reuse an existing report for that event/);
    assert.match(policy, /Formal PR, release and publication boundaries/);
    const output = f.ok('prompt', '--agent', agent);
    assert.ok(output.startsWith(`# ${label} agent profile`));
    for (const reference of ['.autopilot/POLICY.md', 'Follow the managed risk policy', 'resume-plan', 'context-plan', 'verification-plan', '--execute --trust-checkout', 'UNAVAILABLE']) {
      assert.ok(output.includes(reference), reference);
    }
    assert.equal(f.ok('prompt', '--agent', agent, '--dry-run'), output);
    assert.deepEqual(f.snapshot(), before);
    assert.ok(!fs.existsSync(path.join(f.source, 'CLAUDE.md')));
  });
}

test('adoption and repeated updates preserve user rules, generic intake and switchable profiles', t => {
  const f = fixture(t);
  const agents = path.join(f.source, 'AGENTS.md');
  const claude = path.join(f.source, 'CLAUDE.md');
  const custom = 'Custom MVP-first rules\r\n\r\n';
  fs.writeFileSync(agents, custom);
  fs.writeFileSync(claude, custom);
  const intake = f.ok('prompt');
  f.ok('adopt');
  const installed = fs.readFileSync(agents, 'utf8');
  const previousBridge = `${START}\nPrevious managed bridge\n${END}`;
  fs.writeFileSync(agents, installed.slice(0, installed.indexOf(START)) + previousBridge + '\n');
  const policyPath = path.join(f.source, '.autopilot', 'POLICY.md');
  const installedPolicy = fs.readFileSync(policyPath);
  const previousPolicy = 'Previous managed policy\n';
  fs.writeFileSync(policyPath, previousPolicy);
  const manifestPath = path.join(f.source, '.autopilot', 'install.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.managed['AGENTS.md'] = sha(previousBridge);
  manifest.managed['.autopilot/POLICY.md'] = sha(previousPolicy);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const beforePreview = f.snapshot();
  // Same version and valid old hashes do not establish current policy freshness.
  const doctor=f.run('doctor','--json');
  const health=JSON.parse(doctor.stdout);
  assert.equal(health.status,'WARN');
  assert.equal(health.installedVersion,health.cliVersion);
  assert.ok(health.issues.some(issue=>issue.includes('Managed template differs from current CLI: AGENTS.md')));
  assert.ok(health.issues.some(issue=>issue.includes('Managed template differs from current CLI: .autopilot/POLICY.md')));
  assert.match(f.run('prompt','--agent','codex').stderr,/installed managed policy differs/);
  f.ok('update', '--dry-run');
  assert.deepEqual(f.snapshot(), beforePreview);
  f.ok('update');
  assert.equal(fs.readFileSync(agents, 'utf8'), installed);
  assert.deepEqual(fs.readFileSync(policyPath), installedPolicy);
  // This legacy fixture has no registries; check the managed issues, not schema warnings.
  assert.ok(!JSON.parse(f.ok('doctor','--json')).issues.some(issue=>issue.includes('Managed template differs')));
  const before = f.snapshot(false);
  assert.match(f.ok('prompt', '--agent', 'codex'), /^# Codex/);
  assert.match(f.ok('prompt', '--agent', 'claude'), /^# Claude/);
  f.ok('update');
  f.ok('update');
  assert.deepEqual(f.snapshot(false), before);
  assert.equal(f.ok('prompt'), intake);
  assert.ok(fs.readFileSync(agents, 'utf8').startsWith(custom));
  assert.equal(fs.readFileSync(agents, 'utf8').split(START).length, 2);
  assert.equal(fs.readFileSync(claude, 'utf8'), custom);
  assert.notEqual(f.run('prompt', '--agent', 'auto').status, 0);
  assert.notEqual(f.run('update', '--agent', 'claude').status, 0);
  assert.notEqual(f.run('prompt', '--agent', 'codex', '--agent', 'claude').status, 0);
});

test('split-root profiles preserve both roots and existing mandatory context budgets', t => {
  const f = fixture(t);
  const roots = ['--state-dir', f.state];
  f.ok('init', ...roots);
  for (const [root, file] of [[f.source, 'src/AGENTS.md'], [f.state, 'notes/CLAUDE.md']]) {
    fs.mkdirSync(path.join(root, path.dirname(file)));
    fs.writeFileSync(path.join(root, file), 'private fixture instruction');
    fs.writeFileSync(path.join(root, path.dirname(file), 'reference.md'), 'reference');
  }
  fs.writeFileSync(path.join(f.state, 'docs/FEATURE_REGISTRY.json'), JSON.stringify({features:[
    {id:'F-001', title:'Synthetic', status:'NOT_STARTED', source_refs:['src/reference.md', {root:'state', path:'notes/reference.md'}]},
  ]}));
  const before = f.snapshot();
  const output = f.ok('prompt', '--agent', 'claude', '--project', f.source, ...roots);
  assert.match(fs.readFileSync(path.join(f.state, 'AGENTS.md'), 'utf8'), /relative to the project state root/);
  assert.ok(!output.includes(f.state) && !output.includes('private fixture instruction'));
  const context = JSON.parse(f.ok('context-plan', '--task-id', 'F-001', '--max-files', '1', '--json', ...roots));
  assert.equal(context.ready, false);
  for (const resource of ['source:src/AGENTS.md', 'state:notes/CLAUDE.md', 'state:.autopilot/POLICY.md']) {
    assert.ok(context.required.some(entry => entry.resource === resource && entry.classification === 'policy'), resource);
  }
  assert.deepEqual(f.snapshot(), before);
  assert.ok(!fs.existsSync(path.join(f.source, '.autopilot')));
});

test('profile refuses missing policy and ambiguous bridge without leaking private data', t => {
  const f = fixture(t);
  const args = ['prompt', '--agent', 'claude', '--state-dir', f.state];
  const assertBlocked = () => {
    const before = f.snapshot();
    const result = f.run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Agent profile.*review/i);
    assert.ok(!result.stderr.includes(f.state) && !result.stderr.includes('sensitive fixture'));
    assert.deepEqual(f.snapshot(), before);
  };
  assertBlocked();
  f.ok('init', '--state-dir', f.state);
  const agents = path.join(f.state, 'AGENTS.md');
  const installed = fs.readFileSync(agents);
  fs.appendFileSync(agents, START + 'sensitive fixture');
  assertBlocked();
  fs.writeFileSync(agents, installed);
  const policy = path.join(f.state, '.autopilot/POLICY.md');
  const manifest = path.join(f.state, '.autopilot/install.json');
  const original = fs.readFileSync(manifest);
  fs.writeFileSync(manifest, '{sensitive fixture');
  assertBlocked();
  fs.writeFileSync(manifest, original);
  fs.appendFileSync(policy, 'sensitive fixture');
  assertBlocked();
  fs.rmSync(policy);
  assertBlocked();
  const before = f.snapshot();
  const update = f.run('update', '--dry-run', '--state-dir', f.state);
  assert.equal(update.status, 1);
  assert.match(update.stderr, /canonical policy is missing/);
  assert.deepEqual(f.snapshot(), before);
});

test('profile refuses linked policy even when its bytes match the manifest', {skip:process.platform === 'win32'}, t => {
  const f = fixture(t);
  f.ok('init', '--state-dir', f.state);
  const policy = path.join(f.state, '.autopilot/POLICY.md');
  const target = path.join(f.source, 'policy.md');
  fs.renameSync(policy, target);
  fs.symlinkSync(target, policy);
  const result = f.run('prompt', '--agent', 'codex', '--state-dir', f.state);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.ok(!result.stderr.includes(f.state));
});
