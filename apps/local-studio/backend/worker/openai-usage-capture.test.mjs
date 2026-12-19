import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { captureOpenAIUsage, priceOpenAIUsage } from './openai-usage-capture.js';

function makeEnv(extra = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agentsam_model_pricing (provider TEXT, model_key TEXT, pricing_kind TEXT, is_active INT, effective_from TEXT,
      input_rate_per_mtok REAL, output_rate_per_mtok REAL, cache_read_rate_per_mtok REAL, long_ctx_threshold_tokens INT,
      long_ctx_input_rate_per_mtok REAL, long_ctx_output_rate_per_mtok REAL);
    CREATE TABLE agentsam_usage_events (id TEXT PRIMARY KEY, account_id TEXT, source_client TEXT, usage_kind TEXT, provider TEXT, model_key TEXT,
      provider_request_id TEXT, actual_service_tier TEXT, event_type TEXT, input_tokens INT, cached_input_tokens INT, output_tokens INT,
      reasoning_tokens INT, total_tokens INT, cost_usd REAL, cost_basis TEXT, status TEXT, reason TEXT, ref_table TEXT, ref_id TEXT, created_at_unix INT);
    INSERT INTO agentsam_model_pricing VALUES ('openai','gpt-5.6-terra','standard',1,'2026-01-01',2,12,0.2,272000,4,18);`);
  const wrap = d => ({ prepare: sql => { const st = d.prepare(sql); return { bind: (...a) => ({ first: async () => st.get(...a) ?? null, run: async () => st.run(...a) }) }; } });
  return { env: { DB: wrap(db), OPENAI_API_KEY: 'sk-test', ...extra }, db };
}
const body = { model: 'gpt-5.6-terra-2026-12-01', service_tier: 'default', completed_at: 1797000000,
  usage: { input_tokens: 456, output_tokens: 581, total_tokens: 1037, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 198 } } };
const ok = async () => Response.json(body);

test('prices a response.completed and records one usage row, idempotently', async () => {
  const { env, db } = makeEnv();
  const a = await captureOpenAIUsage(env, { accountId: 'acct', responseId: 'resp_abcdef123456', ledgerId: 'whe_1', fetchImpl: ok });
  assert.equal(a.captured, true);
  assert.ok(Math.abs(a.cost_usd - 0.007884) < 1e-9);
  const row = db.prepare('SELECT * FROM agentsam_usage_events').get();
  assert.equal(row.model_key, 'gpt-5.6-terra'); assert.equal(row.reasoning_tokens, 198); assert.equal(row.ref_id, 'whe_1'); assert.equal(row.cost_basis, 'api_metered');
  const b = await captureOpenAIUsage(env, { accountId: 'acct', responseId: 'resp_abcdef123456', fetchImpl: ok });
  assert.equal(b.reason, 'already_recorded');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agentsam_usage_events').get().c, 1);
});

test('unbound key, http failure and unpriced model degrade without throwing', async () => {
  const { env } = makeEnv({ OPENAI_API_KEY: '' });
  assert.equal((await captureOpenAIUsage(env, { accountId: 'a', responseId: 'resp_abcdef123456', fetchImpl: ok })).reason, 'openai_api_key_unbound');
  const e2 = makeEnv();
  assert.equal((await captureOpenAIUsage(e2.env, { accountId: 'a', responseId: 'resp_abcdef123456', fetchImpl: async () => new Response('', { status: 404 }) })).reason, 'openai_fetch_http_404');
  const un = await captureOpenAIUsage(e2.env, { accountId: 'a', responseId: 'resp_zzzzzzzz9999', fetchImpl: async () => Response.json({ ...body, model: 'mystery-model' }) });
  assert.equal(un.captured, true); assert.equal(un.priced, false); assert.equal(un.cost_usd, 0);
});

test('long-context and cached tokens use their own rates', () => {
  const p = { input_rate_per_mtok: 2, output_rate_per_mtok: 12, cache_read_rate_per_mtok: 0.2, long_ctx_threshold_tokens: 1000, long_ctx_input_rate_per_mtok: 4, long_ctx_output_rate_per_mtok: 18 };
  assert.ok(Math.abs(priceOpenAIUsage(p, { input_tokens: 2000, output_tokens: 1000, input_tokens_details: { cached_tokens: 1000 } }) - (1000 * 4 + 1000 * 0.2 + 1000 * 18) / 1e6) < 1e-12);
});
