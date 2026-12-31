import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverMetaModels, discoverXaiModels } from '../protocol/models/discovery.mjs';
import { calculateModelCost, getModelRecord, mergeModelReference, publishedPricingForModel } from '../src/models/index.js';

test('Astra catalog separates technical window, reasoning controls, service tiers, and economics', () => {
  const model = getModelRecord('gpt-6-astra');
  assert.ok(model);
  assert.equal(model.context_window, 1_050_000);
  assert.equal(model.max_output_tokens, 128_000);
  assert.deepEqual(model.reasoning_efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(model.service_tiers, ['default', 'fast', 'flex']);
  assert.equal(model.context_policy.target_input_tokens, 120_000);
  assert.equal(model.context_policy.compact_at_tokens, 180_000);
  assert.equal(model.context_policy.max_normal_input_tokens, 250_000);
  assert.equal(model.context_policy.pricing_threshold_tokens, 272_000);
  assert.equal(model.batch.interactive, false);
});

test('cost calculation applies the long-context threshold to the full request only after crossing it', () => {
  const atBoundary = calculateModelCost('gpt-6-astra', { input_tokens: 272_000, output_tokens: 10_000 });
  assert.equal(atBoundary.threshold_applied, null);
  assert.equal(atBoundary.rates_per_million.input, 10);
  assert.equal(atBoundary.rates_per_million.output, 50);

  const crossed = calculateModelCost('gpt-6-astra', { input_tokens: 272_001, output_tokens: 10_000 });
  assert.equal(crossed.threshold_applied.input_tokens_gt, 272_000);
  assert.equal(crossed.rates_per_million.input, 20);
  assert.equal(crossed.rates_per_million.output, 75);
  assert.ok(crossed.total_usd > atBoundary.total_usd);
});

test('service tier and cache pricing stay explicit rather than hidden in prompts', () => {
  const usage = { input_tokens: 100_000, cached_input_tokens: 80_000, cache_write_tokens: 10_000, output_tokens: 20_000 };
  const standard = calculateModelCost('gpt-6-astra', usage, { serviceTier: 'default' });
  const fast = calculateModelCost('gpt-6-astra', usage, { serviceTier: 'fast' });
  const flex = calculateModelCost('gpt-6-astra', usage, { serviceTier: 'flex' });
  const batch = calculateModelCost('gpt-6-astra', usage, { serviceTier: 'batch' });
  assert.equal(fast.total_usd, standard.total_usd * 2);
  assert.equal(flex.total_usd, standard.total_usd * 0.5);
  assert.equal(batch.total_usd, standard.total_usd * 0.5);
  assert.equal(standard.rates_per_million.cached_input, 1);
  assert.equal(standard.rates_per_million.cache_write, 12.5);
});


test('GPT-6 Luna reference hydrates a stale provider-verified snapshot without changing availability authority', () => {
  const merged = mergeModelReference({
    model_key: 'openai:gpt-6-luna',
    provider: 'openai',
    provider_model_id: 'gpt-6-luna',
    availability: 'available',
    availability_source: 'provider_api',
    context_window: null,
    context_window_source: 'unknown',
    max_output_tokens: null,
    max_output_tokens_source: 'unknown',
    reasoning_efforts: ['auto'],
    service_tiers: ['default'],
    capabilities: { responses: true },
  });
  assert.equal(merged.availability, 'available');
  assert.equal(merged.availability_source, 'provider_api');
  assert.equal(merged.context_window, 1_050_000);
  assert.equal(merged.context_window_source, 'sdk_reference');
  assert.equal(merged.max_output_tokens, 128_000);
  assert.deepEqual(merged.reasoning_efforts, ['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(merged.default_reasoning_effort, 'medium');
  assert.equal(merged.capabilities.responses, true);
  assert.equal(merged.capabilities.function_calling, true);
});

test('current GPT reference models include only their documented interactive tiers', () => {
  for (const [id, input, cached, output] of [
    ['gpt-6.3-astra',8,.4,40], ['gpt-6.2-astra',8,.4,40], ['gpt-6.2-sol',2,.1,10],
    ['gpt-6.1-sol',2,.1,10], ['gpt-6.1-terra',1,.05,5]
  ]) {
    const model = getModelRecord('openai:'+id);
    assert.equal(model.context_window, 1050000);
    assert.equal(model.max_output_tokens, 128000);
    assert.equal(model.pricing.input, input);
    assert.equal(model.pricing.cached_input, cached);
    assert.equal(model.pricing.output, output);
    if (/gpt-6\.[23]/.test(id)) {
      assert.equal(model.capabilities.flex, false);
      assert.equal(model.pricing.service_tier_multipliers.flex, undefined);
      assert.equal(model.metadata.max_input_tokens, 922000);
    }
  }
  assert.equal(mergeModelReference({provider:'xai',provider_model_id:'gpt-6.3-astra'}).pricing, undefined);
});

test('Gemini promotions and cache charges respect effective dates and provider aliases', () => {
  for (const provider of ['gemini','google','google_gemini']) {
    for (const id of ['gemini-3.8-flash','gemini-3.6-flash']) {
      assert.equal(publishedPricingForModel(provider+':'+id,{asOf:'2026-12-31T23:59:59Z'}).input,.75);
      assert.equal(publishedPricingForModel(provider+':'+id,{asOf:'2027-01-01T00:00:00Z'}).input,1.5);
    }
    assert.equal(publishedPricingForModel(provider+':gemini-4-carbon',{asOf:'2027-01-11T23:59:59Z'}).cache_write,0);
    assert.equal(publishedPricingForModel(provider+':gemini-4-carbon',{asOf:'2027-01-12T00:00:00Z'}).cache_write,5);
  }
  assert.equal(publishedPricingForModel('xai:gemini-4-carbon'),null);
});

test('credential-scoped discovery never assigns another provider or an unknown future model reference facts', async () => {
  const reply = body => async () => ({ok:true, json:async()=>body});
  const result = await discoverMetaModels('test',reply({data:[
    {id:'muse-ember-1.1'}, {id:'muse-ember-new'}, {id:'gpt-6.3-astra'}
  ]}));
  assert.equal(result.ok,true);
  const byId=Object.fromEntries(result.models.map(m=>[m.provider_model_id,m]));
  assert.equal(byId['muse-ember-1.1'].context_window,1048576);
  assert.equal(byId['muse-ember-1.1'].max_output_tokens,524288);
  assert.equal(byId['muse-ember-new'].context_window,null);
  assert.equal(byId['muse-ember-new'].pricing,null);
  assert.equal(byId['gpt-6.3-astra'].context_window,null);
});

test('xAI partial live price metadata cannot erase published long-context billing', async () => {
  const response = await discoverXaiModels('test',async url => ({ok:true,json:async()=>url.endsWith('/language-models')?{models:[]}:{data:[
    {id:'grok-4.7',prompt_text_token_price:2000,completion_text_token_price:6000},
    {id:'grok-unknown',prompt_text_token_price:1000,completion_text_token_price:2000,long_context_threshold:200000}
  ]}}));
  const [grok, unknown] = response.models;
  assert.equal(grok.pricing.input,2);
  assert.equal(grok.pricing.cached_input,.5);
  assert.equal(grok.pricing.thresholds[0].input_tokens_gt,199999);
  assert.equal(grok.pricing.thresholds[0].multipliers.cached_input,2);
  assert.equal(unknown.pricing,null);
});

test('published ultrafast/background tiers price actual cost', () => {
  const usage = { input_tokens: 1000, output_tokens: 1000 };
  const base = calculateModelCost('gpt-6.2-sol', usage, { serviceTier: 'default' });
  const ultra = calculateModelCost('gpt-6.2-sol', usage, { serviceTier: 'ultrafast', asOf: '2026-12-30T00:00:00Z' });
  assert.ok(Math.abs(ultra.total_usd - base.total_usd * 3) < 1e-12);
  const after = calculateModelCost('gpt-6.2-sol', usage, { serviceTier: 'ultrafast', asOf: '2027-03-02T00:00:00Z' });
  assert.ok(Math.abs(after.total_usd - base.total_usd * 6) < 1e-12);
  const bg = calculateModelCost('gpt-6.2-sol', usage, { serviceTier: 'background_2h' });
  assert.ok(Math.abs(bg.total_usd - base.total_usd * 0.7) < 1e-12);
});
