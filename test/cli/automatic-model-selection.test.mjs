import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readCliPreferences, updateCliPreferences } from '../../src/lib/cli-preferences.js';
import { resolveAutomaticModel, selectedModel } from '../../src/commands/shell.js';

function fixtureProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-auto-model-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Automatic starts unresolved but selects and persists the first provider-verified chat model', async (t) => {
  const cwd = fixtureProject(t);
  const before = selectedModel(cwd, null, { allowAutoUnresolved: true });
  assert.equal(before.preferences.modelPreference, 'auto');
  assert.equal(before.model, null);

  const model = {
    model_key: 'anthropic:claude-test',
    provider: 'anthropic',
    provider_model_id: 'claude-test',
    label: 'Claude Test',
    availability: 'available',
    context_window: 200000,
    context_window_source: 'provider',
    max_output_tokens: 8192,
    max_output_tokens_source: 'provider',
    reasoning_efforts: ['auto', 'low', 'high'],
    default_reasoning_effort: 'auto',
    service_tiers: ['default'],
    capabilities: { messages: true, agent_runtime: true, reasoning_effort: true },
  };
  const selected = await resolveAutomaticModel(cwd, {
    modelInventory: {
      availableModels: [model],
      local: { online: false, models: [] },
    },
  });

  assert.equal(selected.model_key, model.model_key);
  const saved = readCliPreferences(cwd);
  assert.equal(saved.modelPreference, 'auto');
  assert.equal(saved.modelSnapshot.model_key, model.model_key);
  assert.equal(selectedModel(cwd).model.model_key, model.model_key);
});

test('capped automatic selection skips an unpriced model before inference', async (t) => {
  const cwd = fixtureProject(t);
  const model = (id, provider, capabilities) => ({ model_key: provider + ':' + id, provider, provider_model_id: id, label: id, availability: 'available', context_window: 200000, max_output_tokens: 4096, capabilities });
  const unknown = model('sam-3.1', 'meta', { chat_completions: true, text_output: true });
  const priced = model('claude-opus-5-6', 'anthropic', { messages: true });
  const selected = await resolveAutomaticModel(cwd, {
    modelInventory: { availableModels: [unknown, priced], local: { online: false, models: [] } },
    spendPolicy: { maxCall: 5, maxSession: 10 },
    spendControl: { priced: async (record) => record },
  });
  assert.equal(selected.model_key, priced.model_key);
});

test('explicit Muse exec routing does not inherit the saved Luna effort or service tier', (t) => {
  const cwd = fixtureProject(t);
  updateCliPreferences(cwd, { modelPreference: 'openai:gpt-6-luna', reasoningEffort: 'high', serviceTier: 'priority' });
  const hookEffectiveConfig={model_key:'openai:gpt-6-luna',reasoning_effort:'high',requested_service_tier:'priority'};
  const routed=selectedModel(cwd,{hookEffectiveConfig,execModelKey:'meta:muse-spark-1.3'});
  assert.equal(routed.model.model_key,'meta:muse-spark-1.3');
  assert.equal(routed.preferences.reasoningEffort,'auto');
  assert.equal(routed.preferences.serviceTier,'default');
  const explicit=selectedModel(cwd,{hookEffectiveConfig,execModelKey:'openai:gpt-6-luna',execReasoningEffort:'low',execServiceTier:'priority'});
  assert.equal(explicit.preferences.reasoningEffort,'low');
  assert.equal(explicit.preferences.serviceTier,'priority');
  assert.equal(readCliPreferences(cwd).modelPreference,'openai:gpt-6-luna');
  assert.equal(selectedModel(cwd,{hookEffectiveConfig}).preferences.reasoningEffort,'high');
});
