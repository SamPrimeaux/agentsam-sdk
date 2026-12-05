import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveStudioAccountIdForUser } from './studio-session.js';
import { handleMachineAccountRoute } from './machine-pairing-routes.js';

const migration = readFileSync(
  new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url),
  'utf8',
);

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE tenants(id TEXT PRIMARY KEY);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT);
    CREATE TABLE cloud_provider_connections (
      id TEXT PRIMARY KEY,
      owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed'))
    );
  `);
  sqlite.exec(migration);
  sqlite.exec(`
    CREATE TABLE auth_users(id TEXT PRIMARY KEY, default_account_id TEXT);
    CREATE TABLE account_memberships(
      account_id TEXT NOT NULL REFERENCES accounts(id),
      user_id TEXT NOT NULL REFERENCES auth_users(id),
      status TEXT NOT NULL,
      PRIMARY KEY(account_id,user_id)
    );
    CREATE TABLE user_secrets (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, secret_name TEXT NOT NULL,
      secret_value_encrypted TEXT NOT NULL, secret_type TEXT, kind TEXT, description TEXT,
      service_name TEXT, is_active INTEGER, scopes_json TEXT, created_at INTEGER,
      updated_at INTEGER, metadata_json TEXT, expires_at INTEGER,
      UNIQUE(account_id,secret_name,service_name)
    );
    INSERT INTO accounts(id,status) VALUES ('acct-owner','active'),('acct-other','active');
    INSERT INTO auth_users(id,default_account_id) VALUES
      ('user-member','acct-owner'),('user-other','acct-other');
    INSERT INTO account_memberships(account_id,user_id,status) VALUES
      ('acct-owner','user-member','active'),('acct-other','user-other','active');
  `);

  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let params = [];
      const bound = {
        bind(...values) { params = values; return bound; },
        first() { return statement.get(...params) ?? null; },
        all() { return { results: statement.all(...params) }; },
        run() {
          const result = statement.run(...params);
          return { success: true, meta: { changes: result.changes } };
        },
      };
      return bound;
    },
    async batch(statements) {
      const results = [];
      sqlite.exec('BEGIN');
      try {
        for (const statement of statements) results.push(statement.run());
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
      return results;
    },
  };
  return {
    sqlite,
    env: {
      DB,
      VAULT_MASTER_KEY: `v1.${Buffer.alloc(32, 7).toString('base64')}`,
      RUNTIME_FETCH: async () => new Response(null, { status: 204 }),
    },
    DB,
  };
}

function request(path, method = 'GET', body, origin = 'https://studio.example') {
  const headers = new Headers();
  if (origin) headers.set('origin', origin);
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`https://studio.example${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('machine HTTP routes resolve the account owner, not the authenticated user principal', async () => {
  const { sqlite, env, DB } = fixture();
  const principalId = 'user-member';
  const accountId = 'acct-owner';
  const sessionAccount = () => resolveStudioAccountIdForUser(DB, principalId);

  // The actual Studio account resolver proves this principal belongs to a
  // different canonical account ID before the route touches machine records.
  assert.equal(await sessionAccount(), accountId);
  assert.notEqual(principalId, accountId);

  const created = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'Studio Mac', executionLane: 'local', substrate: 'host' }),
    env,
    { sessionAccount },
  );
  assert.equal(created.status, 201);
  const enrollment = await created.json();
  assert.equal(enrollment.ok, true);
  assert.match(enrollment.connectionId, /^conn_/);
  assert.match(enrollment.instanceId, /^tinst_/);

  assert.equal(sqlite.prepare('SELECT account_id FROM terminal_instances WHERE id=?').get(enrollment.instanceId).account_id, accountId);
  assert.equal(sqlite.prepare('SELECT account_id FROM terminal_connections WHERE id=?').get(enrollment.connectionId).account_id, accountId);
  assert.equal(sqlite.prepare('SELECT account_id FROM terminal_enrollment_tokens WHERE connection_id=?').get(enrollment.connectionId).account_id, accountId);

  const listed = await handleMachineAccountRoute(request('/api/machines'), env, { sessionAccount });
  assert.equal(listed.status, 200);
  const listBody = await listed.json();
  assert.equal(listBody.machines.length, 1);
  assert.equal(listBody.machines[0].connectionId, enrollment.connectionId);

  const renamed = await handleMachineAccountRoute(
    request(`/api/machines/${enrollment.connectionId}`, 'PATCH', { name: 'Studio Mac renamed' }),
    env,
    { sessionAccount },
  );
  assert.equal(renamed.status, 200);
  assert.equal(
    sqlite.prepare('SELECT name FROM terminal_connections WHERE account_id=? AND id=?').get(accountId, enrollment.connectionId).name,
    'Studio Mac renamed',
  );

  const clearedTunnel = await handleMachineAccountRoute(
    request(`/api/machines/${enrollment.connectionId}/tunnel`, 'DELETE'),
    env,
    { sessionAccount },
  );
  assert.equal(clearedTunnel.status, 200);

  const rotated = await handleMachineAccountRoute(
    request(`/api/machines/${enrollment.connectionId}/rotate`, 'POST', {}),
    env,
    { sessionAccount },
  );
  assert.equal(rotated.status, 200);
  assert.match((await rotated.json()).code, /^agsm-/);

  const revoked = await handleMachineAccountRoute(
    request(`/api/machines/${enrollment.connectionId}/revoke`, 'POST', {}),
    env,
    { sessionAccount },
  );
  assert.equal(revoked.status, 200);

  const removed = await handleMachineAccountRoute(
    request(`/api/machines/${enrollment.connectionId}`, 'DELETE'),
    env,
    { sessionAccount },
  );
  assert.equal(removed.status, 200);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_instances WHERE account_id=?').get(accountId).n, 0);

  const wrongMethod = await handleMachineAccountRoute(
    request('/api/machines', 'PUT', {}),
    env,
    { sessionAccount },
  );
  assert.equal(wrongMethod.status, 405);
});

