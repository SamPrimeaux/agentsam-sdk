import { resolveProviderPricing } from '../../src/models/provider-pricing.js';
import { getModelRecord } from '../../src/models/catalog.js';
import { WORKERS_AI_CONTEXT_WINDOWS } from './workers-ai-curated.mjs';

function clean(value) { return value == null ? '' : String(value).trim(); }
function positiveInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}
function timeoutSignal(ms = 8_000) {
  return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}
function failure(error, attempted = true) {
  return { attempted, ok: false, models: [], error: error?.message || String(error || 'unknown error') };
}

function providerReference(provider, id) {
  // Workers AI model search proves availability, but its response does not
  // include the documented context window. Only exact curated ids get one.
  if (provider === 'cloudflare' && Object.hasOwn(WORKERS_AI_CONTEXT_WINDOWS, id)) {
    return Object.freeze({
      model_key: `cloudflare:${id}`,
      provider,
      provider_model_id: id,
      context_window: WORKERS_AI_CONTEXT_WINDOWS[id],
      source: Object.freeze({
        url: `https://developers.cloudflare.com/workers-ai/models/${id.split('/').pop()}/`,
        as_of: '2026-12-28',
      }),
    });
  }
  if (provider === 'meta') {
    // Meta's /v1/models proves availability only. Muse reasoning models document
    // a 1M-token context window; Ember documents up to 512K output tokens.
    const ember = ['muse-ember-1.0', 'muse-ember-1.1'].includes(id);
    const spark = ['muse-spark-1.1', 'muse-spark-1.2', 'muse-spark-1.3', 'muse-spark-1.2-contributor', 'muse-spark-1.3-contributor'].includes(id);
    if (!ember && !spark && id !== 'muse-wonder-1.0') return null;
    return Object.freeze({
      model_key: `meta:${id}`,
      provider,
      provider_model_id: id,
      label: id,
      context_window: 1_048_576,
      max_output_tokens: ember ? 524_288 : null,
      reasoning_efforts: Object.freeze(['auto']),
      service_tiers: Object.freeze(['default']),
      capabilities: Object.freeze({ responses: true, chat_completions: true, text_output: true, agent_runtime: true }),
      source: Object.freeze({
        url: ember ? 'https://dev.meta.ai/docs/muse-ember' : spark ? 'https://dev.meta.ai/docs/muse-spark' : 'https://dev.meta.ai/docs/muse-wonder',
        as_of: '2026-12-29',
      }),
    });
  }
  if (provider === 'xai' && ['grok-4.7','grok-4.6','grok-4.5','grok-4.3'].includes(id)) {
    return Object.freeze({
      context_window: id === 'grok-4.3' ? 1_000_000 : 500_000,
      source: Object.freeze({ url: 'https://docs.grok.com/developers/models/' + id, as_of: '2026-12-29' }),
    });
  }
  if (provider === 'gemini' && ['gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-helium'].includes(id)) {
    return Object.freeze({
      context_window: 1_048_576, max_output_tokens: 65_536,
      metadata: Object.freeze({ unified_context_window: true, long_decode_max_output_tokens: 1_048_576 }),
      source: Object.freeze({ url: 'https://ai.google.dev/gemini-api/docs/models/' + id, as_of: '2026-12-29' }),
    });
  }
  if (provider !== 'anthropic') return null;
  const million = new Set([
    'claude-fable-5-2', 'claude-fable-5-1', 'claude-mythos-5-2', 'claude-mythos-5-1', 'claude-mythos-5', 'claude-opus-5-6', 'claude-opus-5-5',
    'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5',
    'claude-fable-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7',
    'claude-opus-4-6', 'claude-sonnet-5', 'claude-sonnet-4-6',
  ]);
  const twoHundredK = new Set([
    'claude-opus-4-5-20251101', 'claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001',
  ]);
  const contextWindow = million.has(id) ? 1_000_000 : twoHundredK.has(id) ? 200_000 : null;
  if (!contextWindow) return null;
  return Object.freeze({
    model_key: `anthropic:${id}`,
    provider: 'anthropic',
    provider_model_id: id,
    label: id,
    context_window: contextWindow,
    max_output_tokens: million.has(id) ? 128_000 : 64_000,
    reasoning_efforts: Object.freeze(['auto']),
    service_tiers: Object.freeze(['default']),
    capabilities: Object.freeze({ messages: true, function_calling: true, prompt_caching: true, compaction: true, vision: true, image_input: true }),
    source: Object.freeze({
      url: 'https://platform.claude.com/docs/en/models/overview',
      as_of: '2026-12-29',
    }),
  });
}

