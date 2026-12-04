import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { oauthAad, sealOauthToken, unsealOauthToken } from '../src/crypto/oauth-envelope.js';
import { resolveAccountOAuthCredential } from '../src/runtime/oauth-resolver.js';

const MASTER = 'v1.dGVzdC1hY2NvdW50LW9hdXRoLXZhdWx0LW1hc3Rlci1rZXk=';
const OWNER = 'acct_alpha';
const PROVIDER = 'google_cloud';
const ACCOUNT = 'cloud-admin@example.test';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform.read-only';

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE user_oauth_tokens (
    account_id TEXT NOT NULL, oauth_owner TEXT NOT NULL, oauth_client_id TEXT NOT NULL,
    provider TEXT NOT NULL, account_identifier TEXT NOT NULL,
    access_token_encrypted TEXT NOT NULL, refresh_token_encrypted TEXT, scopes TEXT,
    expires_at INTEGER, metadata_json TEXT, is_active INTEGER DEFAULT 1,
    revoked_at INTEGER, updated_at INTEGER,
    PRIMARY KEY(account_id,oauth_owner,provider,account_identifier)
  );`);
  return db;
}

async function insertGrant(db, { accountId = OWNER, provider = `local-studio:${PROVIDER}`, accountIdentifier = ACCOUNT,
  accessToken = 'access-old', refreshToken = 'refresh-old', expiresAt = Math.floor(Date.now() / 1000) + 3600,
  owner = 'local-studio', oauthProvider = PROVIDER, clientId = 'google-client', scopes = [SCOPE] } = {}) {
  const aad = oauthAad(oauthProvider, accountId, accountIdentifier);
  const access = await sealOauthToken(MASTER, accessToken, aad);
  const refresh = refreshToken ? await sealOauthToken(MASTER, refreshToken, aad) : null;
  db.prepare(`INSERT INTO user_oauth_tokens (
    account_id,oauth_owner,oauth_client_id,provider,account_identifier,access_token_encrypted,refresh_token_encrypted,
    scopes,expires_at,metadata_json,is_active,revoked_at,updated_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,1,NULL,unixepoch())`).run(
    accountId, owner, clientId, provider, accountIdentifier, access, refresh, scopes.join(' '), expiresAt,
    JSON.stringify({ oauth_owner: owner, oauth_provider: oauthProvider, oauth_client_id: clientId }),
  );
}

function dbAdapter(db) {
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      let args = [];
      return {
        bind(...values) {
          args = values;
          return {
            async all() { return { results: statement.all(...args) }; },
            async first() { return statement.get(...args) || null; },
            async run() { const result = statement.run(...args); return { meta: { changes: Number(result.changes) } }; },
          };
        },
      };
    },
  };
}

test('resolves the exact account-owned OAuth connection and validates requested scope', async () => {
  const sqlite = database();
  await insertGrant(sqlite);
  const db = dbAdapter(sqlite);
  const result = await resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db, accountId: OWNER, provider: PROVIDER,
    connectionId: `${PROVIDER}:${ACCOUNT}`, oauthOwner: 'local-studio', scope: SCOPE,
  });
  assert.equal(result.value, 'access-old');
  assert.equal(result.accountIdentifier, ACCOUNT);
  assert.equal(result.connectionId, `${PROVIDER}:${ACCOUNT}`);
  assert.deepEqual(result.scopes, [SCOPE]);
  await assert.rejects(() => resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db, accountId: OWNER, provider: PROVIDER,
    connectionId: `${PROVIDER}:${ACCOUNT}`, oauthOwner: 'local-studio', scope: 'https://www.googleapis.com/auth/compute',
  }), { code: 'oauth_scope_not_granted' });
  assert.equal(await resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db, accountId: 'acct_other', provider: PROVIDER,
    connectionId: `${PROVIDER}:${ACCOUNT}`, oauthOwner: 'local-studio',
  }), null);
  sqlite.close();
});

test('requires explicit connection selection when an account has multiple provider identities', async () => {
  const sqlite = database();
  await insertGrant(sqlite);
  await insertGrant(sqlite, { accountIdentifier: 'second-cloud@example.test' });
  const db = dbAdapter(sqlite);
  await assert.rejects(() => resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db, accountId: OWNER, provider: PROVIDER, oauthOwner: 'local-studio',
  }), { code: 'oauth_connection_selection_required' });
  const selected = await resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db, accountId: OWNER, provider: PROVIDER,
    accountIdentifier: 'second-cloud@example.test', oauthOwner: 'local-studio',
  });
  assert.equal(selected.accountIdentifier, 'second-cloud@example.test');
  sqlite.close();
});

test('does not adopt a grant owned by another application', async () => {
  const sqlite = database();
  await insertGrant(sqlite, { owner: 'inneranimalmedia' });
  const result = await resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db: dbAdapter(sqlite), accountId: OWNER,
    provider: PROVIDER, connectionId: `${PROVIDER}:${ACCOUNT}`, oauthOwner: 'local-studio',
  });
  assert.equal(result, null);
  sqlite.close();
});

test('refreshes an expiring OAuth grant through an injected provider adapter and stores encrypted tokens', async () => {
  const sqlite = database();
  await insertGrant(sqlite, { expiresAt: Math.floor(Date.now() / 1000) + 1 });
  const db = dbAdapter(sqlite);
  let refreshInput;
  const result = await resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db, accountId: OWNER, provider: PROVIDER,
    connectionId: `${PROVIDER}:${ACCOUNT}`, oauthOwner: 'local-studio', scope: SCOPE,
    refresh: async (input) => {
      refreshInput = input;
      return { access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600, scope: SCOPE };
    },
  });
  assert.equal(refreshInput.refreshToken, 'refresh-old');
  assert.equal(result.value, 'access-new');
  const row = sqlite.prepare('SELECT * FROM user_oauth_tokens WHERE account_id=?').get(OWNER);
  const aad = oauthAad(PROVIDER, OWNER, ACCOUNT);
  assert.equal(await unsealOauthToken(MASTER, row.access_token_encrypted, aad), 'access-new');
  assert.equal(await unsealOauthToken(MASTER, row.refresh_token_encrypted, aad), 'refresh-new');
  assert.ok(row.expires_at > Math.floor(Date.now() / 1000) + 3000);
  sqlite.close();
});

test('expired grants without a refresh adapter fail with a reconnect action', async () => {
  const sqlite = database();
  await insertGrant(sqlite, { expiresAt: Math.floor(Date.now() / 1000) - 60 });
  await assert.rejects(() => resolveAccountOAuthCredential({
    env: { VAULT_MASTER_KEY: MASTER }, db: dbAdapter(sqlite), accountId: OWNER,
    provider: PROVIDER, connectionId: `${PROVIDER}:${ACCOUNT}`, oauthOwner: 'local-studio',
  }), { code: 'oauth_reconnect_required' });
  sqlite.close();
});
