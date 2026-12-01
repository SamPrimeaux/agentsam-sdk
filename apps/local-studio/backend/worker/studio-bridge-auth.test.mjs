import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { requireStudioBridgeKey } from './studio-bridge-auth.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;

function bridgeDb({ credential, capability = true, account = true } = {}) {
  const updates = [];
  return {
    updates,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (/SELECT id, account_id, prefix, authority_type/.test(sql)) return credential || null;
              if (/SELECT capability_key/.test(sql)) return capability ? { capability_key: args[0] } : null;
              if (/SELECT id FROM accounts/.test(sql)) return account ? { id: args[0] } : null;
              return null;
            },
            async run() {
              updates.push({ sql, args });
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

const NOW = Math.floor(Date.now() / 1000);

test('accepts an active account-bound brk key only with its active required capability', async () => {
  const db = bridgeDb({
    credential: {
      id: 'brkcred_1',
      prefix: 'brk_',
      account_id: 'au_1',
      authority_type: 'service',
      client_type: 'integration',
      subject_type: 'account',
      subject_id: 'au_1',
      scopes_json: '["models.list"]',
      expires_at_unix: NOW + 3600,
      revoked_at_unix: null,
    },
  });
  const result = await requireStudioBridgeKey(
    new Request('https://studio.test/api/llm/inventory', { headers: { authorization: 'Bearer brk_secret' } }),
    { DB: db },
    { requiredScope: 'models.list' },
  );
  assert.equal(result.ok, true);
  assert.equal(result.accountId, 'au_1');
  assert.equal(result.source, 'service_credential');
  assert.equal(db.updates.length, 1);
});

test('keeps static platform bridge authentication working', async () => {
  const request = new Request('https://studio.test/internal', {
    headers: { 'x-bridge-key': 'platform-secret' },
  });
  const result = await requireStudioBridgeKey(request, { AGENTSAM_BRIDGE_KEY: 'platform-secret' });
  assert.deepEqual(result, { ok: true, source: 'platform_bridge', accountId: null, scopes: [] });
});

test('does not let service keys use static-only routes', async () => {
  const result = await requireStudioBridgeKey(
    new Request('https://studio.test/internal', { headers: { authorization: 'Bearer brk_unknown' } }),
    { AGENTSAM_BRIDGE_KEY: 'platform-secret', DB: bridgeDb() },
    { allowServiceCredential: false },
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
});

test('denies service keys when the required scope or active capability is missing', async () => {
  const db = bridgeDb({ credential: {
    id: 'brkcred_1', prefix: 'brk_', account_id: 'au_1', authority_type: 'service',
    client_type: 'integration', subject_type: 'account', subject_id: 'au_1',
    scopes_json: '["models.list"]', expires_at_unix: NOW + 3600, revoked_at_unix: null,
  }});
  const request = new Request('https://studio.test/api/chat', {
    headers: { authorization: 'Bearer brk_secret' },
  });
  const noScope = await requireStudioBridgeKey(request, { DB: db }, { requiredScope: 'models.invoke' });
  assert.equal(noScope.ok, false);
  assert.equal(noScope.error, 'bridge_scope_denied');
});
