import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleStudioAgentResources } from './studio-agent-resources.js';
import { AGENT_PROFILE_SCHEMA } from './studio-agent-profile.fixture.mjs';

function d1(sqlite) {
  return { prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let args = [];
    const api = {
      bind(...a) { args = a; return api; },
      async all() { return { results: stmt.all(...args) }; },
      async first() { return stmt.get(...args) ?? null; },
      async run() { return { meta: { changes: Number(stmt.run(...args).changes) } }; },
    };
    return api;
  } };
}

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(AGENT_PROFILE_SCHEMA);
  db.exec(`CREATE TABLE terminal_instances (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, provider TEXT, substrate TEXT, status TEXT);
    CREATE TABLE agentsam_service_registry (service_name TEXT PRIMARY KEY, metadata_json TEXT);
    CREATE TABLE user_secrets (id TEXT PRIMARY KEY, account_id TEXT, secret_name TEXT, secret_value_encrypted TEXT NOT NULL,
      secret_type TEXT, kind TEXT, description TEXT, service_name TEXT, is_active INTEGER DEFAULT 1, metadata_json TEXT DEFAULT '{}',
      updated_at INTEGER, vault_id TEXT);
    INSERT INTO terminal_instances VALUES ('tinst_a','acct_1','VM','google_cloud','vm','ready'),('tinst_b','acct_2','Other','local','host','ready');
    INSERT INTO agentsam_service_registry VALUES ('openai','{}'),('internal-svc','{"internal":true}');
    INSERT INTO user_secrets (id,account_id,secret_name,secret_value_encrypted,service_name) VALUES
      ('s1','acct_1','main','x','openai'),('s2','acct_1','hidden','x','internal-svc'),('s3','acct_2','theirs','x','openai');`);
  for (const id of ['asp_one', 'asp_two']) db.prepare(`INSERT INTO agentsam_subagent_profile
    (id,ownership_scope,account_id,slug,display_name,job_title,specialty,instructions_markdown)
    VALUES (?,'account','acct_1',?,?,'a','b','instructions')`).run(id, id, id);
  return { env: { DB: d1(db) }, db };
}
const call = async (env, method, path, body, account = 'acct_1') => {
  const res = await handleStudioAgentResources(new Request('https://x.test/api/settings/agents/' + path, {
    method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, account);
  return { status: res.status, body: await res.json() };
};

test('each agent keeps its own environment on an account-owned machine', async () => {
  const { env } = setup();
  const saved = await call(env, 'PUT', 'asp_one/environment', { instanceId: 'tinst_a', workdir: '/work/one', repositories: ['owner/repo'], variables: { NODE_ENV: 'production' } });
  assert.equal(saved.status, 200);
  assert.match(saved.body.environment.id, /^env_/);
  assert.equal((await call(env, 'GET', 'asp_two/environment')).body.environment, null);
  assert.equal((await call(env, 'GET', 'asp_one/environment')).body.instances.length, 1);
  assert.equal((await call(env, 'PUT', 'asp_one/environment', { instanceId: 'tinst_b' })).body.error, 'instance_not_found');
  assert.equal((await call(env, 'PUT', 'asp_one/environment', { variables: { OPENAI_API_KEY: 'x' } })).body.error, 'secret_belongs_in_vault');
  assert.equal((await call(env, 'GET', 'asp_one/environment', undefined, 'acct_2')).status, 404);
});

test('each agent gets one vault, and a secret sits in at most one', async () => {
  const { env, db } = setup();
  const one = await call(env, 'POST', 'asp_one/vault', {});
  assert.equal(one.status, 201);
  assert.equal((await call(env, 'POST', 'asp_one/vault', {})).body.vault.id, one.body.vault.id);
  await call(env, 'POST', 'asp_two/vault', {});
  assert.deepEqual(one.body.available.map((s) => s.id), ['s1']);
  assert.equal((await call(env, 'PUT', 'asp_one/vault', { secretId: 's1', attached: true })).body.secrets[0].id, 's1');
  assert.equal((await call(env, 'PUT', 'asp_two/vault', { secretId: 's1', attached: true })).status, 404);
  assert.equal((await call(env, 'PUT', 'asp_one/vault', { secretId: 's3', attached: true })).status, 404);
  assert.equal((await call(env, 'PUT', 'asp_one/vault', { secretId: 's1', attached: false })).body.secrets.length, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM user_secrets WHERE secret_value_encrypted=''").get().n, 2);
});
