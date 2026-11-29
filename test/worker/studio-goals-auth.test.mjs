import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStudioGoalsCliAccount } from '../../apps/local-studio/backend/worker/studio-goals-auth.js';

function requestWithBearer(value = 'test-token') {
  return new Request('https://agentsam.inneranimalmedia.com/api/llm/inventory', {
    headers: { authorization: 'Bearer ' + value },
  });
}

function accountDb(accountId = 'acct_test') {
  return {
    prepare(sql) {
      assert.match(sql, /SELECT id FROM accounts/);
      return {
        bind(value) {
          assert.equal(value, accountId);
          return { first: async () => ({ id: accountId }) };
        },
      };
    },
  };
}

test('scoped AgentSam CLI API key resolves its active account for model inventory', async () => {
  const result = await resolveStudioGoalsCliAccount(
    requestWithBearer(),
    { DB: accountDb(), IAM_OAUTH_ISSUER: 'https://iam.example.com' },
    async (url, init) => {
      assert.equal(String(url), 'https://iam.example.com/api/sdk/context');
      assert.equal(init.headers.authorization, 'Bearer test-token');
      return new Response(JSON.stringify({
        owner_account_id: 'acct_test',
        auth_type: 'agentsam_api_key',
        tokenPermissions: ['agentsam:context', 'models:invoke'],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  );
  assert.equal(result, 'acct_test');
});

test('AgentSam CLI API key without model invocation permission is rejected', async () => {
  const result = await resolveStudioGoalsCliAccount(
    requestWithBearer(),
    { DB: accountDb(), IAM_OAUTH_ISSUER: 'https://iam.example.com' },
    async () => new Response(JSON.stringify({
      owner_account_id: 'acct_test',
      auth_type: 'agentsam_api_key',
      tokenPermissions: ['agentsam:context'],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
  assert.equal(result, null);
});
