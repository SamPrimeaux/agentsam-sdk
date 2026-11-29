import test from 'node:test';
import assert from 'node:assert/strict';
import { renderModelsStatus } from '../../src/commands/models.js';

test('model status distinguishes account-vault models from machine-local credentials', () => {
  const status = {
    providers: [],
    discovery: {},
    providerModels: {},
    catalogModels: [],
    availableModels: [],
    local: { online: false, models: [], error: null },
    accountInventory: {
      ok: true,
      credential_plane: 'account_vault',
      providers: [{ id: 'meta', label: 'Meta Model API (Muse)', configured: true }],
      providerModels: {
        meta: [{ model_key: 'meta:muse-test', provider: 'meta', provider_model_id: 'muse-test', label: 'Muse Test Model' }],
      },
      availableModels: [
        { model_key: 'meta:muse-test', provider: 'meta', provider_model_id: 'muse-test', label: 'Muse Test Model' },
      ],
    },
  };
  const output = renderModelsStatus(status);
  assert.match(output, /Account vault/);
  assert.match(output, /Muse Test Model/);
  assert.match(output, /separate from machine-local credentials/);
});