function fallbackRecord(provider, id) {
  const record = getModelRecord(`${provider}:${id}`) || providerReference(provider, id);
  return record || null;
}

function baseRecord(provider, id, values = {}) {
  const fallback = fallbackRecord(provider, id);
  const apiContext = positiveInt(values.context_window ?? values.contextWindow);
  const apiMaxOutput = positiveInt(values.max_output_tokens ?? values.maxOutputTokens);
  const contextWindow = apiContext ?? positiveInt(fallback?.context_window);
  const maxOutput = apiMaxOutput ?? positiveInt(fallback?.max_output_tokens);
  return Object.freeze({
    model_key: provider + ':' + id,
    provider,
    provider_model_id: id,
    label: clean(values.label) || fallback?.label || id,
    kind: clean(values.kind) || fallback?.kind || 'unknown',
    description: clean(values.description) || fallback?.description || null,
    availability: 'available',
    availability_source: 'provider_api',
    context_window: contextWindow,
    context_window_source: apiContext != null
      ? 'provider_api'
      : fallback?.context_window ? 'sdk_reference' : 'unknown',
    max_output_tokens: maxOutput,
    max_output_tokens_source: apiMaxOutput != null
      ? 'provider_api'
      : fallback?.max_output_tokens ? 'sdk_reference' : 'unknown',
    knowledge_cutoff: values.knowledge_cutoff || fallback?.knowledge_cutoff || null,
    default_reasoning_effort: clean(values.default_reasoning_effort).toLowerCase() || clean(fallback?.default_reasoning_effort).toLowerCase() || null,
    reasoning_efforts: Object.freeze(
      Array.isArray(values.reasoning_efforts)
        ? values.reasoning_efforts.map(value => clean(value).toLowerCase()).filter(Boolean)
        : fallback?.reasoning_efforts ? [...fallback.reasoning_efforts] : ['auto'],
    ),
    service_tiers: Object.freeze(
      Array.isArray(values.service_tiers) && values.service_tiers.length
        ? [...values.service_tiers]
        : fallback?.service_tiers ? [...fallback.service_tiers] : ['default'],
    ),
    capabilities: Object.freeze({
      ...(fallback?.capabilities || {}),
      ...(values.capabilities || {}),
    }),
    pricing: values.pricing || fallback?.pricing || resolveProviderPricing({ provider, provider_model_id: id }),
    context_policy: values.context_policy || fallback?.context_policy || null,
    batch: values.batch || fallback?.batch || null,
    source: Object.freeze({
      kind: 'provider_api',
      url: clean(values.source_url) || null,
      discovered_at: new Date().toISOString(),
      fallback: fallback?.source || null,
    }),
    metadata: Object.freeze({
      ...(fallback?.metadata && typeof fallback.metadata === 'object' ? fallback.metadata : {}),
      ...(values.metadata && typeof values.metadata === 'object' ? values.metadata : {}),
    }),
  });
}

function openAIModelCapabilities(id) {
  const fallback = fallbackRecord('openai', id);
  // /v1/models proves credential-scoped availability but does not expose
  // per-model modality. Curated static model records supply documented facts;
  // unknown IDs remain modality-unknown rather than inheriting by name.
  return fallback?.capabilities ? {} : {};
}

