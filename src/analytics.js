import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import {contextPlan, readContextState} from './context-plan.js';

export function addCount(total, increment) {
  return total !== null && Number.isSafeInteger(total + increment) ? total + increment : null;
}

const unavailable = reason => ({category:'UNAVAILABLE', value:null, reason});
const measured = (value, unit, source) => value === null
  ? unavailable('Counter exceeded the safe integer range')
  : {category:'MEASURED', value, unit, source};

export function measurement(operation) {
  const start = performance.now();
  let reads = 0;
  let bytes = 0;
  let invocations = 0;
  return {
    readFile(file) {
      const buffer = fs.readFileSync(file);
      reads = addCount(reads, 1);
      bytes = addCount(bytes, buffer.length);
      return buffer;
    },
    recordInvocation() {
      invocations = addCount(invocations, 1);
    },
    finish(outcome) {
      return {
        schema:1,
        operation,
        outcome,
        window:'One operation after CLI root resolution. Elapsed time ends before rendering the result.',
        metrics:{
          fileReadOperations:measured(reads, 'operations', 'Successful whole-file reads at instrumented CLI sites, repeats included'),
          bytesRead:measured(bytes, 'bytes', 'Buffer lengths returned by those reads, before decoding'),
          verificationInvocations:operation === 'verification-run'
            ? measured(invocations, 'attempts', 'Fixed check spawn attempts, including launch errors')
            : unavailable('No verification executor in this observation window'),
          elapsedMs:measured(performance.now()-start, 'ms', 'Monotonic performance clock'),
          averageBytesPerRead:reads && bytes !== null
            ? {category:'DERIVED', value:bytes/reads, unit:'bytes/operation', formula:'bytesRead / fileReadOperations'}
            : unavailable('Requires valid byte counts and at least one successful read'),
          agentReads:unavailable('External agent activity is outside the observation window'),
          tokens:unavailable('Provider token usage was not observed'),
          savings:unavailable('No comparable measured baseline or cost evidence'),
          totalDevelopmentTime:unavailable('CLI elapsed time covers a single operation'),
        },
      };
    },
  };
}

export function contextAnalytics(roots) {
  const meter = measurement('context-plan');
  try {
    const snapshot = readContextState(roots, meter.readFile);
    const plan = contextPlan(roots, {}, snapshot);
    const empty = snapshot.registry.shape !== 'unrecognized' && snapshot.registry.records.length === 0;
    return meter.finish(plan.ready ? 'READY' : empty ? 'EMPTY' : 'BLOCKED');
  } catch {
    return meter.finish('BLOCKED');
  }
}
