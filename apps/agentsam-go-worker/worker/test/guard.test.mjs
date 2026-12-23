import test from 'node:test';
import assert from 'node:assert/strict';
import { goWorkerClassification, goWorkerGuard } from '../src/guard.js';

test('health stays public; other paths need the bridge key when configured', async () => {
  const env = { AGENTSAM_BRIDGE_KEY: 'bridge-secret' };
  assert.equal(goWorkerGuard(new Request('https://runtime.example/health'), env), null);
  assert.equal(goWorkerGuard(new Request('https://runtime.example/edge/health'), env), null);
  const denied = goWorkerGuard(new Request('https://runtime.example/v1/exec', { method: 'POST' }), env);
  assert.equal(denied.status, 401);
  const allowed = goWorkerGuard(new Request('https://runtime.example/v1/exec', {
    method: 'POST', headers: { 'x-bridge-key': 'bridge-secret' },
  }), env);
  assert.equal(allowed, null);
});

test('without a bridge key behavior is unchanged and classification is truthful', () => {
  assert.equal(goWorkerGuard(new Request('https://runtime.example/v1/exec'), {}), null);
  const classification = goWorkerClassification({});
  assert.equal(classification.classification, 'agentsam_go_worker');
  assert.equal(classification.exec_available, false);
  assert.equal(classification.bridge_key_configured, false);
});
