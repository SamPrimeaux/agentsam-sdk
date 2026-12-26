import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { lookupAccountApiKey, lookupServiceApiKey } from './credential-authority.js';

const principal = {
  credential_id: 'c1', account_id: 'a1', client_type: 'cli',
  subject_type: 'account', subject_id: 'a1', scopes: ['account.read'],
};
const noDb = { prepare() { throw new Error('local registry must not be read'); } };
const service = (status, body) => {
  const calls = [];
  return { calls, env: { DB: noDb, ASRUST: { async fetch(url, init) {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  } } } };
};

test('a bound auth service resolves both key kinds', async () => {
  const { env, calls } = service(200, { ok: true, principal });
  assert.deepEqual(await lookupAccountApiKey(env, 'aak_x'), {
    id: 'c1', accountId: 'a1', clientType: 'cli', scopes: ['account.read'],
  });
  assert.equal((await lookupServiceApiKey(env, 'brk_x')).subjectId, 'a1');
  assert.equal(calls[0].init.headers.authorization, 'Bearer aak_x');
});

test('a denial denies, and an outage or bad answer never falls back', async () => {
  assert.equal(await lookupAccountApiKey(service(401, {}).env, 'aak_x'), null);
  await assert.rejects(lookupAccountApiKey(service(503, {}).env, 'aak_x'), /auth_service_unavailable/);
  await assert.rejects(lookupServiceApiKey(service(200, { ok: true }).env, 'brk_x'), /auth_service_invalid_response/);
});

test('each lookup only takes its own key prefix', async () => {
  const { env, calls } = service(200, { ok: true, principal });
  assert.equal(await lookupAccountApiKey(env, 'brk_x'), null);
  assert.equal(await lookupServiceApiKey(env, 'aak_x'), null);
  assert.equal(calls.length, 0);
});

test('without a binding the local registry is used', async () => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
  assert.equal(await lookupAccountApiKey(env, 'aak_x'), null);
});

test('no other Worker module imports the SDK key lookups directly', () => {
  const dir = new URL('./', import.meta.url);
  const direct = /^import \{[^}]*\blookup(Account|Service)ApiKey\b[^}]*\} from '@inneranimalmedia\/agentsam-identity/m;
  const offenders = readdirSync(dir)
    .filter((name) => name.endsWith('.js') && name !== 'credential-authority.js')
    .filter((name) => direct.test(readFileSync(new URL(name, dir), 'utf8')));
  assert.deepEqual(offenders, []);
});
