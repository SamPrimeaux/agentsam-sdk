import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSdkContextRequest } from './sdk-context.js';

function dbFixture({ credential = null, account = null } = {}) {
  const updates = [];
  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              if (sql.includes('FROM agentsam_api_credentials')) return credential;
              if (sql.includes('FROM accounts')) return account;
              return null;
            },
            async run() {
              updates.push({ sql, values });
              return { success: true };
            },
          };
        },
      };
    },
  };
  return { DB: db, updates };
}

function request(authorization = '') {
  return new Request('https://agentsam.example.test/api/sdk/context', {
    headers: authorization ? { authorization } : {},
  });
}

test('native Local Studio session resolves canonical account identity, not auth user id', async () => {
  const env = dbFixture({
    account: { id: 'acct_main', display_name: 'AgentSam Account', email: 'sam@example.test', status: 'active' },
  });
  const response = await handleSdkContextRequest(request('Bearer native-session'), env, {
    resolveSessionUser: async () => ({ id: 'auth_user_1', email: 'sam@example.test', display_name: 'Sam' }),
    resolveAccountIdForUser: async (_db, userId) => {
      assert.equal(userId, 'auth_user_1');
      return 'acct_main';
    },
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.auth_type, 'local_studio_session');
  assert.equal(body.user_id, 'auth_user_1');
  assert.equal(body.account_id, 'acct_main');
  assert.equal(body.owner_account_id, 'acct_main');
  assert.deepEqual(body.tokenPermissions, ['*']);
});

test('account API key resolves its account and only its granted capabilities', async () => {
  const key = 'aak_context_fixture';
  const env = dbFixture({
    credential: {
      id: 'aak_row_1',
      account_id: 'acct_main',
      prefix: 'aak_context',
      authority_type: 'delegated',
      client_type: 'cli',
      subject_type: 'account',
      subject_id: 'acct_main',
      scopes_json: '["terminal.read","repository.read"]',
      expires_at_unix: null,
      revoked_at_unix: null,
    },
    account: { id: 'acct_main', display_name: 'AgentSam Account', email: 'sam@example.test', status: 'active' },
  });
  const response = await handleSdkContextRequest(request('Bearer ' + key), env, {
    resolveSessionUser: async () => null,
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.auth_type, 'api_key');
  assert.equal(body.account_id, 'acct_main');
  assert.deepEqual(body.tokenPermissions, ['terminal.read', 'repository.read']);
  assert.equal(body.credential.id, 'aak_row_1');
  assert.equal(env.updates.length, 1);
});

test('service credentials are not promoted to interactive account identity', async () => {
  const env = dbFixture();
  const response = await handleSdkContextRequest(request('Bearer brk_service_fixture'), env, {
    resolveSessionUser: async () => null,
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'service_credential_is_not_account_identity');
});

test('missing or invalid account credentials are rejected', async () => {
  const env = dbFixture();
  const response = await handleSdkContextRequest(request('Bearer aak_missing_fixture'), env, {
    resolveSessionUser: async () => null,
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'invalid_account_credential');
});
