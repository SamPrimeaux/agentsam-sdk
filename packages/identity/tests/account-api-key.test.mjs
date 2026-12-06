import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupAccountApiKey, sha256Hex } from '../src/core/account-api-key.js';

function dbWith(row) {
  const seen = [];
  return { seen, prepare(sql) { return { bind(...args) { seen.push({ sql, args }); return { async first() { return row; } }; } }; } };
}
const NOW = 1_800_000_000;

test('resolves an active account key by its sha256 hash, never the raw key', async () => {
  const db = dbWith({ id: 'cred_1', account_id: 'au_1', prefix: 'aak_abc…', authority_type: 'delegated', client_type: 'cli', subject_type: 'account', subject_id: 'au_1', scopes_json: '["a.read"]', expires_at_unix: null, revoked_at_unix: null });
  const found = await lookupAccountApiKey(db, 'aak_secret', { nowUnix: NOW });
  assert.deepEqual(found, { id: 'cred_1', accountId: 'au_1', clientType: 'cli', scopes: ['a.read'] });
  assert.equal(db.seen[0].args[0], await sha256Hex('aak_secret'));
  assert.notEqual(db.seen[0].args[0], 'aak_secret');
});

test('revoked, expired, service and unknown keys resolve to nothing', async () => {
  const base = { id: 'cred_1', account_id: 'au_1', prefix: 'aak_abc…', authority_type: 'delegated', client_type: 'cli', subject_type: 'account', subject_id: 'au_1', scopes_json: '[]', expires_at_unix: null, revoked_at_unix: null };
  for (const row of [
    { ...base, revoked_at_unix: NOW - 1 },
    { ...base, expires_at_unix: NOW - 1 },
    { ...base, authority_type: 'service' },
    { ...base, subject_type: 'connection', subject_id: 'conn_1' },
    { ...base, subject_id: 'au_other' },
    null,
  ]) assert.equal(await lookupAccountApiKey(dbWith(row), 'aak_x', { nowUnix: NOW }), null);
  assert.equal(await lookupAccountApiKey(dbWith(base), '', { nowUnix: NOW }), null);
});

test('malformed scopes grant nothing instead of failing the lookup', async () => {
  const found = await lookupAccountApiKey(dbWith({ id: 'cred_1', account_id: 'au_1', prefix: 'aak_abc…', authority_type: 'delegated', client_type: 'cli', subject_type: 'account', subject_id: 'au_1', scopes_json: '{oops', expires_at_unix: 0, revoked_at_unix: null }), 'aak_x', { nowUnix: NOW });
  assert.deepEqual(found, { id: 'cred_1', accountId: 'au_1', clientType: 'cli', scopes: [] });
});
