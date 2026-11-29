import test from 'node:test';
import assert from 'node:assert/strict';
import {
  discoverAnthropicModels,
  discoverCloudflareModels,
  discoverGeminiModels,
  discoverXaiModels,
} from '../../protocol/models/discovery.mjs';
import { getModelRecord } from '../../src/models/index.js';
import { supportsAudioInput, supportsImageInput } from '../../src/providers/multimodal-input.js';

test('OpenAI catalogued agent models expose their implemented image modality', () => {
  const record = getModelRecord('openai:gpt-6-sol') || getModelRecord('gpt-6-sol');
  assert.ok(record);
  assert.equal(supportsImageInput(record), true);
});

test('Anthropic documented Claude models expose vision through the Messages adapter', async () => {
  const result = await discoverAnthropicModels('anthropic-key', async (url, init) => {
    assert.match(url, /api\.anthropic\.com\/v1\/models/);
    assert.equal(init.headers['x-api-key'], 'anthropic-key');
    return { ok: true, json: async () => ({ data: [{ id: 'claude-sonnet-4-6' }] }) };
  });
  assert.equal(result.ok, true);
  assert.equal(result.models[0].capabilities.vision, true);
  assert.equal(supportsImageInput(result.models[0]), true);
});

test('Gemini GenerateContent inventory exposes supported image and audio input', async () => {
  const result = await discoverGeminiModels('gemini-key', async url => {
    assert.match(url, /generativelanguage\.googleapis\.com\/v1beta\/models/);
    return {
      ok: true,
      json: async () => ({
        models: [{
          name: 'models/gemini-2.5-pro',
          displayName: 'Gemini 2.5 Pro',
          supportedGenerationMethods: ['generateContent'],
          inputTokenLimit: 100000,
          outputTokenLimit: 8192,
        }],
      }),
    };
  });
  assert.equal(result.ok, true);
  assert.equal(result.models[0].capabilities.vision, true);
  assert.equal(result.models[0].capabilities.audio_input, true);
  assert.equal(supportsImageInput(result.models[0]), true);
  assert.equal(supportsAudioInput(result.models[0]), true);
});

test('xAI model modalities come from its language-model endpoint', async () => {
  const result = await discoverXaiModels('xai-key', async url => {
    if (url.endsWith('/v1/models')) {
      return { ok: true, json: async () => ({ data: [{ id: 'grok-vision-exact', context_length: 128000 }] }) };
    }
    assert.ok(url.endsWith('/v1/language-models'));
    return {
      ok: true,
      json: async () => ({
        models: [{
          id: 'grok-vision-exact',
          input_modalities: ['text', 'image'],
          output_modalities: ['text'],
          context_length: 128000,
        }],
      }),
    };
  });
  assert.equal(result.ok, true);
  assert.equal(result.models[0].capabilities.vision, true);
  assert.equal(supportsImageInput(result.models[0]), true);
  assert.equal(supportsAudioInput(result.models[0]), false, 'no xAI audio runtime adapter is registered');
});

test('Cloudflare vision capability is derived from provider model properties', async () => {
  const result = await discoverCloudflareModels('cf-token', 'account-1', async url => {
    assert.match(url, /accounts\/account-1\/ai\/models\/search/);
    return {
      ok: true,
      json: async () => ({
        success: true,
        result: [{
          name: '@cf/meta/llama-3.2-11b-vision-instruct',
          task: 'Text Generation',
          description: 'Vision instruction model for image understanding',
        }],
      }),
    };
  });
  assert.equal(result.ok, true);
  assert.equal(result.models[0].capabilities.vision, true);
  assert.equal(supportsImageInput(result.models[0]), true);
});