async function fetchJson(fetchImpl, url, init) {
  const response = await fetchImpl(url, { ...init, signal: init?.signal || timeoutSignal() });
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok) {
    const message = clean(body?.error?.message || body?.message || body?.errors?.[0]?.message) || `HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return body;
}

export async function discoverOpenAIModels(apiKey, fetchImpl = fetch) {
  if (!clean(apiKey)) return failure('credential unavailable', false);
  try {
    const body = await fetchJson(fetchImpl, 'https://api.openai.com/v1/models', {
      headers: { authorization: `Bearer ${clean(apiKey)}` },
    });
    const models = (Array.isArray(body?.data) ? body.data : [])
      .map((row) => clean(row?.id))
      .filter(Boolean)
      .map((id) => baseRecord('openai', id, {
        source_url: 'https://api.openai.com/v1/models',
        capabilities: openAIModelCapabilities(id),
      }));
    return { attempted: true, ok: true, models, error: null };
  } catch (error) { return failure(error); }
}

/**
 * Credential-scoped Meta Model API discovery. The API establishes availability;
 * provider modality metadata or the documented Muse family contract establishes
 * image input. Unknown specialized models remain visible but are not chat-eligible.
 */
export async function discoverMetaModels(apiKey, fetchImpl = fetch) {
  if (!clean(apiKey)) return failure('credential unavailable', false);
  try {
    const body = await fetchJson(fetchImpl, 'https://api.meta.ai/v1/models', {
      headers: { authorization: 'Bearer ' + clean(apiKey) },
    });
    const models = (Array.isArray(body?.data) ? body.data : [])
      .map((row) => {
        const id = clean(row?.id);
        if (!id) return null;
        const museChat = /^muse-(?:spark|ember|wonder)-/i.test(id);
        const contributor = /-contributor$/i.test(id);
        const maxEffort = !contributor && /^(?:muse-spark-1\.3|muse-wonder-1\.0|muse-ember-1\.0)$/.test(id);
        const inputModalities = Array.isArray(row?.input_modalities) ? row.input_modalities.map(value => clean(value).toLowerCase()) : [];
        const imageInput = inputModalities.some(value => ['image', 'vision'].includes(value)) || museChat;
        const audioInput = inputModalities.some(value => ['audio', 'audio_input'].includes(value));
        const efforts = Array.isArray(row?.reasoning_efforts) && row.reasoning_efforts.length
          ? row.reasoning_efforts
          : museChat ? ['minimal', 'low', 'medium', 'high', 'xhigh', ...(maxEffort ? ['max'] : [])] : [];
        return baseRecord('meta', id, {
          label: clean(row?.display_name) || id,
          default_reasoning_effort: row?.default_reasoning_effort,
          reasoning_efforts: efforts.length ? efforts : undefined,
          service_tiers: Array.isArray(row?.service_tiers) ? row.service_tiers : undefined,
          source_url: 'https://api.meta.ai/v1/models',
          capabilities: {
            responses: museChat,
            chat_completions: museChat,
            text_output: museChat,
            agent_runtime: museChat,
            reasoning_effort: museChat && efforts.length > 0,
            fast: row?.capabilities?.fast === true,
            vision: imageInput,
            image_input: imageInput,
            audio_input: audioInput,
          },
          metadata: {
            created: row.created ?? null,
            owned_by: row.owned_by ?? null,
            input_modalities: inputModalities,
            reasoning_parameter: museChat && efforts.length ? 'reasoning_effort' : null,
            reasoning_effort_options: row?.reasoning_effort_options,
            service_tier_options: row?.service_tier_options,
            control_warnings: row?.control_warnings,
            capability_source: imageInput ? 'provider_api_modalities_or_muse_family_contract' : 'provider_api_models_only',
          },
        });
      }).filter(Boolean);
    return { attempted: true, ok: true, models, error: null };
  } catch (error) { return failure(error); }
}

export async function discoverAnthropicModels(apiKey, fetchImpl = fetch) {
  if (!clean(apiKey)) return failure('credential unavailable', false);
  try {
    const body = await fetchJson(fetchImpl, 'https://api.anthropic.com/v1/models?limit=1000', {
      headers: {
        'x-api-key': clean(apiKey),
        'anthropic-version': '2023-06-01',
      },
    });
    const models = (Array.isArray(body?.data) ? body.data : [])
      .map((row) => {
        const id = clean(row?.id);
        if (!id) return null;
        return baseRecord('anthropic', id, {
          label: clean(row?.display_name) || id,
          context_window: positiveInt(row?.max_input_tokens),
          max_output_tokens: positiveInt(row?.max_tokens),
          source_url: 'https://api.anthropic.com/v1/models',
          capabilities: { messages: true },
          metadata: { created_at: row?.created_at || null, type: row?.type || null, capability_source: 'provider_endpoint_contract' },
        });
      })
      .filter(Boolean);
    return { attempted: true, ok: true, models, error: null };
  } catch (error) { return failure(error); }
}

export async function discoverGeminiModels(apiKey, fetchImpl = fetch) {
  if (!clean(apiKey)) return failure('credential unavailable', false);
  try {
    const body = await fetchJson(
      fetchImpl,
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=${encodeURIComponent(clean(apiKey))}`,
      {},
    );
    const models = (Array.isArray(body?.models) ? body.models : [])
      .filter((row) => (row?.supportedGenerationMethods || []).includes('generateContent'))
      .map((row) => {
        const id = clean(row?.baseModelId || row?.name).replace(/^models\//, '');
        if (!id) return null;
        const providerDescription = clean(row?.description);
        const specializedOutput = /(?:text[- ]to[- ]speech|\btts\b|image generation|generate images?|transcription|transcribe|audio generation)/i.test(providerDescription);
        const inputModalities = Array.isArray(row?.inputModalities) ? row.inputModalities.map(value => clean(value).toLowerCase()) : [];
        const multimodalInput = !specializedOutput && /^gemini-/i.test(id);
        const imageInput = inputModalities.includes('image') || inputModalities.includes('vision') || multimodalInput;
        const audioInput = inputModalities.includes('audio') || inputModalities.includes('audio_input') || multimodalInput;
        const thinkingSupported = row?.thinking === true || Array.isArray(row?.thinking_levels) && row.thinking_levels.length > 0;
        // thinkingLevel is a Gemini 3+ request control. Earlier thinking models
        // use a different budget contract and must not receive this enum.
        const thinkingLevelApiSupported = /^gemini-(?:3|4)(?:[.-]|$)/i.test(id) && thinkingSupported;
        const allowedThinkingLevels = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);
        const thinkingLevels = thinkingLevelApiSupported && Array.isArray(row?.thinking_levels) && row.thinking_levels.length
          ? row.thinking_levels.map(value => clean(value).toLowerCase()).filter(value => allowedThinkingLevels.has(value))
          : thinkingLevelApiSupported ? ['low', 'medium', 'high'] : [];
        return baseRecord('gemini', id, {
          label: clean(row?.displayName) || id,
          context_window: positiveInt(row?.inputTokenLimit),
          max_output_tokens: positiveInt(row?.outputTokenLimit),
          default_reasoning_effort: row?.default_reasoning_effort,
          reasoning_efforts: thinkingLevels,
          service_tiers: Array.isArray(row?.service_tiers) ? row.service_tiers : undefined,
          source_url: 'https://generativelanguage.googleapis.com/v1beta/models',
          capabilities: {
            generate_content: true,
            text_output: !specializedOutput,
            thinking: thinkingSupported,
            reasoning_effort: thinkingLevelApiSupported && thinkingLevels.length > 0,
            fast: row?.capabilities?.fast === true,
            vision: imageInput,
            image_input: imageInput,
            audio_input: audioInput,
          },
          metadata: {
            version: row?.version || null,
            description: providerDescription || null,
            supported_generation_methods: row?.supportedGenerationMethods || [],
            input_modalities: inputModalities,
            reasoning_parameter: thinkingLevelApiSupported ? 'generationConfig.thinkingConfig.thinkingLevel' : null,
            reasoning_effort_options: row?.reasoning_effort_options,
            service_tier_options: row?.service_tier_options,
            control_warnings: row?.control_warnings,
            capability_source: inputModalities.length ? 'provider_api' : 'provider_api_gemini_model_family_contract',
            specialized_output: specializedOutput,
          },
        });
      })
      .filter(Boolean);
    return { attempted: true, ok: true, models, error: null };
  } catch (error) { return failure(error); }
}

