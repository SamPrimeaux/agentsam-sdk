import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEDIA_MODEL_CAPABILITIES,
  listAccountModelsForMedia,
  resolveAccountModelForMedia,
  createAccountModelRuntime,
} from '../../src/models/media-runtime.js';

const model = (overrides = {}) => ({
  provider: 'openai',
  model_id: 'gpt-6-luna',
  model_key: 'openai:gpt-6-luna',
  label: 'GPT-6 Luna',
  availability: 'available',
  visible: true,
  credential_id: 'cred_openai',
  credential_source: 'user_vault',
  capabilities: { image_generation: true },
  ...overrides,
});

function response(payload) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(payload),
  };
}

test('media generation capabilities are explicit and independent by media type', () => {
  assert.deepEqual(MEDIA_MODEL_CAPABILITIES, {
    image: 'image_generation', '3d': '3d_generation', video: 'video_generation',
  });
  const inventory = { credential_plane: 'studio_vault', availableModels: [
    model(),
    model({ model_id: 'hidden-image', model_key: 'openai:hidden-image', visible: false }),
    model({ model_id: 'unavailable-image', model_key: 'openai:unavailable-image', availability: 'unavailable' }),
    model({ model_id: 'vision-only', model_key: 'openai:vision-only', capabilities: { vision: true } }),
    model({ provider: 'meshy', model_id: 'mesh-v1', model_key: 'meshy:mesh-v1', capabilities: { '3d_generation': true } }),
    model({ provider: 'runway', model_id: 'video-v1', model_key: 'runway:video-v1', capabilities: { video_generation: true } }),
  ] };
  assert.deepEqual(listAccountModelsForMedia(inventory, 'image').map(row => row.model_id), ['gpt-6-luna']);
  assert.deepEqual(listAccountModelsForMedia(inventory, '3d').map(row => row.model_id), ['mesh-v1']);
  assert.deepEqual(listAccountModelsForMedia(inventory, 'video').map(row => row.model_id), ['video-v1']);
  const mixed = { credential_plane: 'mixed', availableModels: [
    model({ model_id: 'vault-image', model_key: 'openai:vault-image', credential_source: 'user_vault' }),
    model({ model_id: 'platform-image', model_key: 'openai:platform-image', credential_id: 'platform_cred', credential_source: 'platform_env' }),
    model({ model_id: 'machine-image', model_key: 'openai:machine-image', credential_id: 'machine_cred', credential_source: 'machine' }),
  ] };
  assert.deepEqual(listAccountModelsForMedia(mixed, 'image').map(row => row.model_id), ['vault-image']);
  assert.deepEqual(listAccountModelsForMedia({ credential_plane: 'platform', availableModels: [model()] }, 'image'), []);
  assert.deepEqual(listAccountModelsForMedia({ credential_plane: 'studio_vault', availableModels: [model({ credential_id: null })] }, 'image'), []);
});

test('model resolution never falls back to static catalog or silently chooses among account models', () => {
  const inventory = { credential_plane: 'studio_vault', availableModels: [
    model(),
    model({ model_id: 'gpt-6-sol', model_key: 'openai:gpt-6-sol', credential_id: 'cred_2' }),
  ] };
  assert.throws(() => resolveAccountModelForMedia(inventory, 'image'), error => {
    assert.equal(error.code, 'account_model_selection_required');
    assert.equal(error.candidates.length, 2);
    return true;
  });
  assert.equal(resolveAccountModelForMedia(inventory, 'image', 'openai:gpt-6-sol').model_id, 'gpt-6-sol');
  assert.throws(() => resolveAccountModelForMedia({ availableModels: [] }, 'image'), /account_model_unavailable_for_media_capability/);
  assert.throws(() => resolveAccountModelForMedia(inventory, 'image', 'not-in-account'), /account_model_not_available_for_media_capability/);
});