test('machine HTTP routes cannot cross account boundaries when another member targets a connection', async () => {
  const { sqlite, env, DB } = fixture();
  const ownerSession = () => resolveStudioAccountIdForUser(DB, 'user-member');
  const otherSession = () => resolveStudioAccountIdForUser(DB, 'user-other');
  const created = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'Owner Mac', executionLane: 'local', substrate: 'host' }),
    env,
    { sessionAccount: ownerSession },
  );
  const enrollment = await created.json();

  const denied = await handleMachineAccountRoute(
    request(`/api/machines/${enrollment.connectionId}`, 'PATCH', { name: 'Hijacked name' }),
    env,
    { sessionAccount: otherSession },
  );
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).error, 'machine_not_found');
  assert.equal(
    sqlite.prepare('SELECT name FROM terminal_connections WHERE id=?').get(enrollment.connectionId).name,
    'Owner Mac',
  );
});

test('machine HTTP routes reject missing sessions, identity failures, and cross-origin mutations', async () => {
  const { env } = fixture();

  const unauthorized = await handleMachineAccountRoute(
    request('/api/machines'), env, { sessionAccount: async () => null },
  );
  assert.equal(unauthorized.status, 401);

  const unavailable = await handleMachineAccountRoute(
    request('/api/machines'), env, { sessionAccount: async () => { throw new Error('identity storage unavailable'); } },
  );
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error, 'identity_unavailable');
  assert.equal(unavailable.headers.get('retry-after'), '5');

  const crossOrigin = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'Bad origin' }, 'https://attacker.example'),
    env,
    { sessionAccount: async () => 'acct-owner' },
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal((await crossOrigin.json()).error, 'origin_not_allowed');
});

test('the Local Studio Worker delegates machine management to the account-scoped route handler', () => {
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  assert.match(source, /handleMachineAccountRoute\(request,\s*env,\s*\{\s*sessionAccount\s*\}\)/);
  assert.match(source, /async function sessionAccount\(\)[\s\S]*?resolveStudioAccountIdForUser\(env\.DB, await sessionUser\(\)\)/);
});
