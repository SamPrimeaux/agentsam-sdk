import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpendController, costUnits } from '../../src/agent/spend-control.js';
import { createProviderAdapter } from '../../src/providers/index.js';
import { discoverCloudflareModels, discoverMetaModels, discoverGeminiModels } from '../../protocol/models/discovery.mjs';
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
  await assert.rejects(other.provider.create(args), e => e.code === 'spend_provider_bound_unavailable'); assert.equal(other.calls(), 0);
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

test('Gemini Helium uses published Standard pricing with thinking tokens included in settlement', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 27));
  const modelRecord = record({ provider: 'gemini', provider_model_id: 'gemini-helium',
    model_key: 'gemini:gemini-helium', context_window: 1048576, max_output_tokens: 65536 });
  const price = resolveProviderPricing(modelRecord);
  assert.equal(price.input, 1.5); assert.equal(price.cached_input, 0.075); assert.equal(price.output, 7.5);
  assert.match(price.source, /aistudio\.google\.com\/docs\/pricing#gemini-helium/);
  let committed = 0, calls = 0, metadata = { promptTokenCount: 100, candidatesTokenCount: 10,
    cachedContentTokenCount: 20, thoughtsTokenCount: 50 };
  const spendControl = createSpendController({
    loadPolicy: async () => limits(2, 10),
    reserve(units) { committed += units; return { units }; },
    settle(reservation, actual) { committed += actual - reservation.units; },
  });
  const provider = createProviderAdapter({ modelRecord, spendControl, credential: { value: 'test' },
    fetchImpl: async (_url, init) => {
      calls++;
      assert.equal(JSON.parse(init.body).generationConfig.maxOutputTokens, 1000);
      return { ok: true, async json() { return { responseId: 'g1', candidates: [{ content: {
        role: 'model', parts: [{ text: 'done' }] }, finishReason: 'STOP' }], usageMetadata: metadata }; } };
    } });
  const result = await provider.create(args);
  const actual = (80 * 1.5 + 20 * 0.075 + 60 * 7.5) / 1e6;
  assert.equal(calls, 1);
  assert.equal(result.usage_delta.output_tokens, 60);
  assert.equal(result.usage_delta.reasoning_tokens, 50);
  assert.ok(Math.abs(result.cost.total_usd - actual) < 1e-12);
  assert.equal(committed, costUnits(actual));
  metadata = { promptTokenCount: 100 };
  await assert.rejects(provider.create(args), e => e.code === 'spend_provider_usage_unavailable');
  assert.equal(calls, 2);
  assert.ok(committed > costUnits(actual));
  assert.equal(resolveProviderPricing({ ...modelRecord, provider_model_id: 'gemini-unknown' }), null);
  t.mock.method(Date, 'now', () => Date.UTC(2027, 0, 12));
  assert.equal(resolveProviderPricing(modelRecord), null);
});

test('Helium discovery supplies only observed availability and documented capability bounds', async () => {
  const discovery=await discoverGeminiModels('test',async()=>({ok:true,json:async()=>({models:[
    {name:'models/gemini-helium',displayName:'Gemini Helium',supportedGenerationMethods:['generateContent']}
  ]})}));
  assert.equal(discovery.ok,true);
  const model=discovery.models[0];
  assert.equal(model.context_window,1048576);
  assert.equal(model.context_window_source,'sdk_reference');
  assert.equal(model.capabilities.reasoning_effort,true);
  assert.deepEqual(model.reasoning_efforts,['minimal','low','medium','high','xhigh']);
});
