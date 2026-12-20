import { hasSpendLimit } from '../agent/spend-control.js';
import { createOpenAIResponsesAdapter } from './openai-responses.js';
import { createAnthropicMessagesAdapter } from './anthropic-messages.js';
import { createGeminiGenerateContentAdapter } from './gemini-generate-content.js';
import { createOllamaChatAdapter } from './ollama-chat.js';
import { createCloudflareChatAdapter } from './cloudflare-chat.js';

function createBaseProviderAdapter(options = {}) {
  const record = options.modelRecord;
  if (!record?.provider) throw new TypeError('modelRecord.provider is required');
  const provider = String(record.provider).toLowerCase();

  if (provider === 'meta') {
    // Meta Model API implements Responses, with an independent account-owned
    // credential and provider URL. Reuse the canonical SDK Responses adapter.
    return createOpenAIResponsesAdapter({
      providerId: 'meta',
      baseUrl: 'https://api.meta.ai/v1',
      apiKey: options.credential?.value,
      modelRecord: record,
      fetchImpl: options.fetchImpl,
      emit: options.emit,
    });
  }

  if (provider === 'openai') {
    return createOpenAIResponsesAdapter({
      spendControl: options.spendControl,
      apiKey: options.credential?.value,
      modelRecord: record,
      fetchImpl: options.fetchImpl,
      emit: options.emit,
    });
  }

  if (provider === 'grok' || provider === 'xai') {
    return createOpenAIResponsesAdapter({
      providerId: 'grok',
      baseUrl: 'https://api.x.ai/v1',
      apiKey: options.credential?.value,
      modelRecord: record,
      fetchImpl: options.fetchImpl,
      emit: options.emit,
    });
  }

  if (provider === 'anthropic') {
    return createAnthropicMessagesAdapter({
      apiKey: options.credential?.value,
      modelRecord: record,
      fetchImpl: options.fetchImpl,
      emit: options.emit,
    });
  }

  if (provider === 'gemini') {
    return createGeminiGenerateContentAdapter({
      apiKey: options.credential?.value,
      modelRecord: record,
      fetchImpl: options.fetchImpl,
      emit: options.emit,
    });
  }

  if (provider === 'cloudflare') {
    return createCloudflareChatAdapter({
      credential: options.credential,
      modelRecord: record,
      fetchImpl: options.fetchImpl,
      emit: options.emit,
    });
  }

  if (provider === 'ollama') {
    return createOllamaChatAdapter({
      endpoint: options.endpoint,
      modelRecord: record,
      fetchImpl: options.fetchImpl,
      emit: options.emit,
    });
  }

  throw new Error(`interactive_provider_adapter_unavailable:${provider}`);
}

export function createProviderAdapter(options = {}) {
  const provider = createBaseProviderAdapter(options);
  if (!options.spendControl || options.modelRecord.provider === 'openai') return provider;
  // No adapter is exempt from an account cap. Until its billing surface has a
  // verified upper bound, decline capped inference rather than guessing.
  const guarded = async (method, args) => {
    if (hasSpendLimit(await options.spendControl.policy())) throw new Error('spend_provider_bound_unavailable');
    return provider[method](...args);
  };
  return Object.freeze({ ...provider, ...Object.fromEntries(['create','continueWithToolOutputs','compact'].filter(k => typeof provider[k] === 'function').map(k => [k, (...args) => guarded(k, args)])) });
}
