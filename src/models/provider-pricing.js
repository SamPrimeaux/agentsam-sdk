// Published provider list prices for providers whose billing surface is a plain
// per-token rate card. This is reference data used only to bound spend; a model
// absent from it has no verified upper bound and capped inference stays declined.
// Every row carries its source and the date that source was last updated.

const WORKERS_AI_SOURCE = 'https://developers.cloudflare.com/workers-ai/platform/pricing/';
const WORKERS_AI_AS_OF = '2026-12-14';
const META_SOURCE = 'https://dev.meta.ai/docs/pricing-rate-limits';
const META_AS_OF = '2026-12-22';
const ANTHROPIC_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing';
const GEMINI_SOURCE = 'https://ai.google.dev/gemini-api/docs/pricing';
const XAI_SOURCE = 'https://docs.x.ai/developers/pricing';
const PUBLISHED_AS_OF = '2026-12-28';

// USD per million tokens. `cached` is null where the provider lists no cached
// rate: those tokens are then charged at the full input rate, never discounted.
const WORKERS_AI_RATES = Object.freeze({
  '@cf/openai/gpt-oss-120b': Object.freeze({ input: 0.35, cached: null, output: 0.75 }),
  '@cf/qwen/qwen2.5-coder-32b-instruct': Object.freeze({ input: 0.66, cached: null, output: 1.0 }),
  '@cf/moonshotai/kimi-k2.7-code': Object.freeze({ input: 0.95, cached: 0.19, output: 4.0 }),
  '@cf/zai-org/glm-5.3': Object.freeze({ input: 1.4, cached: 0.26, output: 4.4 }),
  '@cf/deepseek-ai/deepseek-v4-pro-0813': Object.freeze({ input: 1.32, cached: 0.044, output: 3.96 }),
  '@cf/deepseek-ai/deepseek-v4-flash-0731': Object.freeze({ input: 0.44, cached: 0.014, output: 1.32 }),
  '@cf/qwen/qwen3.8-27b': Object.freeze({ input: 0.45, cached: null, output: 3.2 }),
  '@cf/meta/llama-4-scout-17b-16e-instruct': Object.freeze({ input: 0.27, cached: null, output: 0.85 }),
  '@cf/meta/llama-3.2-11b-vision-instruct': Object.freeze({ input: 0.049, cached: null, output: 0.676 }),
});

// Meta Model API Standard-mode list prices, USD per million tokens. Ember 1.0
// bills the whole request at 3x once input passes 200K tokens (cached included);
// Ember 1.1, Spark and Wonder have no long-context premium.
const META_RATES = Object.freeze({
  'muse-wonder-1.0': Object.freeze({ input: 4.0, cached: 0.2, output: 20.0 }),
  'muse-spark-1.3': Object.freeze({ input: 1.25, cached: 0.15, output: 4.25 }),
  'muse-spark-1.2': Object.freeze({ input: 1.25, cached: 0.15, output: 4.25 }),
  'muse-spark-1.1': Object.freeze({ input: 1.25, cached: 0.15, output: 4.25 }),
  'muse-ember-1.1': Object.freeze({ input: 0.07, cached: 0.002, output: 0.35 }),
  'muse-ember-1.0': Object.freeze({
    input: 0.10, cached: 0.004, output: 0.50,
    thresholds: Object.freeze([Object.freeze({
      input_tokens_gt: 200_000,
      multipliers: Object.freeze({ input: 3, cached_input: 3, cache_write: 1, output: 3 }),
    })]),
  }),
});

// Anthropic standard (global, non-fast) list prices. `write` is the five-minute
// cache write the Messages adapter requests. Dated snapshots share these rates.
const claude = (input, write, cached, output, thresholds) => Object.freeze({ input, write, cached, output, ...(thresholds ? { thresholds } : {}) });
const above = (input_tokens_gt, input, cached_input, cache_write, output) => Object.freeze([
  Object.freeze({ input_tokens_gt, multipliers: Object.freeze({ input, cached_input, cache_write, output }) }),
]);
const ANTHROPIC_RATES = Object.freeze({
  'claude-fable-5-2': claude(8, 10, 0.2, 40),
  'claude-fable-5-1': claude(10, 12.5, 0.25, 50),
  'claude-fable-5': claude(10, 12.5, 1, 50),
  'claude-mythos-5-2': claude(8, 10, 0.2, 40),
  'claude-mythos-5-1': claude(10, 12.5, 0.25, 50),
  'claude-mythos-5': claude(10, 12.5, 1, 50),
  'claude-opus-5-6': claude(4, 5, 0.2, 20),
  'claude-opus-5-5': claude(4, 5, 0.2, 20),
  'claude-opus-5': claude(5, 6.25, 0.5, 25),
  'claude-opus-4-8': claude(5, 6.25, 0.5, 25),
  'claude-opus-4-7': claude(5, 6.25, 0.5, 25),
  'claude-opus-4-6': claude(5, 6.25, 0.5, 25),
  'claude-opus-4-5': claude(5, 6.25, 0.5, 25),
  'claude-opus-4-1': claude(15, 18.75, 1.5, 75),
  'claude-opus-4': claude(15, 18.75, 1.5, 75),
  'claude-sonnet-5-6': claude(2, 2.5, 0.1, 10),
  'claude-sonnet-5-5': claude(2, 2.5, 0.1, 10),
  'claude-sonnet-5': claude(2, 2.5, 0.2, 10),
  'claude-sonnet-4-6': claude(3, 3.75, 0.3, 15),
  'claude-sonnet-4-5': claude(3, 3.75, 0.3, 15),
  'claude-sonnet-4': claude(3, 3.75, 0.3, 15),
  'claude-haiku-5-5': claude(0.1, 0.125, 0.01, 0.5, above(100_000, 5, 5, 5, 5)),
  'claude-haiku-4-5': claude(1, 1.25, 0.1, 5),
});

