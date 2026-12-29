import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadModelFacts } from './model-pricing.js';
import { handleAgentControlRequest } from './agent-control-service.js';
import { handleStudioAgentSettings } from './studio-agents-settings.js';

const migration = fs.readFileSync(new URL('../migrations/1501_model_pricing_authority.sql', import.meta.url), 'utf8');
function fixture(t) {
  const raw = new DatabaseSync(':memory:'); t.after(() => raw.close());
  raw.exec(`CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE);
    CREATE TABLE agentsam_model_catalog(model_key TEXT UNIQUE, provider TEXT, context_window INT, max_output_tokens INT, is_active INT DEFAULT 1);
    CREATE TABLE agentsam_model_pricing(id TEXT PRIMARY KEY, provider TEXT NOT NULL, model_key TEXT NOT NULL, pricing_kind TEXT NOT NULL DEFAULT 'standard',
      currency TEXT NOT NULL DEFAULT 'USD', input_rate_per_mtok REAL NOT NULL DEFAULT 0, output_rate_per_mtok REAL NOT NULL DEFAULT 0,
      cache_read_rate_per_mtok REAL NOT NULL DEFAULT 0, cache_write_5m_rate_per_mtok REAL NOT NULL DEFAULT 0, cache_write_1h_rate_per_mtok REAL NOT NULL DEFAULT 0,
      fast_mode_input_rate_per_mtok REAL, fast_mode_output_rate_per_mtok REAL, supports_prompt_cache INT DEFAULT 0, supports_fast_mode INT DEFAULT 0,
      effective_from TEXT NOT NULL, effective_to TEXT, is_active INT NOT NULL DEFAULT 1, source_url TEXT, source_label TEXT, notes TEXT, updated_at TEXT,
      long_ctx_threshold_tokens INT, long_ctx_input_rate_per_mtok REAL, long_ctx_output_rate_per_mtok REAL, modality TEXT, billing_unit TEXT,
      rate_card_json TEXT NOT NULL DEFAULT '{}', source_verified_at TEXT, UNIQUE(provider,model_key,pricing_kind,effective_from));
    CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY, approval_mode TEXT DEFAULT 'ask', max_cost_per_call_usd REAL, max_cost_per_session_usd REAL, version INT DEFAULT 1, updated_at TEXT);
    CREATE TABLE account_passkeys(id TEXT PRIMARY KEY, account_id TEXT);
    INSERT INTO agentsam_account_policy(account_id,max_cost_per_call_usd,max_cost_per_session_usd) VALUES('a',2,5);
    INSERT INTO agentsam_model_catalog VALUES('gpt-6.2-sol','openai',1050000,128000,1);
    INSERT INTO agentsam_model_pricing(id,provider,model_key,input_rate_per_mtok,output_rate_per_mtok,cache_read_rate_per_mtok,effective_from,long_ctx_threshold_tokens,long_ctx_input_rate_per_mtok,long_ctx_output_rate_per_mtok,rate_card_json)
      VALUES('o','openai','gpt-6.2-sol',2,10,0.1,'2026-12-05 00:00:00',272000,4,15,'{"standard":{"short":{"cache_write_30m":2.5}},"fast":{"short":{"input":4,"output":20}}}');
    INSERT INTO agentsam_model_pricing(id,provider,model_key,input_rate_per_mtok,output_rate_per_mtok,effective_from,effective_to)
      VALUES('past','anthropic','claude-opus-5-6',99,99,'2020-01-01 00:00:00','2020-02-01 00:00:00'),('future','anthropic','claude-opus-5-6',77,77,'2999-01-01 00:00:00',NULL);`);
  raw.exec(migration);
  const db = { prepare(sql) { const bind = (...p) => ({
    first: async () => raw.prepare(sql).get(...p) ?? null, all: async () => ({ results: raw.prepare(sql).all(...p) }),
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }) }); return { bind, ...bind() }; } };
  return { raw, db };
}

test('D1 decides the price: current row only, provider aliases, dated snapshots, tiers', async (t) => {
  const { raw, db } = fixture(t);
  raw.exec("UPDATE agentsam_model_pricing SET effective_from='2020-03-01 00:00:00' WHERE effective_from='2026-12-28 00:00:00'");
  assert.equal((await loadModelFacts(db, 'anthropic:claude-opus-5-6')).pricing.input, 4);
  assert.equal((await loadModelFacts(db, 'anthropic:claude-opus-5-6-20261101')).pricing.output, 20);
  assert.equal((await loadModelFacts(db, 'gemini:gemini-3-flash-preview')).pricing.input, 1);
  assert.equal((await loadModelFacts(db, 'grok:grok-4.7')).pricing.thresholds[0].multipliers.output, 2);
  assert.equal((await loadModelFacts(db, 'cloudflare:@cf/qwen/qwen3.8-27b')).pricing.cached_input, 0.45);
  // A model the SDK has never heard of works from its rows alone.
  const sol = await loadModelFacts(db, 'openai:gpt-6.2-sol');
  assert.deepEqual([sol.context_window, sol.max_output_tokens, sol.pricing.cache_write, sol.pricing.service_tier_multipliers.fast], [1050000, 128000, 2.5, 2]);
  // Changing a row changes the price, with no release.
  raw.exec("UPDATE agentsam_model_pricing SET input_rate_per_mtok=3 WHERE model_key='claude-opus-5-6' AND is_active=1");
  assert.equal((await loadModelFacts(db, 'anthropic:claude-opus-5-6')).pricing.input, 3);
  // No row: published reference. Nothing published: no price.
  raw.exec("DELETE FROM agentsam_model_pricing WHERE model_key='muse-ember-1.1'");
  assert.equal((await loadModelFacts(db, 'meta:muse-ember-1.1')).pricing.input, 0.07);
  assert.equal(await loadModelFacts(db, 'meta:unknown'), null);
});

test('an install without the tables uses published prices; other database errors surface', async () => {
  const failing = (message) => ({ prepare: () => ({ bind: () => ({ first: async () => { throw new Error(message); } }) }) });
  assert.equal((await loadModelFacts(failing('D1_ERROR: no such table: agentsam_model_pricing'), 'anthropic:claude-opus-5-6')).pricing.input, 4);
  await assert.rejects(loadModelFacts(failing('D1_ERROR: network'), 'anthropic:claude-opus-5-6'), /network/);
});

test('the spend policy route returns the model facts the client prices with', async (t) => {
  const { db } = fixture(t);
  const get = async (query) => (await handleAgentControlRequest(new Request(`https://x.test/api/agent-control/v1/spend-policy${query}`), { DB: db }, 'a')).json();
  assert.equal('model' in await get(''), false);
  const body = await get('?model_key=openai%3Agpt-6.2-sol');
  assert.equal(body.policy.max_cost_per_call_usd, 2);
  assert.equal(body.model.pricing.output, 10);
});

test('spend limits are readable and editable in agent policy', async (t) => {
  const { db } = fixture(t);
  const put = async (body) => (await handleStudioAgentSettings(new Request('https://x.test/api/settings/agents/policy', {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://x.test' }, body: JSON.stringify(body) }), { DB: db }, 'a')).json();
  assert.deepEqual([(await put({ maxCostPerCallUsd: 1 })).policy.maxCostPerCallUsd, (await put({ maxCostPerSessionUsd: 0 })).policy.maxCostPerSessionUsd], [1, 0]);
  assert.equal((await put({ maxCostPerCallUsd: -1 })).error, 'agent_policy_invalid');
  assert.equal((await put({ maxCostPerCallUsd: '5' })).error, 'agent_policy_invalid');
});
