import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readCliPreferences } from '../../src/lib/cli-preferences.js';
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
    capabilities: { chat: true, reasoning_effort: true },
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
