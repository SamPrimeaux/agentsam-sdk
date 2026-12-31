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
    CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY, subagents_enabled INTEGER NOT NULL DEFAULT 0, terminal_enabled INTEGER NOT NULL DEFAULT 0, mcp_enabled INTEGER NOT NULL DEFAULT 1, max_spawn_depth INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE agentsam_agent_run(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, parent_run_id TEXT, status TEXT NOT NULL DEFAULT 'running', cancel_requested INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE terminal_instances(id TEXT PRIMARY KEY, account_id TEXT NOT NULL);
    CREATE TABLE terminal_connections(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, instance_id TEXT NOT NULL);
    CREATE TABLE code_repositories(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE auth_event_log(id TEXT PRIMARY KEY, user_id TEXT, event_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ok', provider TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b');
    INSERT INTO agentsam_capabilities(capability_key,domain,verb,is_mutating) VALUES
      ('models.list','models','list',0),('models.invoke','models','invoke',1),
      ('mcp.servers.read','mcp.servers','read',0),('terminal.manage','terminal','manage',1),
      ('kms.keys.read','kms.keys','read',0),('kms.encrypt','kms','encrypt',1);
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

// -- credentials issued for an ACP run ------------------------------------------------------

const run = (sqlite, id, { account = 'acct-a', parent = null, status = 'running', cancel = 0 } = {}) =>
  sqlite.prepare('INSERT INTO agentsam_agent_run(id,account_id,parent_run_id,status,cancel_requested) VALUES (?,?,?,?,?)').run(id, account, parent, status, cancel);

test('a credential issued for a live ACP run records the run and works while the run does', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  run(sqlite, 'run-1');
  const res = await issue(env, root, { scopes: ['models.list'], agent_run_id: 'run-1' });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.credential.agent_run_id, 'run-1');
  assert.equal(sqlite.prepare('SELECT agent_run_id FROM agentsam_api_credentials WHERE id=?').get(body.credential.id).agent_run_id, 'run-1');
  assert.equal((await gate(env, body.secret_once, 'models.list')).ok, true);
});

test('delegation without a run still works: a plan or run is never mandatory', async () => {
  const { env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  const res = await issue(env, root, { scopes: ['models.list'] });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).credential.agent_run_id, null);
});

test('a run that is finished, cancelled, unknown or another account\'s cannot anchor a credential', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  run(sqlite, 'run-done', { status: 'completed' });
  run(sqlite, 'run-cancelling', { cancel: 1 });
  run(sqlite, 'run-b', { account: 'acct-b' });
  for (const [id, status, error] of [
    ['run-done', 409, 'parent_run_terminal'], ['run-cancelling', 409, 'parent_run_terminal'],
    ['run-b', 404, 'parent_run_not_found'], ['run-missing', 404, 'parent_run_not_found'],
  ]) {
    const res = await issue(env, root, { scopes: ['models.list'], agent_run_id: id });
    assert.equal(res.status, status, id);
    assert.equal((await res.json()).error, error, id);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM agentsam_api_credentials WHERE parent_credential_id IS NOT NULL').get().n, 0, 'nothing was minted');
});

test('the account spawn-depth limit applies to the run a credential is issued for', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  run(sqlite, 'run-top'); run(sqlite, 'run-child', { parent: 'run-top' });
  assert.equal((await issue(env, root, { scopes: ['models.list'], agent_run_id: 'run-top' })).status, 201);
  const deep = await issue(env, root, { scopes: ['models.list'], agent_run_id: 'run-child' });
  assert.equal(deep.status, 403);
  assert.equal((await deep.json()).error, 'spawn_depth_exceeded');
  sqlite.prepare('UPDATE agentsam_account_policy SET max_spawn_depth=3 WHERE account_id=?').run('acct-a');
  assert.equal((await issue(env, root, { scopes: ['models.list'], agent_run_id: 'run-child' })).status, 201);
  // An ancestor that has ended also ends the lineage.
  sqlite.prepare("UPDATE agentsam_agent_run SET status='cancelled' WHERE id='run-top'").run();
  assert.equal((await issue(env, root, { scopes: ['models.list'], agent_run_id: 'run-child' })).status, 409);
});

