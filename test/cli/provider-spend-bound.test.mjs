import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpendController, costUnits } from '../../src/agent/spend-control.js';
import { createProviderAdapter } from '../../src/providers/index.js';
import { discoverCloudflareModels, discoverMetaModels } from '../../protocol/models/discovery.mjs';
import { resolveProviderPricing } from '../../src/models/provider-pricing.js';

const record = (over = {}) => ({
  model_key: 'cloudflare:@cf/openai/gpt-oss-120b', provider: 'cloudflare', provider_model_id: '@cf/openai/gpt-oss-120b',
  context_window: 131072, max_output_tokens: 32768, reasoning_efforts: ['auto'], service_tiers: ['default'], capabilities: {}, pricing: null, ...over,
});
const limits = (call, session) => ({ max_cost_per_call_usd: call, max_cost_per_session_usd: session });
function fixture(policy, { modelRecord = record(), usage = { prompt_tokens: 100, completion_tokens: 10 }, fail = false } = {}) {
  let committed = 0, calls = 0; const admitted = [];
  const spendControl = createSpendController({
    loadPolicy: async () => policy,
    reserve(units, limit, request) { if (committed + units > limit) throw new Error('spend_session_limit_exceeded'); committed += units; admitted.push({ units, request }); return { units }; },
    settle(reservation, actual) { committed += actual - reservation.units; },
  });
  const provider = createProviderAdapter({
    modelRecord, spendControl, credential: { value: 'token', account_id: 'acct' },
    fetchImpl: async () => {
      calls++;
      if (fail) throw new Error('transport_failure');
      return { ok: true, status: 200, async json() { return { id: 'r1', choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }], ...(usage ? { usage } : {}) }; } };
    },
  });
  return { provider, committed: () => committed, calls: () => calls, admitted };
}
const args = { input: 'hello', maxOutputTokens: 1000 };

test('Workers AI models carry a sourced published price; unknown models do not', () => {
  const price = resolveProviderPricing(record());
  assert.equal(price.input, 0.35); assert.equal(price.output, 0.75);
  assert.match(price.source, /developers\.cloudflare\.com\/workers-ai/);
  assert.equal(resolveProviderPricing(record({ provider_model_id: '@cf/unknown/model' })), null);
});

test('a capped Cloudflare call is admitted at a context-window bound and settles to measured usage', async () => {
  const f = fixture(limits(2, 5));
  const result = await f.provider.create(args);
  assert.equal(f.calls(), 1);
  const bound = (131072 * 0.35 + 1000 * 0.75) / 1e6;
  assert.equal(f.admitted[0].units, costUnits(bound));
  const actual = (100 * 0.35 + 10 * 0.75) / 1e6;
  assert.ok(Math.abs(result.cost.total_usd - actual) < 1e-12);
  assert.equal(f.committed(), costUnits(result.cost.total_usd));
});

test('caps still decline: call limit, session limit, missing output maximum, unpriced model, missing context window', async () => {
  const tiny = fixture(limits(0.001, 5));
  await assert.rejects(tiny.provider.create(args), e => e.code === 'spend_call_limit_exceeded' && /per-call spend limit/.test(e.message)); assert.equal(tiny.calls(), 0);
  const session = fixture(limits(2, 0.00001));
  await assert.rejects(session.provider.create(args), /spend_session_limit_exceeded/); assert.equal(session.calls(), 0);
  const noMax = fixture(limits(2, 5));
  await assert.rejects(noMax.provider.create({ input: 'hello' }), e => e.code === 'spend_output_limit_required' && /maximum output/.test(e.message)); assert.equal(noMax.calls(), 0);
  const unpriced = fixture(limits(2, 5), { modelRecord: record({ provider_model_id: '@cf/unknown/model' }) });
  await assert.rejects(unpriced.provider.create(args), e => e.code === 'spend_provider_bound_unavailable' && /no verified price/.test(e.message)); assert.equal(unpriced.calls(), 0);
  const noWindow = fixture(limits(2, 5), { modelRecord: record({ context_window: null }) });
  await assert.rejects(noWindow.provider.create(args), e => e.code === 'spend_cost_bound_unavailable'); assert.equal(noWindow.calls(), 0);
});

test('ambiguous billing keeps the reservation: provider failure or missing usage never settles at zero', async () => {
  const failed = fixture(limits(2, 5), { fail: true });
  await assert.rejects(failed.provider.create(args), /transport_failure/); assert.ok(failed.committed() > 0);
  const noUsage = fixture(limits(2, 5), { usage: null });
  await assert.rejects(noUsage.provider.create(args), e => e.code === 'spend_provider_usage_unavailable' && /did not report token usage/.test(e.message)); assert.ok(noUsage.committed() > 0);
});

test('uncapped accounts and other providers keep their prior behavior', async () => {
  const free = fixture(limits(null, null));
  await free.provider.create({ input: 'hello' }); assert.equal(free.calls(), 1); assert.equal(free.admitted.length, 0);
  const other = fixture(limits(2, 5), { modelRecord: { ...record(), provider: 'ollama', provider_model_id: 'llama3', model_key: 'ollama:llama3' } });
  await other.provider.create(args).catch(() => {}); // local inference bills nothing, so a cap never blocks it
  assert.equal(other.calls(), 1); assert.equal(other.admitted.length, 0);
});