function xaiPricing(row) {
  const published = resolveProviderPricing({ provider: 'xai', provider_model_id: clean(row?.id) });
  const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const input = positive(row?.prompt_text_token_price);
  const cached = positive(row?.cached_prompt_text_token_price);
  const output = positive(row?.completion_text_token_price);
  if (input == null || output == null) return published;
  // xAI model API prices are returned in nanos per token. Convert to USD / million tokens.
  const cachedNanos = cached ?? (published?.cached_input != null ? published.cached_input * 1000 : input);
  const knownThreshold = published?.thresholds?.[0];
  const reportedThreshold = positiveInt(row?.long_context_threshold);
  const longInput = positive(row?.prompt_text_token_price_long_context);
  const longCached = positive(row?.cached_prompt_text_token_price_long_context);
  const longOutput = positive(row?.completion_text_token_price_long_context);
  const threshold = reportedThreshold != null ? reportedThreshold - 1 : knownThreshold?.input_tokens_gt;
  // Partial live records do not erase independently documented long-context rates.
  // Unknown models with an incomplete declared long-context price are unpriceable.
  if (threshold != null && !knownThreshold && (longInput == null || longOutput == null)) return null;
  const multipliers = knownThreshold?.multipliers || {};
  return Object.freeze({
    currency: 'USD', unit: 'per_million_tokens', input: input / 1000,
    cached_input: cachedNanos / 1000, cache_write: 0, output: output / 1000,
    thresholds: Object.freeze(threshold != null ? [Object.freeze({
      input_tokens_gt: threshold, applies_to_full_request: true,
      multipliers: Object.freeze({
        input: longInput != null ? longInput / input : multipliers.input || 1,
        cached_input: longCached != null ? longCached / cachedNanos : multipliers.cached_input || 1,
        cache_write: 1,
        output: longOutput != null ? longOutput / output : multipliers.output || 1,
      }),
    })] : []),
    service_tier_multipliers: Object.freeze({ default: 1 }),
    source: 'https://api.x.ai/v1/models',
    ...(published ? { reference_source: published.source } : {}),
    as_of: new Date().toISOString().slice(0, 10),
  });
}

