import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveDiscoveredModelExecution,
  sanitizeInventoryForClient,
  verifiedModelControls,
} from '../../src/models/inventory-core.js';

test('sanitized inventory exposes only model-declared control metadata', () => {
  const safe = sanitizeInventoryForClient({
    providers: [],
    discovery: {},
    availableModels: [{
      provider: 'openai',
      provider_model_id: 'gpt-6-sol',
      model_id: 'gpt-6-sol',
      model_key: 'openai:gpt-6-sol',
      label: 'GPT-6 Sol',
      description: 'Reasoning model',
      availability: 'available',
      reasoning_efforts: ['none', 'low', 'medium', 'high'],
      default_reasoning_effort: 'medium',
      service_tiers: ['default', 'fast', 'flex', 'batch'],
      pricing: { service_tier_multipliers: { default: 1, fast: 2, flex: 0.5, batch: 0.5 } },
      capabilities: { reasoning_effort: true, service_tier_adapter: true, fast: true, flex: true },
      metadata: {
        capability_source: 'sdk_catalog',
        reasoning_parameter: 'reasoning.effort',
        reasoning_effort_options: [{ value: 'high', label: 'High', warning: 'Higher latency may apply.', requires_confirmation: true, confirmation_title: 'Use high effort?', confirmation_description: 'This may use more resources.' }],
        service_tier_options: [{ value: 'fast', speed_multiplier: 1.5, usage_multiplier: 1.5 }],
        control_warnings: [{ message: 'Priority processing uses higher token rates.', service_tier: 'fast', severity: 'warning' }],
        secret: 'must-not-reach-browser',
      },
    }],
  });
  const [model] = safe.availableModels;
  assert.equal(model.default_reasoning_effort, 'medium');
  assert.deepEqual(model.service_tier_multipliers, { default: 1, fast: 2, flex: 0.5 });
  assert.deepEqual(model.control_metadata.reasoning_effort_options, [
    { value: 'high', label: 'High', warning: 'Higher latency may apply.', requires_confirmation: true, confirmation_title: 'Use high effort?', confirmation_description: 'This may use more resources.' },
  ]);
  assert.deepEqual(model.control_metadata.service_tier_options, [
    { value: 'fast', speed_multiplier: 1.5, usage_multiplier: 1.5 },
  ]);
  assert.deepEqual(model.control_metadata.warnings, [
    { message: 'Priority processing uses higher token rates.', service_tier: 'fast', severity: 'warning' },
  ]);
  assert.equal(model.control_metadata.reasoning_parameter, 'reasoning.effort');
  assert.doesNotMatch(JSON.stringify(safe), /must-not-reach-browser/);
  assert.equal(Object.hasOwn(model, 'pricing'), false);
});

test('model execution validates reasoning and interactive service tiers together', () => {
  const inventory = sanitizeInventoryForClient({
    providers: [],
    discovery: {},
    availableModels: [{
      provider: 'openai',
      provider_model_id: 'gpt-6-sol',
      model_id: 'gpt-6-sol',
      model_key: 'openai:gpt-6-sol',
      label: 'GPT-6 Sol',
      availability: 'available',
      reasoning_efforts: ['low', 'medium', 'high'],
      default_reasoning_effort: 'medium',
      service_tiers: ['default', 'fast', 'flex', 'batch'],
      capabilities: { responses: true, agent_runtime: true, reasoning_effort: true, service_tier_adapter: true, fast: true, flex: true },
      pricing: { service_tier_multipliers: { default: 1, fast: 2, flex: 0.5, batch: 0.5 } },
    }],
  });
  const controls = verifiedModelControls(inventory.availableModels[0]);
  assert.deepEqual(controls.reasoning_efforts, ['low', 'medium', 'high']);
  assert.equal(controls.default_reasoning_effort, 'medium');
  assert.deepEqual(controls.service_tiers, ['default', 'fast', 'flex']);
  const selected = resolveDiscoveredModelExecution(inventory, 'openai', 'gpt-6-sol', {
    reasoningEffort: 'high',
    serviceTier: 'fast',
  });
  assert.equal(selected.reasoning_effort, 'high');
  assert.equal(selected.service_tier, 'fast');
  assert.throws(
    () => resolveDiscoveredModelExecution(inventory, 'openai', 'gpt-6-sol', { serviceTier: 'batch' }),
    /service_tier_not_verified_for_model/,
  );
  assert.throws(
    () => resolveDiscoveredModelExecution(inventory, 'openai', 'gpt-6-sol', { reasoningEffort: 'max' }),
    /reasoning_effort_not_verified_for_model/,
  );
});