test('a run-bound credential stops working the moment its run ends or is cancelled, and cannot be renewed', async () => {
  const { sqlite, env } = fixture();
  const root = await authorizeAgentTeam(env, 'acct-a');
  run(sqlite, 'run-1');
  const first = await (await issue(env, root, { scopes: ['models.list'], agent_run_id: 'run-1' })).json();
  assert.equal((await gate(env, first.secret_once, 'models.list')).ok, true);

  const renewed = await call(env, root.secret_once, 'POST', `/api/agent/credentials/${first.credential.id}/renew`, {});
  assert.equal(renewed.status, 200, 'renewal while the run is live succeeds');
  const second = await renewed.json();
  assert.equal(second.credential.agent_run_id, 'run-1', 'renewal keeps the run binding');

  assert.equal((await gate(env, second.secret_once, 'models.list')).ok, true, 'still live before cancellation');
  sqlite.prepare('UPDATE agentsam_agent_run SET cancel_requested=1 WHERE id=?').run('run-1');
  assert.equal((await gate(env, second.secret_once, 'models.list')).ok, false, 'a cancel-requested run ends its credentials');
  const refused = await call(env, root.secret_once, 'POST', `/api/agent/credentials/${second.credential.id}/renew`, {});
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, 'parent_run_terminal');

  sqlite.prepare('UPDATE agentsam_agent_run SET cancel_requested=0, status=? WHERE id=?').run('completed', 'run-1');
  assert.equal((await gate(env, second.secret_once, 'models.list')).ok, false, 'a finished run also ends them');
});

test('KMS delegation requires an exact ceiling and keeps account subject', async () => {
  const { sqlite, env } = fixture();
  assert.equal(scopeCovers(['*'], 'kms.encrypt'), false);
  assert.equal(scopeCovers(['kms.*'], 'kms.encrypt'), false);
  assert.equal(scopeCovers(['kms.encrypt'], 'kms.encrypt'), true);
  const root = await authorizeAgentTeam(env, 'acct-a', { scopes: ['kms.encrypt'] });
  await assert.rejects(mintStudioCredential(env, { accountId:'acct-a', kind:'service',
    scopes:['kms.encrypt'],subjectType:'repo',subjectId:'repo-a' }), /kms_account_subject_required/);
  const narrowed = await issue(env, root, { scopes:['kms.encrypt'], subject_type:'repo',subject_id:'repo-a' });
  assert.equal(narrowed.status,403);
  assert.equal((await narrowed.json()).error,'kms_account_subject_required');
  const child = await issue(env,root,{scopes:['kms.encrypt']});
  assert.equal(child.status,201);
  // Model a legacy credential that existed before the exact-scope mint guard.
  sqlite.prepare('UPDATE agentsam_api_credentials SET scopes_json=? WHERE id=?').run(JSON.stringify(['kms.*']),root.id);
  const widened = await issue(env,root,{scopes:['kms.keys.read']});
  assert.equal(widened.status,403);
  assert.equal((await widened.json()).error,'delegation_scope_exceeds_ceiling');
});

