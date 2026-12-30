// Published provider list prices for providers whose billing surface is a plain
// per-token rate card. This is reference data used only to bound spend; a model
// absent from it has no verified upper bound and capped inference stays declined.
// Every row carries its source and the date that source was last updated.

const WORKERS_AI_SOURCE = 'https://developers.cloudflare.com/workers-ai/platform/pricing/';
const WORKERS_AI_AS_OF = '2026-12-14';
const GEMINI_SOURCE = 'https://aistudio.google.com/docs/pricing#gemini-helium';
const GEMINI_AS_OF = '2026-12-27';
const META_SOURCE = 'https://dev.meta.ai/docs/pricing-rate-limits';
const META_AS_OF = '2026-12-22';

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

function rateCardPricing(rate, source, asOf) {
  return Object.freeze({
    currency: 'USD',
    unit: 'per_million_tokens',
    input: rate.input,
    cached_input: rate.cached ?? rate.input,
    cache_write: 0,
    output: rate.output,
    thresholds: rate.thresholds ?? Object.freeze([]),
    service_tier_multipliers: Object.freeze({ default: 1 }),
    source,
    as_of: asOf,
  });
}

// Gemini Developer API Standard, USD per million tokens. Helium uses
// implicit caching; output pricing includes thinking tokens. Google has
// announced a cache-write billing change effective January 12, 2027.
// Do not admit capped Helium requests using this expiring reference beyond
// that date until the new cache-write accounting is implemented and verified.
const GEMINI_HELIUM_RATE = rateCardPricing(
  { input: 1.50, cached: 0.075, output: 7.50 }, GEMINI_SOURCE, GEMINI_AS_OF,
);
const GEMINI_HELIUM_RATE_EXPIRES = Date.UTC(2027, 0, 12);

const PROVIDER_PRICING = Object.freeze({
  gemini: Object.freeze({ 'gemini-helium': GEMINI_HELIUM_RATE }),
  cloudflare: Object.freeze(Object.fromEntries(
    Object.entries(WORKERS_AI_RATES).map(([id, rate]) => [id, rateCardPricing(rate, WORKERS_AI_SOURCE, WORKERS_AI_AS_OF)]),
  )),
  meta: Object.freeze(Object.fromEntries(
    Object.entries(META_RATES).map(([id, rate]) => [id, rateCardPricing(rate, META_SOURCE, META_AS_OF)]),
  )),
});

/**
 * Pricing for a model record: the record's own pricing when it carries one,
 * otherwise the published reference rate for its provider and model id.
 * Returns null when no verified price exists.
 */
export function resolveProviderPricing(record) {
  if (record?.pricing) return record.pricing;
  const provider = String(record?.provider || '').toLowerCase();
  const id = String(record?.provider_model_id || '');
  if (provider === 'gemini' && id === 'gemini-helium' && Date.now() >= GEMINI_HELIUM_RATE_EXPIRES) return null;
  return PROVIDER_PRICING[provider]?.[id] ?? null;
}

export function listProviderPricing(provider) {
  const key = String(provider || '').toLowerCase();
  if (key === 'gemini' && Date.now() >= GEMINI_HELIUM_RATE_EXPIRES) return Object.freeze({});
  return PROVIDER_PRICING[key] ?? Object.freeze({});
}
