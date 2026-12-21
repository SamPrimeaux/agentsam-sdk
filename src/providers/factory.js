import { hasSpendLimit, contextWindowCostBound } from '../agent/spend-control.js';
import { calculateModelCost } from '../models/catalog.js';
import { resolveProviderPricing } from '../models/provider-pricing.js';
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

// Providers whose billing is a plain per-token rate card with an explicit output
// maximum and no separately billed tools, so a context-window bound is a true
// upper bound. Any other adapter has no verified bound and stays declined.
const CONTEXT_BOUNDED_PROVIDERS = new Set(['cloudflare']);

function observedUsage(result) {
  const usage = result?.usage_delta || result?.usage;
  if (!usage) throw new Error('spend_provider_usage_unavailable');
  // The adapter coerces a missing count to zero; a raw response that omitted
  // usage must retain the full reservation rather than settle at zero.
  const raw = result.raw?.usage;
  if (result.raw && (!Number.isSafeInteger(raw?.prompt_tokens) || !Number.isSafeInteger(raw?.completion_tokens))) throw new Error('spend_provider_usage_unavailable');
  return usage;
}

async function admitBoundedCall(spend, record, method, params) {
  const pricing = resolveProviderPricing(record);
  if (!pricing) throw new Error('spend_provider_bound_unavailable');
  // compact() sends its own summary request capped at 4096 output tokens.
  const requested = Number(params.maxOutputTokens);
  const maxOutput = method === 'compact' ? Math.min(requested > 0 ? requested : 4096, 4096) : requested;
  if (!Number.isSafeInteger(maxOutput) || maxOutput <= 0) throw new Error('spend_output_limit_required');
  const bound = contextWindowCostBound(record, pricing, maxOutput);
  const policy = await spend.policy();
  const reservation = await spend.admit(policy, bound, { model_key: record.model_key, input_tokens: record.context_window, max_output_tokens: maxOutput, bound: 'context_window' });
  return { reservation, pricing };
}

export function createProviderAdapter(options = {}) {
  const provider = createBaseProviderAdapter(options);
  if (!options.spendControl || options.modelRecord.provider === 'openai') return provider;
  // No adapter is exempt from an account cap. A capped call is admitted only
  // against a verified upper bound; with none, decline rather than guess.
  const guarded = async (method, args) => {
    const spend = options.spendControl;
    if (!hasSpendLimit(await spend.policy())) return provider[method](...args);
    const params = args[0] || {};
    const record = params.modelRecord || options.modelRecord;
    if (!CONTEXT_BOUNDED_PROVIDERS.has(String(record?.provider || '').toLowerCase())) throw new Error('spend_provider_bound_unavailable');
    const { reservation, pricing } = await admitBoundedCall(spend, record, method, params);
    // A thrown provider call may still have been billed: the reservation stays.
    const result = await provider[method](...args);
    const usage = observedUsage(result);
    const cost = calculateModelCost({ ...record, pricing }, {
      input_tokens: usage.input_tokens,
      cached_input_tokens: usage.cached_input_tokens,
      output_tokens: usage.output_tokens,
      estimate_kind: 'provider',
    }, { serviceTier: 'default' });
    await spend.observe?.(reservation, {
      model_key: record.model_key,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      cached_input_tokens: usage.cached_input_tokens ?? 0,
      service_tier: 'default',
      cost_usd: cost.total_usd,
    });
    await spend.reconcile(reservation, cost.total_usd);
    return Object.freeze({ ...result, cost });
  };
  return Object.freeze({ ...provider, ...Object.fromEntries(['create','continueWithToolOutputs','compact'].filter(k => typeof provider[k] === 'function').map(k => [k, (...args) => guarded(k, args)])) });
}