export async function discoverXaiModels(apiKey, fetchImpl = fetch) {
  if (!clean(apiKey)) return failure('credential unavailable', false);
  try {
    const auth = { authorization: 'Bearer ' + clean(apiKey) };
    const body = await fetchJson(fetchImpl, 'https://api.x.ai/v1/models', { headers: auth });
    let languageRows = [];
    try {
      const languageBody = await fetchJson(fetchImpl, 'https://api.x.ai/v1/language-models', { headers: auth });
      languageRows = Array.isArray(languageBody?.models) ? languageBody.models : [];
    } catch {
      // Keep full availability even if capability discovery is temporarily unavailable.
    }
    const languageById = new Map(languageRows.map((row) => [clean(row?.id), row]).filter(([id]) => id));
    const models = (Array.isArray(body?.data) ? body.data : [])
      .map((row) => {
        const id = clean(row?.id);
        if (!id) return null;
        const language = languageById.get(id) || null;
        const outputModalities = Array.isArray(language?.output_modalities)
          ? language.output_modalities.map(clean).filter(Boolean)
          : [];
        const inputModalities = Array.isArray(language?.input_modalities)
          ? language.input_modalities.map(value => clean(value).toLowerCase())
          : [];
        const imageInput = inputModalities.some(value => ['image', 'image_url', 'vision'].includes(value));
        const audioInput = inputModalities.some(value => ['audio', 'audio_input'].includes(value));
        return baseRecord('xai', id, {
          context_window: positiveInt(language?.context_length ?? row?.context_length),
          pricing: xaiPricing(row),
          source_url: 'https://api.x.ai/v1/models',
          capabilities: {
            responses: Boolean(language),
            text_output: Boolean(language) && outputModalities.includes('text'),
            vision: imageInput,
            image_input: imageInput,
            audio_input: audioInput,
          },
          metadata: {
            aliases: row?.aliases || language?.aliases || [],
            created: row?.created || language?.created || null,
            owned_by: row?.owned_by || language?.owned_by || null,
            input_modalities: inputModalities,
            output_modalities: outputModalities,
            capability_source: language ? 'provider_api_language_models' : 'provider_api_models_only',
          },
        });
      })
      .filter(Boolean);
    return { attempted: true, ok: true, models, error: null };
  } catch (error) { return failure(error); }
}