test('hosted workload exchange uses existing delegated authority, issuer keys and resource gate (ASRust refuses fallback)', async () => {
  const { createHostedWorkloadExchange } = await import('./workload-federation-host.js');
  const { createAccountOwnedD1OAuthStore } = await import('@inneranimalmedia/agentsam-identity/oauth/account-owned-d1-store');
  const { generateIssuerSigningKey, importIssuerSigningKey } = await import('@inneranimalmedia/agentsam-identity/oauth/issuer-keys');
  const { TOKEN_EXCHANGE_GRANT, JWT_TOKEN_TYPE, ACCESS_TOKEN_TYPE } = await import('@inneranimalmedia/agentsam-identity/oauth/workload-federation');
  const { sqlite, env } = fixture(), t=Math.floor(Date.now()/1000);
  const root=await authorizeAgentTeam(env,'acct-a',{scopes:['models.list'],delegationMaxTtlSeconds:300});
  const issuer='https://studio.test', providerIssuer='https://token.actions.githubusercontent.com', audience='dedicated-exchange';
  const key=await importIssuerSigningKey(await generateIssuerSigningKey({kid:'host-issuer'}));
  const external=await importIssuerSigningKey(await generateIssuerSigningKey({kid:'github-key'}));
  const config={issuer,inbound:[{issuer:providerIssuer,subject:'repo:example/project:ref:refs/heads/main',audience,
    claims:{repository_id:'10',repository_owner_id:'20'},accountId:'acct-a',parentCredentialId:root.id,
    subjectType:'account',subjectId:'acct-a',scopes:['models.list'],ttlSeconds:90}],
    outbound:[{accountId:'acct-a',credentialId:root.id,subject:'workload:agent',audience:'openai-workloads',ttlSeconds:90}]};
  // Same hosted nonce adapter and table shape used by client assertion replay.
  sqlite.exec('CREATE TABLE oauth_state_nonces (id TEXT PRIMARY KEY, provider TEXT NOT NULL,state_hash TEXT NOT NULL,metadata_json TEXT,expires_at INTEGER,created_at INTEGER,consumed_at INTEGER)');
  const store=createAccountOwnedD1OAuthStore(env.DB,{dcrOwner:{accountId:'acct-a'},dcrClientIdPrefix:'dcr_'});
  const fetchImpl=async(url,init)=>{
    assert.equal(url,'https://token.actions.githubusercontent.com/.well-known/jwks');
    assert.equal(init.redirect,'error');
    return Response.json(external.publicJwks);
  };
  const args={issuer,key,store,config,fetchImpl};
  assert.equal(createHostedWorkloadExchange(env,{...args,config:null}),null);
  assert.equal(createHostedWorkloadExchange(env,{...args,issuer:'https://another-issuer.test'}),null);
  const exchange=createHostedWorkloadExchange(env,args);
  const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const data=b64({alg:'RS256',kid:'github-key'})+'.'+b64({iss:providerIssuer,sub:config.inbound[0].subject,aud:audience,
    iat:t,exp:t+35,jti:'fixture-unique-jti',repository_id:'10',repository_owner_id:'20'});
  const jwt=data+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',external.signingKey,Buffer.from(data))).toString('base64url');
  const request={grant_type:TOKEN_EXCHANGE_GRANT,subject_token:jwt,subject_token_type:JWT_TOKEN_TYPE,requested_token_type:ACCESS_TOKEN_TYPE,audience:issuer};
  const minted=await exchange(request);
  assert.match(minted.access_token,/^brk_/);
  const fetched=sqlite.prepare('SELECT * FROM agentsam_api_credentials WHERE parent_credential_id=?').get(root.id);
  assert.equal(fetched.account_id,'acct-a');assert.equal(fetched.parent_credential_id,root.id);
  assert.ok(fetched.expires_at_unix<=t+35);
  assert.equal((await gate(env,minted.access_token,'models.list')).ok,true);
  assert.equal((await gate(env,minted.access_token,'models.invoke')).ok,false);
  await assert.rejects(exchange(request),/not authorized/); // real OAuth nonce adapter replay check
  const outbound={grant_type:TOKEN_EXCHANGE_GRANT,subject_token:root.secret_once,subject_token_type:ACCESS_TOKEN_TYPE,requested_token_type:JWT_TOKEN_TYPE,audience:'openai-workloads'};
  const workload=await exchange(outbound);
  const [h,c,s]=workload.access_token.split('.');
  const pub=await crypto.subtle.importKey('jwk',key.publicJwks.keys[0],{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  assert.equal(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',pub,Buffer.from(s,'base64url'),Buffer.from(h+'.'+c)),true);
  assert.equal(JSON.parse(Buffer.from(c,'base64url').toString()).iss,issuer);
  assert.equal((await gate(env,workload.access_token,'models.list')).ok,false); // outbound JWT is not bridge credential
  let calls=0;
  const bound=createHostedWorkloadExchange({...env,ASRUST:{fetch:async(_,init)=>{
    calls++;assert.equal(init.headers.authorization,'Bearer '+root.secret_once);
    return new Response(null,{status:503});
  }}},args);
  await assert.rejects(bound(outbound),/unavailable/);assert.equal(calls,1);
  await revokeStudioCredential(env,{accountId:'acct-a',credentialId:root.id});
  await assert.rejects(exchange(outbound),/not authorized/);
  assert.equal((await gate(env,minted.access_token,'models.list')).ok,false);
});
