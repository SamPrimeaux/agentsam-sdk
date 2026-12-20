// Delegated agent credential acceptance. Runs the real migrations, the real
// issuance/renewal/revocation code, the real route handler and the real
// resource-side gate (requireStudioBridgeKey) against a real SQLite database.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  MAX_ACTIVE_DELEGATED_CHILDREN,
  mintStudioCredential,
  revokeStudioCredential,
  rotateStudioCredential,
  scopeCovers,
} from './agentsam-credentials-mint.js';
import { handleDelegatedCredentialRoute } from './agentsam-delegated-credential-routes.js';
import { requireStudioBridgeKey } from './studio-bridge-auth.js';

const migration = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

function d1(sqlite) {
  return {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const make = (args) => ({
        bind: (...next) => make(next),
        async first() { return statement.get(...args) ?? null; },
        async all() { return { results: statement.all(...args) }; },
        async run() { const result = statement.run(...args); return { meta: { changes: Number(result.changes) } }; },
      });
      return make([]);
    },
  };
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY, domain TEXT NOT NULL, verb TEXT, description TEXT, is_mutating INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY, subagents_enabled INTEGER NOT NULL DEFAULT 0, terminal_enabled INTEGER NOT NULL DEFAULT 0, mcp_enabled INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE terminal_instances(id TEXT PRIMARY KEY, account_id TEXT NOT NULL);
    CREATE TABLE terminal_connections(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, instance_id TEXT NOT NULL);
    CREATE TABLE code_repositories(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE auth_event_log(id TEXT PRIMARY KEY, user_id TEXT, event_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ok', provider TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b');
    INSERT INTO agentsam_capabilities(capability_key,domain,verb,is_mutating) VALUES
      ('models.list','models','list',0),('models.invoke','models','invoke',1),
      ('mcp.servers.read','mcp.servers','read',0),('terminal.manage','terminal','manage',1);
    INSERT INTO terminal_instances(id,account_id) VALUES ('inst-a','acct-a'),('inst-b','acct-b');
    INSERT INTO code_repositories(id,account_id) VALUES ('repo-a','acct-a'),('repo-b','acct-b');
  `);
  sqlite.exec(migration('1450_agentsam_api_credential_identity.sql'));
  sqlite.exec(migration('1488_agentsam_credential_delegation.sql'));
  return { sqlite, env: { DB: d1(sqlite) } };
}

async function authorizeAgentTeam(env, accountId, overrides = {}) {
  env.DB.prepare('INSERT INTO agentsam_account_policy(account_id,subagents_enabled,terminal_enabled) VALUES (?,?,?) ON CONFLICT(account_id) DO NOTHING')
    .bind(accountId, 1, 1).run();
  return mintStudioCredential(env, {
    accountId, kind: 'service', name: 'Geaux', clientType: 'agent',
    scopes: ['models.list', 'mcp.servers.read', 'terminal.manage'],
    delegationMaxTtlSeconds: 600, mintedBy: 'human-session', ...overrides,
  });
}

const call = (env, bearer, method, path, body) => handleDelegatedCredentialRoute(
  new Request(`https://studio.test${path}`, {
    method, headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }),
  env,
);
const gate = (env, bearer, scope) => requireStudioBridgeKey(
  new Request('https://studio.test/api/models', { headers: { authorization: `Bearer ${bearer}` } }),
  env, { requiredScope: scope },
);
const issue = (env, root, body) => call(env, root.secret_once, 'POST', '/api/agent/credentials', body);

test('scope coverage honors exact keys and domain wildcards, never widens', () => {
  assert.ok(scopeCovers(['models.list'], 'models.list'));
  assert.ok(scopeCovers(['terminal.*'], 'terminal.manage'));
  assert.ok(scopeCovers(['mcp.*'], 'mcp.servers.*'));
  assert.ok(scopeCovers(['mcp.servers.*'], 'mcp.servers.read'));
  assert.ok(!scopeCovers(['models.list'], 'models.*'));
  assert.ok(!scopeCovers(['mcp.servers.read'], 'mcp.servers.*'));
  assert.ok(!scopeCovers(['models.list'], 'models.invoke'));
  assert.ok(!scopeCovers(['models.list'], ''));
});

