import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { pluginOAuthGrantIsPreferred, resolvePluginOAuthGrant } from './plugin-oauth-store.js';
import { agentControlAuthMode, handleAgentControlRequest } from './agent-control-service.js';
import { resolveStudioAccountIdForUser } from './studio-session.js';

class D1Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  first() { return this.db.prepare(this.sql).get(...this.values) || null; }
  all() { return { results: this.db.prepare(this.sql).all(...this.values) }; }
  run() {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { meta: { changes: Number(result.changes || 0) } };
  }
}
const d1 = (sqlite) => ({ prepare: (sql) => new D1Statement(sqlite, sql) });

function grantFixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY,plugin_key TEXT,display_name TEXT,plugin_kind TEXT);
    INSERT INTO agentsam_plugins VALUES('plg_cf','cloudflare','Cloudflare','oauth');
    CREATE TABLE agentsam_plugin_installations(
      id TEXT PRIMARY KEY,account_id TEXT,plugin_id TEXT,instance_key TEXT,enabled INTEGER DEFAULT 1,
      setup_status TEXT DEFAULT 'connected',secret_ref TEXT,resource_scope_json TEXT DEFAULT '{}',
      config_json TEXT DEFAULT '{}',health_status TEXT DEFAULT 'unknown');
    CREATE TABLE agentsam_plugin_oauth_grants(
      id TEXT PRIMARY KEY,account_id TEXT,plugin_id TEXT,installation_id TEXT,grant_kind TEXT,
      provider_key TEXT,provider_account_id TEXT,client_id TEXT,scopes_json TEXT DEFAULT '[]',
      metadata_json TEXT DEFAULT '{}',revoked_at INTEGER,updated_at INTEGER DEFAULT 1,expires_at INTEGER);
  `);
  const add = (id, providerAccountId, { preferred = false, kind = 'provider', enabled = 1, resourcePreferred = false } = {}) => {
    sqlite.prepare(`INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,instance_key,enabled,resource_scope_json)
      VALUES (?,?,?,?,?,?)`).run('pinst_' + id, 'au_owner', 'plg_cf', id, enabled,
      JSON.stringify(resourcePreferred ? { preferred: true, is_preferred: true } : {}));
    sqlite.prepare(`INSERT INTO agentsam_plugin_oauth_grants
      (id,account_id,plugin_id,installation_id,grant_kind,provider_key,provider_account_id,client_id,metadata_json)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('pgrant_' + id, 'au_owner', 'plg_cf', 'pinst_' + id, kind,
      'cloudflare', providerAccountId, 'cf-client', JSON.stringify(preferred ? { is_preferred: true } : {}));
  };
  return { sqlite, env: { DB: d1(sqlite) }, add };
}
const resolveCf = (env, connectionId = '') => resolvePluginOAuthGrant(env, 'au_owner', 'cloudflare', connectionId, {
  pluginKey: 'cloudflare', grantKind: 'provider', clientId: 'cf-client',
});

test('shared OAuth resolver selects the one preferred grant and fails closed when ambiguous', async () => {
  const { env, add } = grantFixture();
  add('one', 'a'.repeat(32));
  add('two', 'b'.repeat(32), { preferred: true });
  // A stale resource_scope mirror is not the canonical preferred marker.
  add('three', 'c'.repeat(32), { resourcePreferred: true });
  assert.equal(pluginOAuthGrantIsPreferred({ metadata_json: '{}', resource_scope_json: '{"preferred":true}' }), false);
  assert.equal((await resolveCf(env)).provider_account_id, 'b'.repeat(32));
  assert.equal((await resolveCf(env, 'cloudflare:' + 'a'.repeat(32))).provider_account_id, 'a'.repeat(32));
});

test('shared OAuth resolver refuses to guess with zero or several preferred grants', async () => {
  const none = grantFixture();
  none.add('one', 'a'.repeat(32));
  none.add('two', 'b'.repeat(32));
  await assert.rejects(resolveCf(none.env), /plugin_oauth_connection_required/);

  const several = grantFixture();
  several.add('one', 'a'.repeat(32), { preferred: true });
  several.add('two', 'b'.repeat(32), { preferred: true });
  await assert.rejects(resolveCf(several.env), /plugin_oauth_connection_required/);
});

test('shared OAuth resolver honors grant kind and disabled installations', async () => {
  const { env, add } = grantFixture();
  add('remote', 'a'.repeat(32), { kind: 'remote_plugin' });
  add('provider', 'b'.repeat(32));
  assert.equal((await resolveCf(env)).provider_account_id, 'b'.repeat(32));

  const disabled = grantFixture();
  disabled.add('one', 'a'.repeat(32), { preferred: true, enabled: 0 });
  disabled.add('two', 'b'.repeat(32));
  await assert.rejects(resolveCf(disabled.env), /plugin_oauth_connection_disabled/);
});

test('an API key stays a key principal even when a cookie rides along', () => {
  const req = (headers) => new Request('https://studio.example.test/api/agent-control/v1/approvals', { headers });
  assert.equal(agentControlAuthMode(req({ authorization: 'Bearer aak_fixture', cookie: 'session=fixture' })), 'key');
  assert.equal(agentControlAuthMode(req({ authorization: 'Bearer brk_fixture', cookie: 'session=fixture' })), 'key');
  assert.equal(agentControlAuthMode(req({ cookie: 'session=fixture' })), 'session');
  assert.equal(agentControlAuthMode(req({ authorization: 'Bearer session-token-fixture' })), 'session');
  assert.equal(agentControlAuthMode(req({})), 'none');
});

test('key principals cannot decide approvals; session decisions still pass mutation guards', async () => {
  const env = { DB: { prepare: () => { throw new Error('decision gate must run before any approval read'); } } };
  const decide = (headers) => new Request('https://studio.example.test/api/agent-control/v1/approvals/appr_fixture/decision', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ decision: 'approved' }),
  });
  // aak key, with and without a cookie: never a human session, no self-approval.
  for (const headers of [
    { authorization: 'Bearer aak_fixture' },
    { authorization: 'Bearer aak_fixture', cookie: 'session=fixture' },
  ]) {
    const response = await handleAgentControlRequest(decide(headers), env, 'au_owner', 'au_owner', {
      authenticatedSession: agentControlAuthMode(decide(headers)) === 'session',
    });
    assert.equal(response.status, 403);
    assert.match(JSON.stringify(await response.json()), /approval_decision_requires_account_session/);
  }
  const crossOrigin = await handleAgentControlRequest(
    decide({ cookie: 'session=fixture', origin: 'https://evil.example.test' }),
    env, 'au_owner', 'user_fixture', { authenticatedSession: true },
  );
  assert.equal(crossOrigin.status, 403);
  assert.match(JSON.stringify(await crossOrigin.json()), /approval_decision_request_rejected/);
});

test('selected account is honored only with active membership, never by default fallback', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE auth_users(id TEXT PRIMARY KEY,default_account_id TEXT);
    CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT);
    CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,status TEXT);
    INSERT INTO accounts VALUES('au_default','active'),('au_selected','active'),('au_other','active');
    INSERT INTO auth_users VALUES('user_1','au_default');
    INSERT INTO account_memberships VALUES
      ('au_default','user_1','active'),('au_selected','user_1','active'),('au_other','user_2','active');
  `);
  const db = d1(sqlite);
  assert.equal(await resolveStudioAccountIdForUser(db, 'user_1'), 'au_default');
  assert.equal(await resolveStudioAccountIdForUser(db, 'user_1', 'au_selected'), 'au_selected');
  assert.equal(await resolveStudioAccountIdForUser(db, 'user_1', 'au_other'), null);
});
