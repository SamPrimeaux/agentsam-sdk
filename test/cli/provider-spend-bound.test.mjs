import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpendController, costUnits } from '../../src/agent/spend-control.js';
import { createProviderAdapter } from '../../src/providers/index.js';
import { discoverCloudflareModels } from '../../protocol/models/discovery.mjs';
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
  await assert.rejects(tiny.provider.create(args), /spend_call_limit_exceeded/); assert.equal(tiny.calls(), 0);
  const session = fixture(limits(2, 0.00001));
  await assert.rejects(session.provider.create(args), /spend_session_limit_exceeded/); assert.equal(session.calls(), 0);
  const noMax = fixture(limits(2, 5));
  await assert.rejects(noMax.provider.create({ input: 'hello' }), /spend_output_limit_required/); assert.equal(noMax.calls(), 0);
  const unpriced = fixture(limits(2, 5), { modelRecord: record({ provider_model_id: '@cf/unknown/model' }) });
  await assert.rejects(unpriced.provider.create(args), /spend_provider_bound_unavailable/); assert.equal(unpriced.calls(), 0);
  const noWindow = fixture(limits(2, 5), { modelRecord: record({ context_window: null }) });
  await assert.rejects(noWindow.provider.create(args), /spend_cost_bound_unavailable/); assert.equal(noWindow.calls(), 0);
});

test('ambiguous billing keeps the reservation: provider failure or missing usage never settles at zero', async () => {
  const failed = fixture(limits(2, 5), { fail: true });
  await assert.rejects(failed.provider.create(args), /transport_failure/); assert.ok(failed.committed() > 0);
  const noUsage = fixture(limits(2, 5), { usage: null });
  await assert.rejects(noUsage.provider.create(args), /spend_provider_usage_unavailable/); assert.ok(noUsage.committed() > 0);
});

test('uncapped accounts and other providers keep their prior behavior', async () => {
  const free = fixture(limits(null, null));
  await free.provider.create({ input: 'hello' }); assert.equal(free.calls(), 1); assert.equal(free.admitted.length, 0);
  const other = fixture(limits(2, 5), { modelRecord: { ...record(), provider: 'ollama', provider_model_id: 'llama3', model_key: 'ollama:llama3' } });
  await assert.rejects(other.provider.create(args), /spend_provider_bound_unavailable/); assert.equal(other.calls(), 0);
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
  await assert.rejects(denied.provider.create(args), /spend_call_limit_exceeded/);
  assert.equal(denied.calls(), 0);
  const unknown = discovery.models[1];
  assert.equal(unknown.context_window, null);
  const unbounded = fixture(limits(2, 5), { modelRecord: unknown });
  await assert.rejects(unbounded.provider.create(args), /spend_provider_bound_unavailable/);
  assert.equal(unbounded.calls(), 0);
});