export async function discoverCursorModels(apiKey, fetchImpl = fetch) {
  if (!clean(apiKey)) return failure('credential unavailable', false);
  try {
    const body = await fetchJson(fetchImpl, 'https://api.cursor.com/v1/models', {
      headers: { authorization: `Bearer ${clean(apiKey)}` },
    });
    const models = (Array.isArray(body?.items) ? body.items : [])
      .map((row) => {
        const id = clean(row?.id);
        if (!id) return null;
        const params = Array.isArray(row?.parameters) ? row.parameters : [];
        const reasoning = params.find((param) => /reason|thinking/i.test(clean(param?.id)));
        const reasoningEfforts = Array.isArray(reasoning?.values)
          ? reasoning.values.map((entry) => clean(entry?.value)).filter(Boolean)
          : [];
        return baseRecord('cursor', id, {
          label: clean(row?.displayName) || id,
          reasoning_efforts: reasoningEfforts.length ? reasoningEfforts : ['auto'],
          source_url: 'https://api.cursor.com/v1/models',
          capabilities: { cursor_cloud_agent: true, agent_workflow: true },
          metadata: {
            description: clean(row?.description) || null,
            aliases: Array.isArray(row?.aliases) ? row.aliases : [],
            parameters: params,
            variants: Array.isArray(row?.variants) ? row.variants : [],
            capability_source: 'provider_api',
          },
        });
      })
      .filter(Boolean);
    return { attempted: true, ok: true, models, error: null };
  } catch (error) { return failure(error); }
}

function cloudflareTaskName(task) {
  if (typeof task === 'string') return clean(task);
  if (task && typeof task === 'object') return clean(task.name || task.id);
  return '';
}

export async function discoverCloudflareModels(apiToken, accountId, fetchImpl = fetch) {
  if (!clean(apiToken)) return failure('credential unavailable', false);
  if (!clean(accountId)) return failure('CLOUDFLARE_ACCOUNT_ID is required for Workers AI discovery');
  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(clean(accountId))}/ai/models/search`;
    const body = await fetchJson(fetchImpl, url, {
      headers: { authorization: `Bearer ${clean(apiToken)}` },
    });
    if (body?.success === false) throw new Error(clean(body?.errors?.[0]?.message) || 'Cloudflare API error');
    const models = (Array.isArray(body?.result) ? body.result : [])
      .map((row) => {
        const id = clean(row?.name);
        const task = cloudflareTaskName(row?.task);
        const taskLower = task.toLowerCase();
        // Text Generation = chat/agent pool. Text Embeddings = Vectorize / Workers AI embed pool.
        // Never drop embeddings here — chat allowlisting happens in inventory curation only.
        if (!id || (taskLower !== 'text generation' && taskLower !== 'text embeddings')) return null;
        const isEmbed = taskLower === 'text embeddings';
        const description = clean(row?.description);
        const inputModalities = Array.isArray(row?.input_modalities) ? row.input_modalities.map(value => clean(value).toLowerCase()) : [];
        const imageInput = !isEmbed && (inputModalities.some(value => ['image', 'vision'].includes(value)) || /\bvision\b|image understanding|image input|multimodal/i.test(description));
        const audioInput = !isEmbed && (inputModalities.some(value => ['audio', 'audio_input'].includes(value)) || /audio input|audio understanding|speech recognition/i.test(description));
        return baseRecord('cloudflare', id, {
          label: id,
          source_url: url,
          capabilities: {
            workers_ai: true,
            embeddings: isEmbed,
            agent_runtime: !isEmbed,
            vision: imageInput,
            image_input: imageInput,
            audio_input: audioInput,
          },
          metadata: {
            task,
            author: clean(row?.author) || null,
            description: description || null,
            input_modalities: inputModalities,
            capability_source: inputModalities.length || imageInput || audioInput ? 'provider_api_model_properties' : 'provider_api_task',
          },
        });
      })
      .filter(Boolean);
    return { attempted: true, ok: true, models, error: null, account_id: clean(accountId) };
  } catch (error) { return failure(error); }
}

export async function discoverProviderModels(provider, credential, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  switch (clean(provider).toLowerCase()) {
    case 'openai': return discoverOpenAIModels(credential?.value, fetchImpl);
    case 'meta': return discoverMetaModels(credential?.value, fetchImpl);
    case 'anthropic': return discoverAnthropicModels(credential?.value, fetchImpl);
    case 'gemini': return discoverGeminiModels(credential?.value, fetchImpl);
    case 'grok':
    case 'xai': return discoverXaiModels(credential?.value, fetchImpl);
    case 'cursor': return discoverCursorModels(credential?.value, fetchImpl);
    case 'cloudflare': return discoverCloudflareModels(credential?.value, credential?.account_id, fetchImpl);
    default: return failure(`unsupported provider: ${provider}`, false);
  }
}
