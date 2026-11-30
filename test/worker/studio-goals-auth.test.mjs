import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStudioGoalsCliAccount } from '../../apps/local-studio/backend/worker/studio-goals-auth.js';

const KEY = 'aak_' + '0'.repeat(48);
const HASH = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(KEY))), byte => byte.toString(16).padStart(2, '0')).join('');
const ACCOUNT = 'acct_test';

function requestWithBearer(value = KEY) {
  return new Request('https://agentsam.inneranimalmedia.com/api/llm/inventory', {
    headers: { authorization: 'Bearer ' + value },
  });
}

function accountDb(scopes = ['agentsam:context', 'models:invoke']) {
  return {
    prepare(sql) {
      return {
        bind(value) {
          if (sql.includes('FROM agentsam_api_credentials')) {
            assert.equal(value, HASH);
            return { first: async () => ({ account_id: ACCOUNT, authority_type: 'account', scopes_json: JSON.stringify(scopes), expires_at_unix: null, revoked_at_unix: null }) };
          }
          assert.match(sql, /SELECT id FROM accounts/);
          assert.equal(value, ACCOUNT);
          return { first: async () => ({ id: ACCOUNT }) };
        },
      };
    },
  };
}

test('scoped AgentSam CLI API key resolves its active account for model inventory', async () => {
  assert.equal(await resolveStudioGoalsCliAccount(requestWithBearer(), { DB: accountDb() }), ACCOUNT);
});

test('AgentSam CLI API key without model invocation permission is rejected', async () => {
  assert.equal(await resolveStudioGoalsCliAccount(requestWithBearer(), { DB: accountDb(['agentsam:context']) }), null);
});

test('a legacy IAM bearer cannot reach the local credential store', async () => {
  const DB = { prepare() { assert.fail('must not query credentials for a foreign bearer'); } };
  assert.equal(await resolveStudioGoalsCliAccount(requestWithBearer('legacy-token'), { DB }), null);
});
