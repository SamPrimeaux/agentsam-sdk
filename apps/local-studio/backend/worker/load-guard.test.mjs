import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoadGuard, LoadShedError } from './load-guard.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 5));

test('singleflight: 1000 concurrent same-key loads execute once', async () => {
  const guard = createLoadGuard({ maxConcurrent: 32, maxQueue: 128 });
  let executions = 0;
  const results = await Promise.all(Array.from({ length: 1000 }, () =>
    guard.singleflight('acct-1', async () => { executions += 1; await tick(); return 'registry'; })));
  assert.equal(executions, 1);
  assert.ok(results.every(result => result === 'registry'));
  assert.equal(guard.stats().inFlight, 0);
});

test('bounded concurrency sheds excess load with retryable LoadShedError', async () => {
  const guard = createLoadGuard({ maxConcurrent: 2, maxQueue: 2, queueWaitMs: 1_000, retryAfterSeconds: 3 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const running = [guard.run(() => gate), guard.run(() => gate)];
  const queued = [guard.run(async () => 'q1'), guard.run(async () => 'q2')];
  await tick();
  assert.deepEqual(guard.stats(), { running: 2, queued: 2, inFlight: 0 });
  await assert.rejects(guard.run(async () => 'shed'),
    error => error instanceof LoadShedError && error.code === 'load_shed' && error.retryAfterSeconds === 3);
  release();
  assert.deepEqual(await Promise.all(queued), ['q1', 'q2']);
  await Promise.all(running);
  assert.deepEqual(guard.stats(), { running: 0, queued: 0, inFlight: 0 });
});

test('queued waiters shed after queueWaitMs instead of waiting unbounded', async () => {
  const guard = createLoadGuard({ maxConcurrent: 1, maxQueue: 4, queueWaitMs: 20 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = guard.run(() => gate);
  await assert.rejects(guard.run(async () => 'never'), { code: 'load_shed' });
  release();
  await first;
});

test('a failed singleflight does not poison the key', async () => {
  const guard = createLoadGuard({});
  await assert.rejects(guard.singleflight('k', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await guard.singleflight('k', async () => 'ok'), 'ok');
});
