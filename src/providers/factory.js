import { hasSpendLimit, contextWindowCostBound, tokenCostBound, spendError } from '../agent/spend-control.js';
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

// Admission is pricing-driven, not provider-driven: any model with a verified
// published rate card (record pricing or the reference table), a known context
// window and an explicit output maximum has a true upper bound — input cannot
// exceed the context window and output is capped by the request. A model with
// no verified price stays declined under a cap rather than guessed at.
// Separately billed provider tools (web search grounding, code execution, ...)
// are not covered by a per-token bound, so capped calls carrying them decline.
function assertBoundedBillingSurface(params) {
  const tools = Array.isArray(params.tools) ? params.tools : [];
  const separatelyBilled = tools.some(tool => tool && tool.type !== 'function');
  if (separatelyBilled || params.background === true) {
    throw spendError('spend_billing_surface_unbounded',
      'This call uses a provider tool that bills separately from tokens, so AgentSam cannot cap its cost yet. It was not sent.');
  }
}

function observedUsage(result) {
  const usage = result?.usage_delta || result?.usage;
  if (!usage) throw spendError('spend_provider_usage_unavailable',
    'The provider did not report token usage for this call, so the full reserved amount was kept against your spend limit.');
  // The adapter coerces a missing count to zero; a raw response that omitted
  // usage must retain the full reservation rather than settle at zero. Raw
  // usage is Responses-shaped (input/output) or Chat-shaped (prompt/completion)
  // depending on the adapter.
  const raw = result.raw?.usage;
  if (result.raw) {
    // Gemini reports usageMetadata, and omits candidates when a reply is all thinking.
    const gemini = result.raw.usageMetadata;
    const input = raw?.input_tokens ?? raw?.prompt_tokens ?? gemini?.promptTokenCount;
    const output = raw?.output_tokens ?? raw?.completion_tokens ?? gemini?.candidatesTokenCount ?? gemini?.thoughtsTokenCount;
    if (!Number.isSafeInteger(input) || input < 0 || !Number.isSafeInteger(output) || output < 0) {
      throw spendError('spend_provider_usage_unavailable',
        'The provider did not report token usage for this call, so the full reserved amount was kept against your spend limit.');
    }
  }
  return usage;
}

// Anthropic and Gemini count a request for free before it is billed. Their counts are
// estimates, so reserve a margin, and never more than the context window. Compaction
// adds its own prompt, and a provider without counting (or a failed count) falls back
// to the whole context window, which is always a true upper bound.
const COUNTED_PROVIDERS = new Set(['anthropic', 'gemini']);
async function boundedInputTokens(provider, record, method, args) {
  const window = record?.context_window;
  if (method === 'compact' || !COUNTED_PROVIDERS.has(record?.provider)) return { tokens: window, bound: 'context_window' };
  try {
    const counted = await provider[method]({ ...args[0], emit: undefined, countOnly: true });
    if (!Number.isSafeInteger(counted) || counted <= 0) return { tokens: window, bound: 'context_window' };
    const padded = Math.ceil(counted * 1.05) + 512;
    return { tokens: Number.isSafeInteger(window) && window > 0 ? Math.min(window, padded) : padded, bound: 'provider_count' };
  } catch { return { tokens: window, bound: 'context_window' }; }
}

async function admitBoundedCall(spend, provider, record, method, args) {
  const params = args[0] || {};
  const pricing = resolveProviderPricing(record);
  if (!pricing) {
    throw spendError('spend_provider_bound_unavailable',
      `AgentSam has no verified price for ${record?.provider_model_id || 'this model'} yet, so it cannot enforce your spend limit and the call was not sent.`);
  }
  // compact() sends its own summary request capped at 4096 output tokens.
  const requested = Number(params.maxOutputTokens);
  const maxOutput = method === 'compact' ? Math.min(requested > 0 ? requested : 4096, 4096) : requested;
  if (!Number.isSafeInteger(maxOutput) || maxOutput <= 0) {
    throw spendError('spend_output_limit_required',
      'A spend limit is set, so this call needs an explicit maximum output size before it can be sent.');
  }
  const input = await boundedInputTokens(provider, record, method, args);
  const bound = input.bound === 'provider_count'
    ? tokenCostBound(pricing, input.tokens, maxOutput) : contextWindowCostBound(record, pricing, maxOutput);
  const policy = await spend.policy();
  const reservation = await spend.admit(policy, bound, { model_key: record.model_key, input_tokens: input.tokens, max_output_tokens: maxOutput, bound: input.bound });
  return { reservation, pricing };
}

export function createProviderAdapter(options = {}) {
  const provider = createBaseProviderAdapter(options);
  // Ollama runs on the user's own machine and bills nothing per call.
  if (!options.spendControl || ['openai', 'ollama'].includes(String(options.modelRecord.provider).toLowerCase())) return provider;
  // No billed adapter is exempt from an account cap. A capped call is admitted only
  // against a verified upper bound; with none, decline rather than guess.
  const guarded = async (method, args) => {
    const spend = options.spendControl;
    if (!hasSpendLimit(await spend.policy())) return provider[method](...args);
    const params = args[0] || {};
    const known = params.modelRecord || options.modelRecord;
    const record = await spend.priced?.(known) ?? known;
    assertBoundedBillingSurface(params);
    const { reservation, pricing } = await admitBoundedCall(spend, provider, record, method, args);
    // A thrown provider call may still have been billed: the reservation stays.
    const result = await provider[method](...args);
    const usage = observedUsage(result);
    const cost = calculateModelCost({ ...record, pricing }, {
      input_tokens: usage.input_tokens,
      cached_input_tokens: usage.cached_input_tokens,
      cache_write_tokens: usage.cache_write_tokens,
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
