import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {measurement, addCount} from '../src/analytics.js';

const cli = fileURLToPath(new URL('../bin/autopilot.js', import.meta.url));
const denyNetwork = 'data:text/javascript,' + encodeURIComponent(`
  import net from 'node:net';
  import dgram from 'node:dgram';
  const deny = () => { throw new Error('Unexpected network access in analytics fixture'); };
  net.Socket.prototype.connect = deny;
  dgram.createSocket = deny;
  globalThis.fetch = deny;
`);

test('analytics counts only observed content reads and leaves both roots unchanged', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics fixture '));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const state = path.join(base, 'private');
  const cwd = path.join(base, 'source');
  fs.mkdirSync(cwd);
  fs.mkdirSync(state, {mode:0o700});
  const run = (status = 0) => {
    const result = spawnSync(process.execPath, ['--import', denyNetwork, cli, 'analytics', '--json', '--state-dir', state], {cwd, encoding:'utf8'});
    assert.equal(result.status,status,result.stderr);
    return JSON.parse(result.stdout);
  };
  const empty = run();
  assert.equal(empty.outcome, 'EMPTY');
  assert.equal(empty.metrics.averageBytesPerRead.category, 'UNAVAILABLE');
  const invalid = spawnSync(process.execPath, [cli,'analytics','--project',path.join(base,'missing')], {cwd,encoding:'utf8'});
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/valid project and state roots/);
  assert.ok(!invalid.stderr.includes(base));
  const registry = JSON.stringify({features:[{id:'F-001',title:'private fixture label ☃',status:'NOT_STARTED',source_refs:['ref.md']}]});
  fs.mkdirSync(path.join(state, 'docs'));
  fs.writeFileSync(path.join(state, 'docs/FEATURE_REGISTRY.json'), registry);
  const ref = path.join(cwd, 'ref.md');
  fs.writeFileSync(ref, 'private reference text');
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'private policy');
  const snapshot = () => fs.readdirSync(base, {recursive:true}).sort().map(rel => [rel, fs.statSync(path.join(base, rel)).mtimeMs]);
  const before = snapshot();
  const result = run();
  assert.equal(result.outcome, 'READY');
  assert.equal(result.metrics.fileReadOperations.value, 1);
  assert.equal(result.metrics.bytesRead.value, Buffer.byteLength(registry));
  assert.equal(result.metrics.verificationInvocations.category, 'UNAVAILABLE');
  assert.equal(result.metrics.averageBytesPerRead.category, 'DERIVED');
  assert.ok(result.metrics.elapsedMs.value >= 0);
  assert.ok(!JSON.stringify(result).includes(base) && !JSON.stringify(result).includes('private fixture label'));
  assert.deepEqual(run().metrics.bytesRead, result.metrics.bytesRead);
  assert.deepEqual(snapshot(), before);
  fs.appendFileSync(ref, ' Larger proposed context.');
  assert.deepEqual(run().metrics.bytesRead, result.metrics.bytesRead);
  fs.writeFileSync(path.join(state, 'docs/FEATURE_REGISTRY.json'), '{');
  const malformed = run(1);
  assert.equal(malformed.outcome, 'BLOCKED');
  assert.equal(malformed.metrics.bytesRead.value, 1);
  if(process.platform !== 'win32') {
    const registryFile = path.join(state,'docs/FEATURE_REGISTRY.json');
    fs.unlinkSync(registryFile);
    fs.symlinkSync(ref,registryFile);
    assert.equal(run(1).metrics.fileReadOperations.value,0);
  }
});

test('meter counts repeat reads separately and marks overflow unavailable', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics meter '));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const file = path.join(base, 'fixture');
  fs.writeFileSync(file, 'abc');
  const meter = measurement('context-plan');
  meter.readFile(file);
  meter.readFile(file);
  assert.throws(() => meter.readFile(path.join(base,'missing')));
  const {metrics} = meter.finish('READY');
  assert.equal(metrics.fileReadOperations.value, 2);
  assert.equal(metrics.bytesRead.value, 6);
  assert.equal(addCount(Number.MAX_SAFE_INTEGER, 1), null);
  assert.equal(addCount(null, 1), null);
});
