import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupServiceApiKey, sha256Hex } from '../src/core/service-api-key.js';

function dbWith(row) {
  const seen = [];
  return {
    seen,
    prepare(sql) {
      return {
        bind(...args) {
          seen.push({ sql, args });
          return { async first() {
            if (/FROM code_repositories|FROM terminal_instances|FROM terminal_connections/.test(sql)) return null;
            return row;
          } };
        },
      };
    },
  };
}

const NOW = 1_800_000_000;
const active = {
  id: 'brkcred_1',
  prefix: 'brk_',
  account_id: 'au_1',
  authority_type: 'service',
  client_type: 'integration',
  subject_type: 'account',
  subject_id: 'au_1',
  scopes_json: '["models.list","health.diagnostics.read"]',
  expires_at_unix: NOW + 3600,
  revoked_at_unix: null,
};

test('resolves active brk service credentials by hash and returns account-bound scopes', async () => {
  const db = dbWith(active);
  const result = await lookupServiceApiKey(db, 'brk_secret', { nowUnix: NOW });
  assert.deepEqual(result, {
    id: 'brkcred_1',
    accountId: 'au_1',
    clientType: 'integration',
    subjectType: 'account',
    subjectId: 'au_1',
    scopes: ['models.list', 'health.diagnostics.read'],
  });
  assert.equal(db.seen[0].args[0], await sha256Hex('brk_secret'));
  assert.notEqual(db.seen[0].args[0], 'brk_secret');
});

test('rejects wrong prefix, revoked, expired, account-authority, and unknown credentials', async () => {
  assert.equal(await lookupServiceApiKey(dbWith(active), 'aak_secret', { nowUnix: NOW }), null);
  for (const row of [
    { ...active, revoked_at_unix: NOW - 1 },
    { ...active, expires_at_unix: NOW },
    { ...active, authority_type: 'delegated' },
    null,
  ]) assert.equal(await lookupServiceApiKey(dbWith(row), 'brk_secret', { nowUnix: NOW }), null);
});

test('rejects malformed, wildcard, and non-account-bound service credentials', async () => {
  for (const row of [
    { ...active, scopes_json: '{bad' },
    { ...active, scopes_json: '["*"]' },
    { ...active, scopes_json: '[]' },
    { ...active, subject_type: 'repo', subject_id: 'repo_1' },
    { ...active, subject_id: 'au_other' },
  ]) assert.equal(await lookupServiceApiKey(dbWith(row), 'brk_secret', { nowUnix: NOW }), null);
});
