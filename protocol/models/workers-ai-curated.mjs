/**
 * Canonical Cloudflare Workers AI curated candidates shared by SDK and Studio.
 * This is eligibility data, not proof a model is executable.
 */
export const WORKERS_AI_CURATED_MODEL_IDS = Object.freeze([
  '@cf/qwen/qwen2.5-coder-32b-instruct',
  '@cf/moonshotai/kimi-k2.7-code',
  '@cf/zai-org/glm-5.3',
  '@cf/deepseek-ai/deepseek-v4-pro-0813',
  '@cf/deepseek-ai/deepseek-v4-flash-0731',
  '@cf/qwen/qwen3.8-27b',
  '@cf/openai/gpt-oss-120b',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/meta/llama-3.2-11b-vision-instruct',
]);

export const WORKERS_AI_VISION_MODEL_IDS = Object.freeze([
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/meta/llama-3.2-11b-vision-instruct',
]);

/**
 * Documented context window per curated model, from its page under
 * developers.cloudflare.com/workers-ai/models/. Workers AI model search does not
 * report it, and a capped call cannot be bounded without it.
 */
export const WORKERS_AI_CONTEXT_WINDOWS = Object.freeze({
  '@cf/qwen/qwen2.5-coder-32b-instruct': 32_768,
  '@cf/moonshotai/kimi-k2.7-code': 262_144,
  '@cf/zai-org/glm-5.3': 1_048_576,
  '@cf/deepseek-ai/deepseek-v4-pro-0813': 1_048_576,
  '@cf/deepseek-ai/deepseek-v4-flash-0731': 1_048_576,
  '@cf/qwen/qwen3.8-27b': 262_144,
  '@cf/openai/gpt-oss-120b': 128_000,
  '@cf/meta/llama-4-scout-17b-16e-instruct': 131_000,
  '@cf/meta/llama-3.2-11b-vision-instruct': 128_000,
});
