import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverCloudflareModels } from '../../protocol/models/discovery.mjs';
import { WORKERS_AI_CURATED_MODEL_IDS } from '../../protocol/models/workers-ai-curated.mjs';
import { resolveProviderPricing } from '../../src/models/provider-pricing.js';
import { contextWindowCostBound } from '../../src/agent/spend-control.js';

test('every curated Workers AI model has a verifiable cost bound after discovery', async () => {
  const result = WORKERS_AI_CURATED_MODEL_IDS.map(name => ({ name, task: { name: 'Text Generation' } }));
  const fetchImpl = async () => new Response(JSON.stringify({ success: true, result }), { headers: { 'content-type': 'application/json' } });
  const found = await discoverCloudflareModels('token', 'account', fetchImpl);
  assert.equal(found.ok, true, found.error);
  assert.equal(found.models.length, WORKERS_AI_CURATED_MODEL_IDS.length);
  for (const record of found.models) {
    const pricing = resolveProviderPricing(record);
    assert.ok(pricing, record.provider_model_id);
    assert.ok(contextWindowCostBound(record, pricing, 8192) > 0, record.provider_model_id);
  }
});