test('credential-scoped Workers AI discovery supplies the documented spend bound without a synthetic model record', async () => {
  const discovery = await discoverCloudflareModels('token', 'acct', async () => ({
    ok: true, status: 200, async json() { return { success: true, result: [
      { name: '@cf/openai/gpt-oss-120b', task: { name: 'Text Generation' } },
      { name: '@cf/unknown/model', task: { name: 'Text Generation' } },
    ] }; },
  }));
  assert.equal(discovery.ok, true);
  const model = discovery.models[0];
  assert.equal(model.context_window, 128_000);
  assert.equal(model.context_window_source, 'sdk_reference');
  assert.match(model.source.fallback.url, /\/gpt-oss-120b\//);
  assert.equal(model.max_output_tokens, null); // no invented model output maximum
  const admitted = fixture(limits(2, 5), { modelRecord: model });
  await admitted.provider.create(args);
  assert.equal(admitted.calls(), 1);
  assert.equal(admitted.admitted[0].units, costUnits((128_000 * 0.35 + 1000 * 0.75) / 1e6));
  const denied = fixture(limits(0.001, 5), { modelRecord: model });
  await assert.rejects(denied.provider.create(args), e => e.code === 'spend_call_limit_exceeded');
  assert.equal(denied.calls(), 0);
  const unknown = discovery.models[1];
  assert.equal(unknown.context_window, null);
  const unbounded = fixture(limits(2, 5), { modelRecord: unknown });
  await assert.rejects(unbounded.provider.create(args), e => e.code === 'spend_provider_bound_unavailable');
  assert.equal(unbounded.calls(), 0);
});

test('Meta Ember carries sourced pricing and a capped Responses call settles from Responses usage', async () => {
  const price = resolveProviderPricing({ provider: 'meta', provider_model_id: 'muse-ember-1.1' });
  assert.equal(price.input, 0.07); assert.equal(price.cached_input, 0.002); assert.equal(price.output, 0.35);
  assert.match(price.source, /dev\.meta\.ai\/docs\/pricing-rate-limits/);
  const ember10 = resolveProviderPricing({ provider: 'meta', provider_model_id: 'muse-ember-1.0' });
  assert.equal(ember10.thresholds[0].input_tokens_gt, 200_000);
  assert.equal(ember10.thresholds[0].multipliers.input, 3);

  const discovery = await discoverMetaModels('token', async () => ({
    ok: true, status: 200, async json() { return { data: [{ id: 'muse-ember-1.1' }] }; },
  }));
  const model = discovery.models[0];
  assert.equal(model.context_window, 1_048_576);
  assert.equal(model.max_output_tokens, 524_288);

  let committed = 0, calls = 0; const admitted = [];
  const spendControl = createSpendController({
    loadPolicy: async () => limits(2, 5),
    reserve(units, limit, request) { if (committed + units > limit) throw new Error('spend_session_limit_exceeded'); committed += units; admitted.push({ units, request }); return { units }; },
    settle(reservation, actual) { committed += actual - reservation.units; },
  });
  const provider = createProviderAdapter({
    modelRecord: model, spendControl, credential: { value: 'token' },
    fetchImpl: async () => {
      calls++;
      return { ok: true, status: 200, headers: { get: () => null }, async json() { return {
        id: 'resp_1', status: 'completed', model: 'muse-ember-1.1',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] }],
        usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 3 } },
      }; } };
    },
  });
  const result = await provider.create(args);
  assert.equal(calls, 1);
  assert.equal(admitted[0].units, costUnits((1_048_576 * 0.07 + 1000 * 0.35) / 1e6));
  const actual = (60 * 0.07 + 40 * 0.002 + 10 * 0.35) / 1e6;
  assert.ok(Math.abs(result.cost.total_usd - actual) < 1e-12);
  assert.equal(committed, costUnits(result.cost.total_usd));
  // Separately billed provider tools are not covered by the token bound.
  await assert.rejects(provider.create({ ...args, tools: [{ type: 'web_search' }] }),
    e => e.code === 'spend_billing_surface_unbounded' && /bills separately/.test(e.message));
  assert.equal(calls, 1);
});

