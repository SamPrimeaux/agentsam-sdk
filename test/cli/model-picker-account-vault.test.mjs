import test from 'node:test';
import assert from 'node:assert/strict';
import { modelOptions } from '../../src/commands/preferences.js';

const muse = { model_key: 'meta:muse-spark-1.3', provider: 'meta', provider_model_id: 'muse-spark-1.3', label: 'Muse Spark 1.3', context_window: 262144, capabilities: { agent_runtime: true, chat_completions: true, text_output: true } };
const gpt = { model_key: 'openai:gpt-6-luna', provider: 'openai', provider_model_id: 'gpt-6-luna', label: 'GPT-6 Luna', context_window: 400000, capabilities: { agent_runtime: true, responses: true } };

test('account-vault models are selectable with no machine-local key', () => {
  const options = modelOptions({ availableModels: [], accountInventory: { ok: true, availableModels: [muse, gpt] } });
  const meta = options.find((row) => row.value === muse.model_key);
  assert.ok(meta, 'Muse offered from the account vault');
  assert.equal(meta.label, 'meta · Muse Spark 1.3');
  assert.match(meta.hint, /account vault/);
  assert.equal(Object.hasOwn(meta.model, '__account_vault'), false);
  assert.equal(meta.model.credential_plane, 'account_vault');
  assert.ok(options.find((row) => row.value === gpt.model_key));
});

test('a machine-verified model wins over the same account-vault model', () => {
  const machine = { ...muse, label: 'Muse Spark 1.3', availability: 'available' };
  const options = modelOptions({ availableModels: [machine], accountInventory: { ok: true, availableModels: [muse] } });
  const rows = options.filter((row) => row.value === muse.model_key);
  assert.equal(rows.length, 1);
  assert.match(rows[0].hint, /provider verified/);
  assert.equal(rows[0].model.credential_plane, 'machine');
});

test('an unavailable or failed account inventory adds nothing', () => {
  assert.equal(modelOptions({ availableModels: [], accountInventory: { ok: false, error: 'account_authority_unavailable' } }).some((row) => row.value === muse.model_key), false);
  assert.equal(modelOptions({ availableModels: [] }).some((row) => row.value === muse.model_key), false);
});

test('OpenAI models without an agent runtime stay out of the account pool too', () => {
  const embeddingOnly = { ...gpt, model_key: 'openai:text-embedding-3-small', provider_model_id: 'text-embedding-3-small', label: 'text-embedding-3-small', capabilities: { agent_runtime: false } };
  const options = modelOptions({ availableModels: [], accountInventory: { ok: true, availableModels: [embeddingOnly] } });
  assert.equal(options.some((row) => row.value === embeddingOnly.model_key), false);
});

test('all models never admits embeddings or unsupported providers', () => {
  const embedding = { ...muse, provider: 'cloudflare', model_key: 'cloudflare:@cf/baai/bge-m3', provider_model_id: '@cf/baai/bge-m3', label: 'BGE-M3', capabilities: { workers_ai: true, embeddings: true, agent_runtime: true } };
  const unsupported = { ...muse, provider: 'cursor', model_key: 'cursor:test' };
  for (const all of [false, true]) {
    const rows = modelOptions({ availableModels: [embedding, unsupported, muse] }, { all });
    assert.ok(rows.some((row) => row.value === muse.model_key));
    assert.ok(!rows.some((row) => row.value === embedding.model_key || row.value === unsupported.model_key));
  }
});
