import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { EXECUTION_TIMEOUTS as policy, boundedTimeoutMs, mcpToolTimeoutMs } from '../src/timeouts.js';

test('tool deadlines include the execution budget and response grace, while control calls stay short', () => {
  assert.equal(policy.connectMs, 15000);
  assert.equal(policy.teardownMs, 3000);
  assert.equal(boundedTimeoutMs(undefined), 1800000);
  assert.equal(boundedTimeoutMs(3600000), 3600000);
  assert.equal(boundedTimeoutMs(99999999), 7200000);
  assert.equal(boundedTimeoutMs(true), 1800000);
  assert.equal(mcpToolTimeoutMs(undefined, 3600000), 3660000);
  assert.equal(mcpToolTimeoutMs(undefined, 7200000), 7260000);
  assert.equal(mcpToolTimeoutMs(3000, 3600000), 3000);
  assert.equal(mcpToolTimeoutMs(99999999, 7200000), 7260000);
  assert.equal(policy.workflowStepMs, 1800000);
  assert.ok((policy.runWaitAttempts - 1) * policy.runWaitIntervalMs > policy.maxExecutionMs);
});

test('published terminal schema, Python native and Go daemon match SDK execution budgets', () => {
  const root = new URL('../../../', import.meta.url);
  const read = name => readFileSync(new URL(name, root), 'utf8');
  const schema = JSON.parse(read('protocol/capabilities/terminal-exec-input.schema.json'));
  assert.equal(schema.properties.timeout_ms.default, policy.commandMs);
  assert.equal(schema.properties.timeout_ms.maximum, policy.maxExecutionMs);
  const go = read('apps/agentsam-go-worker/runtime/internal/execapi/exec.go');
  const python = read('python/agentsam_sdk/runtime/native.py');
  for (const [source, expression, expected] of [
    [go, /defaultTimeoutMS\s*=\s*([\d_]+)/, policy.commandMs],
    [go, /maxTimeoutMS\s*=\s*([\d_]+)/, policy.maxExecutionMs],
    [python, /DEFAULT_TIMEOUT_MS\s*=\s*([\d_]+)/, policy.commandMs],
    [python, /MAX_TIMEOUT_MS\s*=\s*([\d_]+)/, policy.maxExecutionMs],
  ]) assert.equal(Number(source.match(expression)?.[1]?.replaceAll('_','')), expected);
});
