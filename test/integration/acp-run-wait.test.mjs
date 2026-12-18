import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForRun } from '../../src/acp/wait.js';
import { EXECUTION_TIMEOUTS } from '../../packages/runtime-protocol/src/timeouts.js';

const fake = (statuses) => { let i = 0; return { getRun: async () => ({ status: statuses[Math.min(i++, statuses.length - 1)] }), receipt: async (id) => ({ id }) }; };

test('waitForRun polls until a terminal status and returns the receipt', async () => {
  const r = await waitForRun(fake(['running', 'running', 'completed']), 'r1', { intervalMs: 1 });
  assert.equal(r.status, 'completed');
  assert.deepEqual(r.receipt, { id: 'r1' });
});

test('waitForRun times out and honours abort', async () => {
  await assert.rejects(waitForRun(fake(['running']), 'r1', { maxAttempts: 2, intervalMs: 1 }), /sam_run_wait_timeout/);
  const ac = new AbortController(); ac.abort();
  await assert.rejects(waitForRun(fake(['running']), 'r1', { signal: ac.signal }), /sam_run_wait_cancelled/);
});

test('defaults come from runtime-protocol EXECUTION_TIMEOUTS', () => {
  assert.ok(EXECUTION_TIMEOUTS.runWaitAttempts > 1 && EXECUTION_TIMEOUTS.runWaitIntervalMs > 0);
});
