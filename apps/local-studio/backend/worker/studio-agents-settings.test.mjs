import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleStudioAgentSettings } from './studio-agents-settings.js';

import { AGENT_PROFILE_SCHEMA as SCHEMA } from "./studio-agent-profile.fixture.mjs";

function d1(sqlite) {
  return { prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let args = [];
    const api = {
      bind(...a) { args = a; return api; },
      async all() { return { results: stmt.all(...args) }; },
      async first() { return stmt.get(...args) ?? null; },
      async run() { const r = stmt.run(...args); return { meta: { changes: Number(r.changes) } }; },
    };
    return api;
  } };
}

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA);
  sqlite.prepare(`INSERT INTO agentsam_subagent_profile (id,ownership_scope,account_id,slug,display_name,job_title,specialty,instructions_markdown)
    VALUES ('agt_geaux_platform','platform',NULL,'geaux','Geaux','Lead','general','Lead the work.')`).run();
  return { env: { DB: d1(sqlite) }, sqlite };
}
const call = (env, method, path, body) => handleStudioAgentSettings(
  new Request('https://x.test' + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, 'acct_1');

test('lists platform templates and account agents against the rebuilt table', async () => {
  const { env } = setup();
  const res = await call(env, 'GET', '/api/settings/agents');
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.templates[0].slug, 'geaux');
  assert.equal(json.templates[0].readOnly, true);
  assert.deepEqual(json.agents, []);
});

test('create, update, disable and archive an account agent', async () => {
  const { env, sqlite } = setup();
  const body = { name: 'Reviewer', slug: 'reviewer', description: 'Reviews', instructions: 'Review every change carefully.', modelId: 'm1', allowedTools: ['read_*'], reasoningEffort: 'high', maxConcurrentThreads: 3 };
  const created = await call(env, 'POST', '/api/settings/agents', body);
  assert.equal(created.status, 201);
  const { agentId } = await created.json();
  let list = await (await call(env, 'GET', '/api/settings/agents')).json();
  assert.equal(list.agents.length, 1);
  assert.equal(list.agents[0].modelId, 'm1');
  assert.equal(list.agents[0].reasoningEffort, 'high');
  assert.equal(list.agents[0].maxConcurrentThreads, 3);
  assert.deepEqual(list.agents[0].allowedTools, ['read_*']);

  const upd = await call(env, 'PUT', `/api/settings/agents/${agentId}`, { ...body, name: 'Reviewer 2', active: false, runInBackground: true, maxConcurrentThreads: 5 });
  assert.equal(upd.status, 200);
  list = await (await call(env, 'GET', '/api/settings/agents')).json();
  assert.equal(list.agents[0].name, 'Reviewer 2');
  assert.equal(list.agents[0].active, false);
  assert.equal(list.agents[0].runInBackground, true);
  assert.equal(list.agents[0].maxConcurrentThreads, 5);
  assert.equal(list.agents[0].version, 2);

  assert.equal((await call(env, 'DELETE', `/api/settings/agents/${agentId}`)).status, 200);
  list = await (await call(env, 'GET', '/api/settings/agents')).json();
  assert.equal(list.agents.length, 0);
  assert.equal(sqlite.prepare('SELECT status FROM agentsam_subagent_profile WHERE id=?').get(agentId).status, 'archived');
});

test('platform templates are never writable from account settings', async () => {
  const { env } = setup();
  const res = await call(env, 'PUT', '/api/settings/agents/agt_geaux_platform', { name: 'Hacked', slug: 'geaux', description: '', instructions: 'Overwrite platform agent.' });
  assert.equal(res.status, 404);
  assert.equal((await call(env, 'DELETE', '/api/settings/agents/agt_geaux_platform')).status, 404);
});
