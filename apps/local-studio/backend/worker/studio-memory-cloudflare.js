/** Cloudflare host composition. The knowledge core never reads host bindings.
 * This deployment selects BGE-M3 and its existing index. Alternative hosts
 * supply their own implementation/profile; no gateway or additional env vars.
 */
import { createEmbeddingProfile, validateEmbeddingVector } from '@inneranimalmedia/agentsam-sdk/memory/retrieval';

export const STUDIO_MEMORY_PROFILE = createEmbeddingProfile({
  provider: 'cloudflare_workers_ai',
  model: '@cf/baai/bge-m3',
  dimensions: 1024,
  metric: 'cosine',
  index: 'agentsam-memory-bge-m3-1024',
});

export function studioMemoryProjectionTarget(canonical = true) {
  // The legacy schema cannot represent this target. Do not silently
  // choose an external service when the canonical schema is missing.
  return canonical ? 'cloudflare_vectorize' : 'none';
}

export function resolveCloudflareMemoryProfile() {
  return STUDIO_MEMORY_PROFILE;
}

export async function embedCloudflareMemoryText(ai, text, profile) {
  if (typeof ai?.run !== 'function') throw new Error('workers_ai_binding_missing');
  const response = await ai.run(profile.model, { text: [text] });
  return validateEmbeddingVector(response?.data?.[0] ?? response?.result?.[0], profile);
}