test('human authorizes an agent team; the agent obtains a scoped credential with no further human step and it performs the operation', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  const response = await issue(env, root, { scopes: ['models.list'], ttl_seconds: 300 });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.credential.parent_credential_id, root.id);
  assert.equal(body.credential.kind, 'service');
  assert.deepEqual(body.credential.scopes, ['models.list']);
  assert.ok(body.credential.expires_in <= 300 && body.credential.expires_in > 290);
  assert.match(body.secret_once, /^brk_[a-f0-9]+$/);

  // The resource side authorizes the child for exactly what it was granted.
  assert.equal((await gate(env, body.secret_once, 'models.list')).ok, true);
  assert.equal((await gate(env, body.secret_once, 'models.invoke')).ok, false);

  // Hash-only at rest; the secret never appears in storage or audit.
  const stored = JSON.stringify(sqlite.prepare('SELECT * FROM agentsam_api_credentials').all())
    + JSON.stringify(sqlite.prepare('SELECT * FROM auth_event_log').all());
  assert.ok(!stored.includes(body.secret_once));
  assert.ok(!stored.includes(root.secret_once));
});

test('excess permissions are rejected: scopes, wildcards, unknown scopes, lifetime and account policy', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a', { scopes: ['models.list', 'mcp.servers.read'] });
  const reject = async (body, status, error) => {
    const response = await issue(env, root, body);
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal((await response.json()).error, error);
  };
  await reject({ scopes: ['models.invoke'] }, 403, 'delegation_scope_exceeds_ceiling');
  await reject({ scopes: ['models.list', 'terminal.manage'] }, 403, 'delegation_scope_exceeds_ceiling');
  await reject({ scopes: ['*'] }, 403, 'service_wildcard_forbidden');
  await reject({ scopes: ['models.*'] }, 403, 'delegation_scope_exceeds_ceiling');
  await reject({ scopes: ['models.not-real'] }, 403, 'delegation_scope_exceeds_ceiling');
  await reject({ scopes: [] }, 400, 'scopes_required');
  await reject({ scopes: ['models.list'], ttl_seconds: 601 }, 403, 'delegation_ttl_exceeds_ceiling');
  await reject({ scopes: ['models.list'], ttl_seconds: 0 }, 400, 'delegation_ttl_invalid');
  // The account owner's execution policy is applied at issuance, not just at mint.
  sqlite.prepare('UPDATE agentsam_account_policy SET subagents_enabled=0 WHERE account_id=?').run('acct-a');
  await reject({ scopes: ['models.list'] }, 403, 'delegation_policy_disabled');
  sqlite.prepare('UPDATE agentsam_account_policy SET subagents_enabled=1, mcp_enabled=0 WHERE account_id=?').run('acct-a');
  await reject({ scopes: ['mcp.servers.read'] }, 403, 'delegation_mcp_disabled');
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM agentsam_api_credentials WHERE parent_credential_id IS NOT NULL').get().n, 0);
  const failures = sqlite.prepare("SELECT metadata_json FROM auth_event_log WHERE status='failed'").all();
  assert.ok(failures.length >= 8 && failures.every((row) => JSON.parse(row.metadata_json).reason));
});

test('a credential without a delegation grant, and a delegated child, can never issue', async () => {
  const { env } = fixture();
  await authorizeAgentTeam(env, 'acct-a');
  const plain = await mintStudioCredential(env, { accountId: 'acct-a', kind: 'service', scopes: ['models.list'] });
  assert.equal((await issue(env, plain, { scopes: ['models.list'] })).status, 403);
  const root = await authorizeAgentTeam(env, 'acct-a');
  const child = await (await issue(env, root, { scopes: ['models.list'] })).json();
  const response = await call(env, child.secret_once, 'POST', '/api/agent/credentials', { scopes: ['models.list'] });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'delegation_not_authorized');
  await assert.rejects(mintStudioCredential(env, { accountId: 'acct-a', kind: 'account', delegationMaxTtlSeconds: 60 }), /delegation_requires_service_credential/);
});

