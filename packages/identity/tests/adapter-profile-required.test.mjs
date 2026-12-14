import assert from 'node:assert/strict';
import test from 'node:test';
import { handleIdentityWorkerRequest } from '../src/server/worker-router.js';

const call = (env, options) => handleIdentityWorkerRequest(new Request('https://example.test/api/auth/me'), env, options);
const base = { identity: {} };

test('no implicit adapter: a deployment must select one', async () => {
  await assert.rejects(call({ DB: {} }, base), (e) => e.code === 'AUTH_ADAPTER_PROFILE_REQUIRED');
});

test('unknown profile fails closed', async () => {
  await assert.rejects(call({ DB: {}, IDENTITY_ADAPTER_PROFILE: 'mystery' }, base), (e) => e.code === 'AUTH_ADAPTER_PROFILE_UNKNOWN');
});

test('explicit portable-d1 and iam-compat profiles are accepted past adapter selection', async () => {
  for (const identityProfile of ['portable-d1', 'iam-compat']) {
    await assert.rejects(call({ DB: { prepare() { throw new Error('db_touched'); } } }, { ...base, identityProfile }),
      (e) => e.code !== 'AUTH_ADAPTER_PROFILE_REQUIRED' && e.code !== 'AUTH_ADAPTER_PROFILE_UNKNOWN');
  }
});
