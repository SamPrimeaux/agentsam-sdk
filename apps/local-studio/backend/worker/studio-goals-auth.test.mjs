import assert from 'node:assert/strict';
import test from 'node:test';
import { accountCredentialAllowsTool, resolveStudioAccountCredential, resolveStudioGoalsCliAccount } from './studio-goals-auth.js';

const KEY = 'aak_' + '0'.repeat(48);
const KEY_HASH = Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(KEY))),
  (byte) => byte.toString(16).padStart(2, '0'),
).join('');

const request = (token = KEY) => new Request('https://agentsam.inneranimalmedia.com/api/agent-control/v1/runs', {
  headers: { authorization: `Bearer ${token}` },
});

const keyRow = (overrides = {}) => ({
  account_id: 'account_fixture',
  prefix: 'aak_fixture…',
  authority_type: 'delegated',
  client_type: 'cli',
  subject_type: 'account',
  subject_id: 'account_fixture',
  scopes_json: JSON.stringify(['agentsam:context', 'models:invoke']),
  expires_at_unix: null,
  revoked_at_unix: null,
  ...overrides,
});

function fixture({ row = keyRow(), activeAccount = true } = {}) {
  const queries = [];
  return {
    queries,
    DB: {
      prepare(sql) {
        queries.push(sql);
        return {
          bind(value) {
            return {
              async first() {
                if (/agentsam_api_credentials/.test(sql)) return value === KEY_HASH ? row : null;
                if (/SELECT id FROM accounts/.test(sql)) return activeAccount ? { id: value } : null;
                if (/SELECT capability_key FROM agentsam_capabilities/.test(sql)) return value === "cloudflare.api.search" ? {capability_key:value} : null;
                throw new Error(`unexpected SQL: ${sql}`);
              },
            };
          },
        };
      },
    },
  };
}

test('scoped Local Studio account API keys can control AgentSam runs', async () => {
  const env = fixture();
  assert.equal(await resolveStudioGoalsCliAccount(request(), env), 'account_fixture');
});

test('API keys without both context and model invocation grants are rejected', async () => {
  for (const scopes of [
    ['agentsam:context'],
    ['models:invoke'],
    ['account:read', 'terminal:exec:local'],
  ]) {
    const env = fixture({ row: keyRow({ scopes_json: JSON.stringify(scopes) }) });
    assert.equal(await resolveStudioGoalsCliAccount(request(), env), null);
  }
});

test('revoked, expired, service and unknown API keys are rejected', async () => {
  for (const overrides of [
    { revoked_at_unix: 1 },
    { expires_at_unix: 1 },
    { authority_type: 'service' },
  ]) {
    assert.equal(
      await resolveStudioGoalsCliAccount(request(), fixture({ row: keyRow(overrides) })),
      null,
    );
  }
  assert.equal(await resolveStudioGoalsCliAccount(request('aak_' + '1'.repeat(48)), fixture()), null);
});

test('inactive Local Studio accounts remain denied', async () => {
  assert.equal(
    await resolveStudioGoalsCliAccount(request(), fixture({ activeAccount: false })),
    null,
  );
});

test('platform IAM bearer tokens are not introspected, even when a legacy issuer is configured', async () => {
  const env = fixture();
  env.IAM_OAUTH_ISSUER = 'https://inneranimalmedia.com';
  env.queries.length = 0;
  assert.equal(await resolveStudioGoalsCliAccount(request('iam_access_token'), env), null);
  assert.deepEqual(env.queries, []);
});

test('canonical key permissions and domain grants match the legacy invocation contract', async () => {
  for (const scopes of [['account.read','models.invoke'], ['account.*','models.*'], ['*']]) {
    assert.equal(await resolveStudioGoalsCliAccount(request(), fixture({ row: keyRow({ scopes_json: JSON.stringify(scopes) }) })), 'account_fixture');
  }
});

test('inventory accepts a read-only key but invocation does not', async () => {
  const env = fixture({ row: keyRow({ scopes_json: JSON.stringify(['account.read','models.list']) }) });
  assert.equal(await resolveStudioGoalsCliAccount(request(), env, { requiredScope: 'models.list' }), 'account_fixture');
  assert.equal(await resolveStudioGoalsCliAccount(request(), env), null);
});

test('invocation does not authorize model visibility mutation', async () => {
  for (const scopes of [['account.read','models.invoke'], ['agentsam:context','models:invoke']]) {
    const env = fixture({ row: keyRow({ scopes_json: JSON.stringify(scopes) }) });
    assert.equal(await resolveStudioGoalsCliAccount(request(), env, { requiredScope: 'models.visibility.write' }), null);
  }
  const env = fixture({ row: keyRow({ scopes_json: JSON.stringify(['account.read','models.visibility.write']) }) });
  assert.equal(await resolveStudioGoalsCliAccount(request(), env, { requiredScope: 'models.visibility.write' }), 'account_fixture');
});

test('account key authorizes only an active capability belonging to its account', async () => {
  const env = fixture({row:keyRow({scopes_json:JSON.stringify(['cloudflare.api.search'])})});
  const credential = await resolveStudioAccountCredential(request(), env);
  assert.equal(credential.accountId, 'account_fixture');
  assert.equal(await accountCredentialAllowsTool(env.DB, credential, {capability_key:'cloudflare.api.search'}), true);
  assert.equal(await accountCredentialAllowsTool(env.DB, credential, {capability_key:'cloudflare.api.execute'}), false);
  assert.equal(await accountCredentialAllowsTool(env.DB, credential, {capability_key:'cloudflare.api.search',account_id:'other'}), false);
  assert.equal(await accountCredentialAllowsTool(env.DB, {...credential,scopes:['*']}, {capability_key:'cloudflare.api.execute'}), false);
  assert.equal(await accountCredentialAllowsTool(env.DB, credential, {}), false);
});
