import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveStudioAccountIdForUser } from './studio-session.js';
import { handleMachineAccountRoute } from './machine-pairing-routes.js';
import { redeemMachineEnrollment } from './machine-pairing.js';
import { sha256Hex } from '@inneranimalmedia/agentsam-identity/core/account-api-key';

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
  // migrations/d1/0040 credential scopes + provenance (live prod shape)
  sqlite.exec(`ALTER TABLE terminal_connection_credentials ADD COLUMN scopes_json TEXT;
    ALTER TABLE terminal_connection_credentials ADD COLUMN issued_by_device_key_id TEXT;`);
  sqlite.exec(readFileSync(new URL('../migrations/1487_terminal_enrollment_tokens_no_expiry.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/1457_agentsamd_vault_service.sql', import.meta.url), 'utf8'));
  sqlite.exec(`
    CREATE TABLE oauth_state_nonces(id TEXT PRIMARY KEY, provider TEXT NOT NULL, state_hash TEXT NOT NULL,
      metadata_json TEXT, expires_at INTEGER NOT NULL, consumed_at INTEGER, created_at INTEGER);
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
      service_name TEXT REFERENCES agentsam_service_registry(service_name), is_active INTEGER, scopes_json TEXT, created_at INTEGER,
      updated_at INTEGER, metadata_json TEXT, expires_at INTEGER,
      UNIQUE(account_id,secret_name,service_name)
    );
    INSERT INTO accounts(id,status) VALUES ('acct-owner','active'),('acct-other','active');
    CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY,is_active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO agentsam_capabilities(capability_key,is_active) VALUES ('terminal.read',1),('terminal.manage',1);
    CREATE TABLE agentsam_api_credentials (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      credential_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
      authority_type TEXT NOT NULL, client_type TEXT NOT NULL,
      subject_type TEXT NOT NULL, subject_id TEXT NOT NULL,
      scopes_json TEXT NOT NULL DEFAULT '[]', expires_at_unix INTEGER,
      revoked_at_unix INTEGER, last_used_at_unix INTEGER
    );
    INSERT INTO auth_users(id,default_account_id) VALUES
      ('user-member','acct-owner'),('user-other','acct-other');
    INSERT INTO account_memberships(account_id,user_id,status) VALUES
      ('acct-owner','user-member','active'),('acct-other','user-other','active');
  `);

  sqlite.exec(readFileSync(new URL('../migrations/1503_controller_session_grants.sql', import.meta.url), 'utf8'));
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