// One capped call per provider: the reservation follows the provider's own count and
// settles to billed usage, including cache writes and thinking tokens.
for (const row of [
  { id: 'claude-opus-5-6', provider: 'anthropic', count: { input_tokens: 10_000 }, countPath: /\/messages\/count_tokens$/,
    reply: { id: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 1000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 4000, output_tokens: 100 } },
    rate: [5, 20], actual: (1000 * 4 + 5000 * 0.2 + 4000 * 5 + 100 * 20) / 1e6 },
  { id: 'gemini-4-neon', provider: 'gemini', asOf: '2026-12-29T00:00:00Z', count: { totalTokens: 10_000 }, countPath: /:countTokens\?/,
    reply: { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 10_000, candidatesTokenCount: 60, thoughtsTokenCount: 40 } },
    rate: [3, 15], actual: (10_000 * 3 + 100 * 15) / 1e6 },
  { id: 'gemini-4-neon', provider: 'gemini', asOf: '2027-01-12T00:00:00Z', count: { totalTokens: 10_000 }, countPath: /:countTokens\?/,
    reply: { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 10_000, candidatesTokenCount: 60, thoughtsTokenCount: 40 } },
    rate: [3.75, 15], actual: (10_000 * 3 + 100 * 15) / 1e6 },
]) {
  test(`${row.provider}${row.asOf ? ' ('+row.asOf.slice(0,10)+')' : ''}: a 1M-context model runs under a $2 call cap at its counted size`, async () => {
    for (const countFails of [false, true]) {
      let committed = 0; const admitted = [], urls = [];
      const spendControl = createSpendController({
        loadPolicy: async () => limits(2, 5),
        reserve(units, limit, request) { committed += units; admitted.push({ units, request }); return { units }; },
        settle(reservation, actual) { committed += actual - reservation.units; },
      });
      const provider = createProviderAdapter({
        modelRecord: record({ provider: row.provider, provider_model_id: row.id, model_key: `${row.provider}:${row.id}`, context_window: 1_000_000,
          ...(row.asOf ? {pricing:resolveProviderPricing({provider:row.provider,provider_model_id:row.id},{asOf:row.asOf})} : {}) }),
        spendControl, credential: { value: 'token' },
        fetchImpl: async (url) => {
          urls.push(url);
          const counting = row.countPath.test(url);
          return { ok: !(counting && countFails), status: counting && countFails ? 500 : 200, async json() { return counting ? row.count : row.reply; } };
        },
      });
      if (countFails) {
        // Falls back to the full window, which these models cannot fit under the cap.
        await assert.rejects(provider.create(args), e => e.code === 'spend_call_limit_exceeded');
        assert.equal(urls.length, 1);
        continue;
      }
      const result = await provider.create(args);
      assert.equal(admitted[0].request.bound, 'provider_count');
      assert.equal(admitted[0].units, costUnits((11_012 * row.rate[0] + 1000 * row.rate[1]) / 1e6));
      assert.ok(Math.abs(result.cost.total_usd - row.actual) < 1e-12);
      assert.equal(committed, costUnits(result.cost.total_usd));
    }
  });
}

test('published Claude, Gemini and Grok prices resolve, including dated snapshots and long-context tiers', () => {
  const price = (provider, id) => resolveProviderPricing({ provider, provider_model_id: id });
  assert.equal(price('anthropic', 'claude-haiku-4-5-20251001').input, 1);
  assert.equal(price('anthropic', 'claude-fable-5-2').output, 40);
  assert.equal(price('anthropic', 'claude-haiku-5-5').thresholds[0].input_tokens_gt, 100_000);
  assert.equal(price('gemini', 'gemini-3.1-pro-preview').thresholds[0].multipliers.output, 1.5);
  assert.equal(price('xai', 'grok-4.7').input, 2); assert.equal(price('grok', 'grok-4.7').input, 2);
  assert.equal(price('anthropic', 'claude-unknown'), null);
});

test('a short prompt with a long reply allowance is admitted', async () => {
  const admitted = [];
  const spendControl = createSpendController({ loadPolicy: async () => limits(2, 5), reserve(units) { admitted.push(units); return { units }; }, settle() {} });
  const provider = createProviderAdapter({
    modelRecord: record({ provider: 'anthropic', provider_model_id: 'claude-opus-5-6', model_key: 'anthropic:claude-opus-5-6', context_window: 1_000_000 }),
    spendControl, credential: { value: 'token' },
    fetchImpl: async (url) => ({ ok: true, status: 200, async json() { return /count_tokens$/.test(url) ? { input_tokens: 14 } : { id: 'm', stop_reason: 'end_turn', content: [], usage: { input_tokens: 14, output_tokens: 3 } }; } }),
  });
  await provider.create({ input: 'hi', maxOutputTokens: 32_768 });
  assert.equal(admitted[0], costUnits((527 * 5 + 32_768 * 20) / 1e6));
});

test('the server price and size win over the client reference, and fill what it lacks', async () => {
  const admitted = [];
  const pricing = { input: 9, cached_input: 9, cache_write: 0, output: 9, thresholds: [], service_tier_multipliers: { default: 1 } };
  const spendControl = createSpendController({ loadPolicy: async () => limits(2, 5), loadModel: async () => ({ pricing, context_window: 1000, max_output_tokens: 4096 }),
    reserve(units) { admitted.push(units); return { units }; }, settle() {} });
  const provider = createProviderAdapter({
    modelRecord: record({ provider_model_id: '@cf/unknown/model', model_key: 'cloudflare:@cf/unknown/model', context_window: null }), spendControl, credential: { value: 't', account_id: 'acct' },
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return { id: 'r', choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } }; } }),
  });
  const result = await provider.create(args);
  assert.equal(admitted[0], costUnits((1000 * 9 + 1000 * 9) / 1e6));
  assert.equal(result.cost.total_usd, (20 * 9) / 1e6);
});