// Gemini paid Standard prices. Audio input is billed higher on some models; those
// rows carry the audio rate so a mixed request is never under-reserved. 3.8 and 3.6
// Flash carry the list price that applies from 2027-01-01, not the 2026 discount.
// Gemini 4 rows carry the 1.25x cache write that starts 2027-01-12.
const gemini = (input, cached, output, write, thresholds) => Object.freeze({ input, cached, output, ...(write ? { write } : {}), ...(thresholds ? { thresholds } : {}) });
const GEMINI_RATES = Object.freeze({
  'gemini-4-carbon': gemini(4, 0.2, 20, 5),
  'gemini-4-neon': gemini(3, 0.15, 15, 3.75),
  'gemini-4-hydrogen': gemini(1.5, 0.075, 7.5, 1.875),
  'gemini-helium': gemini(1.5, 0.075, 7.5, 1.875),
  'gemini-3.8-flash': gemini(1.5, 0.15, 7.5),
  'gemini-3.6-flash': gemini(1.5, 0.15, 7.5),
  'gemini-3.5-flash-lite': gemini(0.3, 0.03, 2.5),
  'gemini-3.1-flash-lite': gemini(0.5, 0.05, 1.5),
  'gemini-3.1-pro-preview': gemini(2, 0.2, 12, 0, above(200_000, 2, 2, 1, 1.5)),
  'gemini-3.1-pro-preview-customtools': gemini(2, 0.2, 12, 0, above(200_000, 2, 2, 1, 1.5)),
  'gemini-3-flash-preview': gemini(1, 0.1, 3),
  'gemini-2.5-flash-lite': gemini(0.3, 0.03, 0.4),
});

// xAI bills the whole request at the long-context rate once the prompt reaches 200K.
const grok = (input, cached, output) => Object.freeze({ input, cached, output, thresholds: above(199_999, 2, 2, 1, 2) });
const XAI_RATES = Object.freeze({
  'grok-4.7': grok(2, 0.5, 6),
  'grok-4.6': grok(2, 0.5, 6),
  'grok-4.5': grok(2, 0.3, 6),
  'grok-4.3': grok(1.25, 0.2, 2.5),
  'grok-4.20-multi-agent-0309': grok(1.25, 0.2, 2.5),
  'grok-4.20-0309-reasoning': grok(1.25, 0.2, 2.5),
  'grok-4.20-0309-non-reasoning': grok(1.25, 0.2, 2.5),
});

function rateCardPricing(rate, source, asOf) {
  return Object.freeze({
    currency: 'USD',
    unit: 'per_million_tokens',
    input: rate.input,
    cached_input: rate.cached ?? rate.input,
    cache_write: rate.write ?? 0,
    output: rate.output,
    thresholds: rate.thresholds ?? Object.freeze([]),
    service_tier_multipliers: Object.freeze({ default: 1 }),
    source,
    as_of: asOf,
  });
}

const priced = (rates, source, asOf) => Object.freeze(Object.fromEntries(
  Object.entries(rates).map(([id, rate]) => [id, rateCardPricing(rate, source, asOf)]),
));
const PROVIDER_PRICING = Object.freeze({
  cloudflare: priced(WORKERS_AI_RATES, WORKERS_AI_SOURCE, WORKERS_AI_AS_OF),
  meta: priced(META_RATES, META_SOURCE, META_AS_OF),
  anthropic: priced(ANTHROPIC_RATES, ANTHROPIC_SOURCE, PUBLISHED_AS_OF),
  gemini: priced(GEMINI_RATES, GEMINI_SOURCE, PUBLISHED_AS_OF),
  xai: priced(XAI_RATES, XAI_SOURCE, PUBLISHED_AS_OF),
});

function publishedRate(provider, id) {
  const rates = PROVIDER_PRICING[provider === 'grok' ? 'xai' : provider];
  if (!rates) return null;
  if (Object.hasOwn(rates, id)) return rates[id];
  const undated = provider === 'anthropic' ? id.replace(/-20\d{6}$/, '') : id;
  return Object.hasOwn(rates, undated) ? rates[undated] : null;
}

/**
 * Pricing for a model record: the record's own pricing when it carries one,
 * otherwise the published reference rate for its provider and model id.
 * Returns null when no verified price exists.
 */
export function resolveProviderPricing(record) {
  if (record?.pricing) return record.pricing;
  const provider = String(record?.provider || '').toLowerCase();
  const id = String(record?.provider_model_id || '');
  return publishedRate(provider, id);
}

/**
 * Published rate for a model key alone, for hosts that hold no full record for it.
 * Accepts `provider:id` or the bare provider model id. Null when none is published.
 */
export function publishedPricingForModel(modelKey) {
  const key = String(modelKey || '').trim();
  const separator = key.indexOf(':');
  if (separator > 0) return publishedRate(key.slice(0, separator).toLowerCase(), key.slice(separator + 1));
  for (const provider of Object.keys(PROVIDER_PRICING)) {
    const rate = publishedRate(provider, key);
    if (rate) return rate;
  }
  return null;
}

export function listProviderPricing(provider) {
  return PROVIDER_PRICING[String(provider || '').toLowerCase()] ?? Object.freeze({});
}