function request(path, method = 'GET', body, origin = 'https://studio.example', authorization = '') {
  const headers = new Headers();
  if (origin) headers.set('origin', origin);
  if (authorization) headers.set('authorization', authorization);
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`https://studio.example${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}


async function insertCredential(sqlite, { id, token, accountId, authorityType, clientType, subjectType, subjectId, scopes }) {
  sqlite.prepare(`INSERT INTO agentsam_api_credentials(
    id,account_id,credential_hash,prefix,authority_type,client_type,subject_type,subject_id,scopes_json
  ) VALUES (?,?,?,?,?,?,?,?,?)`).run(
    id, accountId, await sha256Hex(token), token.slice(0, 12), authorityType, clientType,
    subjectType, subjectId, JSON.stringify(scopes),
  );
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
  assert.match(source, /handleMachineAccountRoute\(request,\s*env,\s*\{\s*sessionAccount:\s*async\s*\(requestedAccount\)\s*=>/);
  assert.match(source, /resolveStudioAccountIdForUser\(env\.DB,\s*userId,\s*requestedAccount\)/);
  assert.match(source, /async function sessionAccount\(\)[\s\S]*?resolveStudioAccountIdForUser\(env\.DB,\s*ctx\?\.user\?\.id,\s*ctx\?\.session\?\.account_id\)/);
});


test('delegated account API keys can create and manage machines with terminal.manage', async () => {
  const { sqlite, env } = fixture();
  const token = 'aak_machine_management_test';
  await insertCredential(sqlite, {
    id: 'aakcred_manage', token, accountId: 'acct-owner', authorityType: 'delegated',
    clientType: 'cli', subjectType: 'account', subjectId: 'acct-owner', scopes: ['terminal.manage'],
  });

  const created = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'CLI-managed machine', executionLane: 'remote', substrate: 'vm' }, undefined, `Bearer ${token}`),
    env,
    { sessionAccount: async () => null },
  );
  assert.equal(created.status, 201);
  const machine = await created.json();
  assert.equal(sqlite.prepare('SELECT account_id FROM terminal_instances WHERE id=?').get(machine.instanceId).account_id, 'acct-owner');

  const listed = await handleMachineAccountRoute(
    request('/api/machines', 'GET', undefined, undefined, `Bearer ${token}`), env, { sessionAccount: async () => null },
  );
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).machines.length, 1);
  assert.ok(sqlite.prepare("SELECT last_used_at_unix FROM agentsam_api_credentials WHERE id='aakcred_manage'").get().last_used_at_unix > 0);

  const renamed = await handleMachineAccountRoute(
    request(`/api/machines/${machine.connectionId}`, 'PATCH', { name: 'Updated by API key' }, undefined, `Bearer ${token}`),
    env,
    { sessionAccount: async () => null },
  );
  assert.equal(renamed.status, 200);
  assert.equal(sqlite.prepare('SELECT name FROM terminal_connections WHERE id=?').get(machine.connectionId).name, 'Updated by API key');
});

test('read-only account keys can inspect machines but cannot mutate them', async () => {
  const { env, sqlite } = fixture();
  const token = 'aak_machine_read_only_test';
  await insertCredential(sqlite, {
    id: 'aakcred_read', token, accountId: 'acct-owner', authorityType: 'delegated',
    clientType: 'cli', subjectType: 'account', subjectId: 'acct-owner', scopes: ['terminal.read'],
  });
  const read = await handleMachineAccountRoute(
    request('/api/machines', 'GET', undefined, undefined, `Bearer ${token}`), env,
    { sessionAccount: async () => null },
  );
  assert.equal(read.status, 200);
  const denied = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'Should be denied' }, undefined, `Bearer ${token}`), env,
    { sessionAccount: async () => null },
  );
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'machine_scope_denied');
});

test('resource-bound BRK credentials only see and mutate their bound machine connection', async () => {
  const { sqlite, env } = fixture();
  const sessionAccount = async () => 'acct-owner';
  const firstResponse = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'Bound machine' }), env, { sessionAccount },
  );
  const first = await firstResponse.json();
  const secondResponse = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { instanceId: first.instanceId, runtimeName: 'container' }), env, { sessionAccount },
  );
  const second = await secondResponse.json();
  const token = 'brk_bound_connection_test';
  await insertCredential(sqlite, {
    id: 'brkcred_connection', token, accountId: 'acct-owner', authorityType: 'service',
    clientType: 'agent', subjectType: 'connection', subjectId: second.connectionId, scopes: ['terminal.manage'],
  });

  const listed = await handleMachineAccountRoute(
    request('/api/machines', 'GET', undefined, undefined, `Bearer ${token}`), env, {},
  );
  assert.equal(listed.status, 200);
  const [machine] = (await listed.json()).machines;
  assert.equal(machine.instanceId, first.instanceId);
  assert.equal(machine.connectionId, second.connectionId);
  assert.deepEqual(machine.connections.map((row) => row.connectionId), [second.connectionId]);

  const rotated = await handleMachineAccountRoute(
    request(`/api/machines/${second.connectionId}/rotate`, 'POST', {}, undefined, `Bearer ${token}`), env, {},
  );
  assert.equal(rotated.status, 200);
  assert.match((await rotated.json()).code, /^agsm-/);

  const deniedOther = await handleMachineAccountRoute(
    request(`/api/machines/${first.connectionId}`, 'DELETE', undefined, undefined, `Bearer ${token}`), env, {},
  );
  assert.equal(deniedOther.status, 404);
  const deniedCreate = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'No account-wide create' }, undefined, `Bearer ${token}`), env, {},
  );
  assert.equal(deniedCreate.status, 403);
  assert.equal((await deniedCreate.json()).error, 'machine_subject_cannot_create');
});

test('unrecognized native bearer cannot enroll a machine or invoke external identity', async () => {
  const { sqlite, env } = fixture();
  let calls = 0;
  const response = await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name: 'Denied Mac', executionLane: 'local', substrate: 'host' }, undefined, 'Bearer native-oauth-access-token'),
    env,
    { fetchImpl: async () => { calls += 1; throw new Error('unexpected external identity request'); } },
  );
  assert.equal(response.status, 401);
  assert.equal(calls, 0);
});

test('enrolling an already-credentialed device answers 409 with the connection to recover, never a new runtime', async () => {
  const { sqlite, env, DB } = fixture();
  const sessionAccount = () => resolveStudioAccountIdForUser(DB, 'user-member');
  const { redeemMachineEnrollment } = await import('./machine-pairing.js');
  const created = await (await handleMachineAccountRoute(request('/api/machines', 'POST', { name: 'Studio Mac' }), env, { sessionAccount })).json();
  await redeemMachineEnrollment(env, { code: created.code, hostname: 'studio-mac' });
  const conflict = await handleMachineAccountRoute(request('/api/machines', 'POST', { instanceId: created.instanceId }), env, { sessionAccount });
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    ok: false, error: 'machine_runtime_already_paired', connectionId: created.connectionId, instanceId: created.instanceId, recovery: 'rotate',
  });
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connections').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_enrollment_tokens WHERE consumed_at IS NULL').get().n, 0);
});

test('infrastructure failures never reach callers as raw error text', async () => {
  const { machineErrorCode, machineErrorResponse } = await import('./machine-pairing-routes.js');
  assert.equal(machineErrorCode(new Error('D1_ERROR: no such table: terminal_enrollment_tokens: SQLITE_ERROR')), null);
  assert.equal(machineErrorCode(Object.assign(new Error('boom: secret detail'), { code: 'SQLITE CONSTRAINT: x' })), null);
  assert.equal(machineErrorCode(Object.assign(new Error('x'), { code: 'machine_code_invalid_or_used' })), 'machine_code_invalid_or_used');
  const response = machineErrorResponse(null);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: 'machine_service_unavailable', retryable: true });
  assert.equal(machineErrorResponse('machine_code_invalid_or_used'), null);
});

test('merge route is owner-confirmed, account-scoped and rejects resource-bound subjects', async () => {
  const { sqlite, env } = fixture();
  const sessionAccount = async () => 'acct-owner';
  const create = async (name) => (await (await handleMachineAccountRoute(
    request('/api/machines', 'POST', { name, executionLane: 'local', substrate: 'host' }), env, { sessionAccount },
  )).json());
  const survivor = await create('Sam iMac');
  const duplicate = await create('Sams-iMac.local');

  const merged = await handleMachineAccountRoute(
    request('/api/machines/merge', 'POST', { survivorInstanceId: survivor.instanceId, duplicateInstanceId: duplicate.instanceId }),
    env, { sessionAccount },
  );
  assert.equal(merged.status, 200);
  const body = await merged.json();
  assert.equal(body.survivorInstanceId, survivor.instanceId);
  assert.deepEqual(body.movedConnectionIds, [duplicate.connectionId]);
  assert.equal(sqlite.prepare('SELECT instance_id FROM terminal_connections WHERE id=?').get(duplicate.connectionId).instance_id, survivor.instanceId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_instances WHERE account_id=?').get('acct-owner').n, 2, 'duplicate preserved as alias');

  // Cross-account merge target is a plain not-found, and GET is not a merge.
  const other = await handleMachineAccountRoute(
    request('/api/machines/merge', 'POST', { survivorInstanceId: survivor.instanceId, duplicateInstanceId: 'tinst_missing' }),
    env, { sessionAccount },
  );
  assert.equal(other.status, 404);
  const wrongMethod = await handleMachineAccountRoute(request('/api/machines/merge'), env, { sessionAccount });
  assert.equal(wrongMethod.status, 405);
});


test('explicit machine account selector is scoped by active membership, never a body or arbitrary account ID', async () => {
  const { sqlite, env, DB } = fixture();
  sqlite.prepare("INSERT INTO accounts(id,status) VALUES ('acct-shared','active')").run();
  sqlite.prepare("INSERT INTO account_memberships(account_id,user_id,status) VALUES ('acct-shared','user-member','active')").run();
  const sessionAccount = async requested => {
    const result = await resolveStudioAccountIdForUser(DB, 'user-member', requested);
    if (requested && !result) throw Object.assign(new Error('account_membership_unavailable'), { code: 'account_membership_unavailable' });
    return result;
  };
  const selected = (account, path = '/api/machines', method = 'GET', body) => {
    const req = request(path, method, body);
    req.headers.set('x-agentsam-account', account);
    return req;
  };
  const created = await handleMachineAccountRoute(selected('acct-shared', '/api/machines', 'POST',
    { name: 'Shared Mac', accountId: 'acct-other', expiresInSeconds: 900 }), env, { sessionAccount });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'private, no-store');
  const enrollment = await created.json();
  assert.equal(enrollment.accountId, 'acct-shared');
  assert.match(enrollment.enrollmentId, /^tenr_/);
  assert.equal(sqlite.prepare('SELECT account_id FROM terminal_enrollment_tokens WHERE id=?').get(enrollment.enrollmentId).account_id, 'acct-shared');
  assert.equal((await (await handleMachineAccountRoute(selected('acct-owner'), env, { sessionAccount })).json()).machines.length, 0);
  const shared = await (await handleMachineAccountRoute(selected('acct-shared'), env, { sessionAccount })).json();
  assert.equal(shared.accountId, "acct-shared");
  assert.deepEqual(shared.machines.map(row => row.instanceId), [enrollment.instanceId]);
  const rotated = await handleMachineAccountRoute(selected('acct-shared', '/api/machines/' + enrollment.connectionId + '/rotate', 'POST',
    { expiresInSeconds: 900 }), env, { sessionAccount });
  const result = await rotated.json();
  assert.equal(rotated.status, 200);
  assert.equal(result.accountId, 'acct-shared');
  assert.equal(result.instanceId, enrollment.instanceId);
  assert.notEqual(result.enrollmentId, enrollment.enrollmentId);
  assert.ok(result.expiresAt >= Math.floor(Date.now() / 1000) + 899);
  const denied = await handleMachineAccountRoute(selected('acct-other', '/api/machines', 'POST', { name: 'Foreign' }), env, { sessionAccount });
  assert.equal(denied.status, 403);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM terminal_instances WHERE account_id='acct-other'").get().n, 0);
  const wrongConnection = await handleMachineAccountRoute(selected('acct-owner', '/api/machines/' + enrollment.connectionId + '/rotate', 'POST', {}), env, { sessionAccount });
  assert.equal(wrongConnection.status, 404);
  const unauthenticated = await handleMachineAccountRoute(selected('acct-shared'), env, { sessionAccount: async () => null });
  assert.equal(unauthenticated.status, 401);
});

test('machine account selector does not re-scope an account API key', async () => {
  const { sqlite, env } = fixture();
  const token = 'aak_machine_account_selection_test';
  await insertCredential(sqlite, { id: 'aakcred_selector', token, accountId: 'acct-owner',
    authorityType: 'delegated', clientType: 'cli', subjectType: 'account', subjectId: 'acct-owner',
    scopes: ['terminal.manage'] });
  const req = request('/api/machines', 'POST', { name: 'Foreign' }, undefined, 'Bearer ' + token);
  req.headers.set('x-agentsam-account', 'acct-other');
  const result = await handleMachineAccountRoute(req, env, { sessionAccount: async () => null });
  assert.equal(result.status, 403);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_instances').get().n, 0);
});


test('controller route links an enrolled host using interactive account identity only', async () => {
  const { sqlite, env, DB } = fixture();
  const owner = { sessionAccount: () => resolveStudioAccountIdForUser(DB, 'user-member'), sessionId: async ()=>'desktop-session',sessionType:async()=> 'desktop' };
  const phone = {...owner,sessionId:async()=> 'phone-session',sessionType:async()=> 'browser'};
  const other = { sessionAccount: () => resolveStudioAccountIdForUser(DB, 'user-other'),sessionId:async()=> 'foreign-session' };
  const call = (verb, body, identity = owner, origin = 'https://studio.example') =>
    handleMachineAccountRoute(request('/api/machines/controller/'+verb, 'POST', body, origin), env, identity);
  const enrollment = await (await handleMachineAccountRoute(request('/api/machines', 'POST', { name: 'Mac' }), env, owner)).json();
  await redeemMachineEnrollment(env, { code: enrollment.code, endpointUrl: 'https://mac.example.com', platform: 'darwin' });
  const before = sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connection_credentials').get().n;
  const issue = await call('issue', { connectionId: enrollment.connectionId });
  assert.equal(issue.status, 201);
  const { code, accountId, verificationUrl } = await issue.json();
  assert.equal(verificationUrl, `https://studio.example/admin/settings/connections?code=${code}`);
  assert.equal((await (await call('status', { code })).json()).status, 'waiting');
  assert.equal(accountId, 'acct-owner');
  assert.equal((await call('redeem', { code }, other)).status, 400);
  assert.equal((await call('redeem', { code }, owner, 'https://foreign.example')).status, 403);
  assert.equal((await call('redeem', { code }, {})).status, 401);
  assert.equal((await call('issue',{connectionId:enrollment.connectionId},phone)).status,403);
  assert.equal((await call('redeem', { code },owner)).status,400);
  const success = await call('redeem', { code },phone);
  assert.equal(success.status, 200);
  assert.equal((await success.json()).connectionId, enrollment.connectionId);
  assert.equal((await (await call('status', { code })).json()).status, 'connected');
  assert.equal((await call('redeem', { code },phone)).status, 400);
  const grants = (await (await call('list',{},phone)).json()).grants;
  assert.equal(grants.length,1); assert.equal(grants[0].current,true);
  assert.equal((await call('revoke',{id:grants[0].id},owner)).status,200);
  assert.equal((await (await call('list',{},phone)).json()).grants.length,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM terminal_connection_credentials').get().n, before);
});
