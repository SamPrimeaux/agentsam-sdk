import assert from 'node:assert/strict';
import test from 'node:test';
import { isActiveConnection, isReadyConnection, isLiveEligible } from '../src/eligibility.js';
import { normalizeRuntimeCandidate } from '../src/candidates.js';
import { selectRuntimeConnection } from '../src/client.js';

test('activity accepts boolean and numeric flags only', () => {
  assert.equal(isActiveConnection({ active: true }), true);
  assert.equal(isActiveConnection({ is_active: true }), true);
  assert.equal(isActiveConnection({ is_active: 1 }), true);
  assert.equal(isActiveConnection({ is_active: 0 }), false);
  assert.equal(isActiveConnection({}), false);
  assert.equal(isActiveConnection(null), false);
});

test('readiness denies known-bad status and health, live eligibility needs both', () => {
  assert.equal(isReadyConnection({ status: 'Offline' }), false);
  assert.equal(isReadyConnection({ instance_status: 'provisioning' }), false);
  assert.equal(isReadyConnection({ health_status: 'unreachable' }), false);
  assert.equal(isReadyConnection({ status: 'running' }), true);
  assert.equal(isLiveEligible({ is_active: 1, status: 'running' }), true);
  assert.equal(isLiveEligible({ is_active: 1, status: 'error' }), false);
  assert.equal(isLiveEligible({ is_active: 0, status: 'running' }), false);
});

test('candidate planning and live selection agree on activity; no adapter coercion', () => {
  const instance = { id: 'i1', provider: 'local', substrate: 'local', lifecycle: 'persistent' };
  const conn = { id: 'c1', instance_id: 'i1', runtime_adapter: 'agentsamd', transport: 'http', is_active: 0 };
  const inactive = normalizeRuntimeCandidate(instance, conn);
  if (inactive) assert.equal(inactive.active, false);
  assert.throws(
    () => selectRuntimeConnection({ connections: [{ ...conn, connection_id: 'c1', runtime_adapter: 'cloudflare_container' }], runtimeAdapters: { agentsamd: {} }, connectionId: 'c1', operation: 'terminal.execute' }),
    (e) => !!e.code,
  );
});