test('cross-account access is rejected in every direction', async () => {
  const { env } = fixture();
  const rootA = await authorizeAgentTeam(env, 'acct-a');
  const rootB = await authorizeAgentTeam(env, 'acct-b');
  const childA = await (await issue(env, rootA, { scopes: ['models.list'] })).json();
  // B's agent cannot target A's resources.
  const crossSubject = await issue(env, rootB, { scopes: ['models.list'], subject_type: 'repo', subject_id: 'repo-a' });
  assert.equal(crossSubject.status, 403);
  assert.equal((await crossSubject.json()).error, 'credential_subject_not_found');
  // B's agent cannot renew or revoke A's credential; it looks nonexistent.
  assert.equal((await call(env, rootB.secret_once, 'POST', `/api/agent/credentials/${childA.credential.id}/renew`, {})).status, 404);
  assert.equal((await call(env, rootB.secret_once, 'DELETE', `/api/agent/credentials/${childA.credential.id}`)).status, 404);
  assert.equal((await gate(env, childA.secret_once, 'models.list')).ok, true);
  // A child carries its own account: it cannot be redirected to another.
  const bodyAccount = await (await issue(env, rootB, { scopes: ['models.list'], account_id: 'acct-a' })).json();
  assert.equal(bodyAccount.credential.parent_credential_id, rootB.id);
  assert.equal(bodyAccount.credential.subject_id, 'acct-b');
});

test('a resource-bound root cannot widen to the account or another resource', async () => {
  const { env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a', { subjectType: 'repo', subjectId: 'repo-a' });
  assert.equal((await issue(env, root, { scopes: ['models.list'] })).status, 201);
  assert.equal((await issue(env, root, { scopes: ['models.list'], subject_type: 'account', subject_id: 'acct-a' })).status, 403);
  assert.equal((await issue(env, root, { scopes: ['models.list'], subject_type: 'instance', subject_id: 'inst-a' })).status, 403);
});

test('expired credentials cannot be used; authorized renewal succeeds and retires the old credential', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  const first = await (await issue(env, root, { scopes: ['models.list'], ttl_seconds: 60 })).json();
  sqlite.prepare('UPDATE agentsam_api_credentials SET expires_at_unix=? WHERE id=?').run(Math.floor(Date.now() / 1000) - 5, first.credential.id);
  assert.equal((await gate(env, first.secret_once, 'models.list')).ok, false);

  const renewed = await call(env, root.secret_once, 'POST', `/api/agent/credentials/${first.credential.id}/renew`, { ttl_seconds: 120 });
  assert.equal(renewed.status, 200);
  const second = await renewed.json();
  assert.notEqual(second.secret_once, first.secret_once);
  assert.deepEqual(second.credential.scopes, ['models.list']);
  assert.equal((await gate(env, second.secret_once, 'models.list')).ok, true);
  assert.equal(sqlite.prepare('SELECT rotated_from FROM agentsam_api_credentials WHERE id=?').get(second.credential.id).rotated_from, first.credential.id);
  // A retired credential cannot be renewed again.
  assert.equal((await call(env, root.secret_once, 'POST', `/api/agent/credentials/${first.credential.id}/renew`, {})).status, 409);
});

test('a child never outlives its root, and rotating a root does not carry children over', async () => {
  const { sqlite, env } = fixture();
  const soon = Math.floor(Date.now() / 1000) + 90;
  const root = await authorizeAgentTeam(env, 'acct-a', { expiresAtUnix: soon });
  const child = await (await issue(env, root, { scopes: ['models.list'], ttl_seconds: 600 })).json();
  assert.equal(child.credential.expires_at_unix, soon);
  const rotated = await rotateStudioCredential(env, { accountId: 'acct-a', credentialId: root.id });
  assert.equal(rotated.delegation_max_ttl_seconds, 600);
  assert.equal((await gate(env, child.secret_once, 'models.list')).ok, false);
  assert.equal(sqlite.prepare('SELECT revoked_at_unix FROM agentsam_api_credentials WHERE id=?').get(child.credential.id).revoked_at_unix > 0, true);
  await assert.rejects(rotateStudioCredential(env, { accountId: 'acct-a', credentialId: child.credential.id }), /credential_not_found|delegated_credential_use_renewal/);
});

test('revoking the root stops issuance and renewal and ends issued credentials immediately, with or without cascade', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  const child = await (await issue(env, root, { scopes: ['models.list'] })).json();
  assert.equal((await gate(env, child.secret_once, 'models.list')).ok, true);

  // Enforcement does not depend on the cascade: revoke the root row alone.
  sqlite.prepare('UPDATE agentsam_api_credentials SET revoked_at_unix=? WHERE id=?').run(Math.floor(Date.now() / 1000), root.id);
  assert.equal((await gate(env, child.secret_once, 'models.list')).ok, false);
  assert.equal((await issue(env, root, { scopes: ['models.list'] })).status, 401);
  assert.equal((await call(env, root.secret_once, 'POST', `/api/agent/credentials/${child.credential.id}/renew`, {})).status, 401);

  // The owner-facing revoke also marks the children for listings and audit.
  const other = await authorizeAgentTeam(env, 'acct-a');
  const otherChild = await (await issue(env, other, { scopes: ['models.list'] })).json();
  assert.equal((await revokeStudioCredential(env, { accountId: 'acct-a', credentialId: other.id })).ok, true);
  assert.ok(sqlite.prepare('SELECT revoked_at_unix FROM agentsam_api_credentials WHERE id=?').get(otherChild.credential.id).revoked_at_unix > 0);
  assert.equal((await gate(env, otherChild.secret_once, 'models.list')).ok, false);
});

