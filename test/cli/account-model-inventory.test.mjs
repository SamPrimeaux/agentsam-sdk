import test from 'node:test';
import assert from 'node:assert/strict';
import { renderModelsStatus } from '../../src/commands/models.js';
import { getAccountModelInventory } from '../../src/commands/account-model-inventory.js';

test('account model inventory uses the AgentSam Worker and scoped bearer authority', async () => {
  let request;
  const result = await getAccountModelInventory({
    authority: { value: 'test-account-bearer', source: 'agentsam_api_key' },
    root: process.cwd(),
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({
        ok: true,
        account_id: 'acct_test',
        providers: [{ id: 'meta', label: 'Meta Model API', configured: true }],
        availableModels: [{ model_key: 'meta:muse-test', provider: 'meta', label: 'Muse Test' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.available, true);
  assert.match(request.url, /agentsam\.inneranimalmedia\.com\/api\/llm\/inventory/);
  assert.equal(request.init.method, 'GET');
  assert.equal(request.init.headers.Authorization, 'Bearer test-account-bearer');
  assert.equal(result.inventory.account_id, 'acct_test');
  assert.equal(JSON.stringify(result).includes('test-account-bearer'), false);
});

test('account model inventory does not make a request without account authority', async () => {
  let called = false;
  const result = await getAccountModelInventory({
    authority: { value: '', error: 'account_authority_unavailable' },
    fetchImpl: async () => { called = true; throw new Error('must_not_fetch'); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'account_authority_unavailable');
  assert.equal(called, false);
});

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