test('account-owned OpenAI image model uses its account credential and SDK Responses adapter', async () => {
  const calls = [];
  const accountModelAccess = {
    listAvailableModels: async ({ accountId }) => ({
      accountId,
      credential_plane: 'studio_vault',
      availableModels: [model()],
    }),
    resolveCredential: async request => {
      calls.push({ credentialRequest: request });
      return { accountId: 'acc_media', provider: 'openai', value: 'account-owned-secret' };
    },
  };
  const runtime = createAccountModelRuntime({
    accountModelAccess,
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body, authorization: options.headers.authorization });
      return response({
        id: 'resp_image_1', status: 'completed', service_tier: 'default',
        output: [{
          id: 'ig_1', type: 'image_generation_call', status: 'completed',
          result: Buffer.from('generated-image-bytes').toString('base64'),
          output_format: 'png', size: '1024x1024', revised_prompt: 'A refined studio illustration',
        }],
        usage: { input_tokens: 20, output_tokens: 2 },
      });
    },
  });

  const result = await runtime.generate({
    accountId: 'acc_media', mediaType: 'image', model: 'openai:gpt-6-luna',
    input: { prompt: 'A studio illustration', size: '1024x1024' },
  });

  const request = calls.find(row => row.url);
  assert.equal(calls[0].credentialRequest.accountId, 'acc_media');
  assert.equal(calls[0].credentialRequest.provider, 'openai');
  assert.equal(calls[0].credentialRequest.credentialId, 'cred_openai');
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.equal(request.authorization, 'Bearer account-owned-secret');
  assert.equal(request.body.model, 'gpt-6-luna');
  assert.deepEqual(request.body.tools, [{ type: 'image_generation', action: 'generate', size: '1024x1024' }]);
  assert.deepEqual(request.body.tool_choice, { type: 'image_generation' });
  assert.equal(request.body.store, false);
  assert.equal(result.provider, 'openai');
  assert.equal(result.model, 'gpt-6-luna');
  assert.equal(result.images[0].bytes.toString(), 'generated-image-bytes');
  assert.equal(result.images[0].contentType, 'image/png');
  assert.equal(result.revisedPrompt, 'A refined studio illustration');
});

test('account inventory and credentials are account scoped; no machine credential fallback', async () => {
  const runtime = createAccountModelRuntime({
    accountModelAccess: {
      listAvailableModels: async () => ({ accountId: 'someone-else', credential_plane: 'studio_vault', availableModels: [model()] }),
      resolveCredential: async () => ({ value: 'must-not-be-used' }),
    },
  });
  await assert.rejects(
    runtime.generate({ accountId: 'acc_media', mediaType: 'image', input: { prompt: 'test' } }),
    /account_model_inventory_scope_mismatch/,
  );
});

test('provider credentials must be explicitly scoped to the same account and provider', async () => {
  const runtime = createAccountModelRuntime({
    accountModelAccess: {
      listAvailableModels: async ({ accountId }) => ({ accountId, credential_plane: 'studio_vault', availableModels: [model()] }),
      resolveCredential: async () => ({ value: 'wrong-scope-secret', provider: 'openai' }),
    },
  });
  await assert.rejects(
    runtime.generate({ accountId: 'acc_media', mediaType: 'image', model: 'openai:gpt-6-luna', input: { prompt: 'test' } }),
    /account_provider_credential_scope_mismatch/,
  );
});

test('3D and video models are listed only from explicit account capability flags', async () => {
  const runtime = createAccountModelRuntime({
    accountModelAccess: {
      listAvailableModels: async ({ accountId }) => ({ accountId, credential_plane: 'studio_vault', availableModels: [
        model({ provider: 'meshy', model_id: 'mesh-v1', model_key: 'meshy:mesh-v1', capabilities: { '3d_generation': true } }),
        model({ provider: 'runway', model_id: 'video-v1', model_key: 'runway:video-v1', capabilities: { video_generation: true } }),
      ] }),
      resolveCredential: async () => ({ accountId: 'acc_media', value: 'unused' }),
    },
  });
  const threeD = await runtime.listModels({ accountId: 'acc_media', mediaType: '3d' });
  const video = await runtime.listModels({ accountId: 'acc_media', mediaType: 'video' });
  assert.equal(threeD[0].model_id, 'mesh-v1');
  assert.equal(threeD[0].adapter_available, false);
  assert.equal(video[0].model_id, 'video-v1');
  assert.equal(video[0].adapter_available, false);
  await assert.rejects(
    runtime.generate({ accountId: 'acc_media', mediaType: '3d', model: 'meshy:mesh-v1', input: { prompt: 'chair' } }),
    /account_model_provider_adapter_unavailable/,
  );
});