test('a root retires only its own children', async () => {
  const { env } = fixture();
  const rootOne = await authorizeAgentTeam(env, 'acct-a');
  const rootTwo = await authorizeAgentTeam(env, 'acct-a', { name: 'Boudreaux' });
  const child = await (await issue(env, rootOne, { scopes: ['models.list'] })).json();
  assert.equal((await call(env, rootTwo.secret_once, 'DELETE', `/api/agent/credentials/${child.credential.id}`)).status, 404);
  assert.equal((await gate(env, child.secret_once, 'models.list')).ok, true);
  assert.equal((await call(env, rootOne.secret_once, 'DELETE', `/api/agent/credentials/${child.credential.id}`)).status, 200);
  assert.equal((await gate(env, child.secret_once, 'models.list')).ok, false);
});

test('concurrent agents each obtain their own credentials without corrupting shared state', async () => {
  const { sqlite, env } = fixture();
  const roots = [await authorizeAgentTeam(env, 'acct-a'), await authorizeAgentTeam(env, 'acct-a', { name: 'Boudreaux' }), await authorizeAgentTeam(env, 'acct-a', { name: 'Py' })];
  const responses = await Promise.all(Array.from({ length: 30 }, (_, index) => issue(env, roots[index % 3], { scopes: ['models.list'], ttl_seconds: 120 })));
  assert.ok(responses.every((response) => response.status === 201));
  const bodies = await Promise.all(responses.map((response) => response.json()));
  assert.equal(new Set(bodies.map((body) => body.secret_once)).size, 30);
  assert.equal(new Set(bodies.map((body) => body.credential.id)).size, 30);
  for (const body of bodies) assert.equal((await gate(env, body.secret_once, 'models.list')).ok, true);
  for (const root of roots) {
    assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM agentsam_api_credentials WHERE parent_credential_id=?').get(root.id).n, 10);
    assert.equal((await gate(env, root.secret_once, 'models.list')).ok, true);
  }
});

test('issuance is bounded: a compromised root cannot mint without limit', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  const results = await Promise.all(Array.from({ length: MAX_ACTIVE_DELEGATED_CHILDREN + 8 }, () => issue(env, root, { scopes: ['models.list'] })));
  assert.equal(results.filter((response) => response.status === 201).length, MAX_ACTIVE_DELEGATED_CHILDREN);
  assert.equal(results.filter((response) => response.status === 403).length, 8);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM agentsam_api_credentials WHERE parent_credential_id=?').get(root.id).n, MAX_ACTIVE_DELEGATED_CHILDREN);
});

test('issuance, renewal and revocation are recorded in the identity audit log', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  const child = await (await issue(env, root, { scopes: ['models.list'] })).json();
  const renewed = await (await call(env, root.secret_once, 'POST', `/api/agent/credentials/${child.credential.id}/renew`, {})).json();
  await call(env, root.secret_once, 'DELETE', `/api/agent/credentials/${renewed.credential.id}`);
  const events = sqlite.prepare("SELECT event_type,status,user_id FROM auth_event_log ORDER BY rowid").all().map((row) => `${row.event_type}:${row.status}:${row.user_id}`);
  assert.deepEqual(events, [
    'credential.delegated.issue:ok:acct-a', 'credential.delegated.renew:ok:acct-a', 'credential.delegated.revoke:ok:acct-a',
  ]);
});

test('requests without a valid service credential are refused before any state is read', async () => {
  const { env } = fixture();
  assert.equal((await call(env, 'aak_nope', 'POST', '/api/agent/credentials', { scopes: ['models.list'] })).status, 401);
  assert.equal((await call(env, 'brk_unknown', 'POST', '/api/agent/credentials', { scopes: ['models.list'] })).status, 401);
  assert.equal(await handleDelegatedCredentialRoute(new Request('https://studio.test/api/other'), env), null);
});
