/**
 * AgentSam memory retrieval + projection core — SDK-canonical, pure logic.
 *
 * Companion to src/memory/commit.js. The worker endpoint, the projection
 * consumer, the CLI, and packages share these decisions instead of
 * re-deriving them per surface:
 *
 * - Sensitivity: confidential/secret records are NEVER projected to a
 *   vector lane and never returned by retrieval. Safer than projecting
 *   with metadata and trusting every query to filter: a withheld record
 *   has no vector to leak. (Lexical/exact retrieval applies the same
 *   exclusion in D1.)
 * - Relevance gating: retrieval merges exact-key, lexical (FTS5), and
 *   semantic (Vectorize) candidates, drops anything under the relevance
 *   threshold, caps top-k, and reports per-source scores. Nothing here
 *   injects into chat; consumers decide, with these scores in hand.
 * - Projection retries: bounded attempts with exponential backoff, then
 *   dead-letter (status 'failed', no next attempt) with last_error kept.
 * - Backend contract: every projection/retrieval backend implements
 *   { name, health(), upsert(vectors), query(vector, options),
 *     delete(ids) } and must pass the contract suite in
 *   test/unit/memory-retrieval.test.mjs (fakes in CI, clearly labeled).
 *   Zero-config default is D1 lexical — no integration required, ever.
 *   External backends (Supabase/Postgres pgvector) are opt-in only.
 */

import { PANEL_SENSITIVITIES, WITHHELD_SENSITIVITIES } from './commit.js';

export const MEMORY_VECTORIZE_INDEX = 'agentsam-memory-bge-m3-1024';
export const MEMORY_EMBED_MODEL = '@cf/baai/bge-m3';
export const MEMORY_EMBED_DIMS = 1024;
// Compatibility export: a gateway is optional, never a required service.
export const MEMORY_AI_GATEWAY_ID = '';

/** Cloudflare deployment defaults, not memory-system invariants.
 * A different embedding space must use a separate, correctly provisioned
 * index. Changing a profile requires reprojecting canonical text.
 */
export function resolveCloudflareMemoryProfile(env = {}) {
  const model = String(env.AGENTSAM_MEMORY_EMBED_MODEL ?? MEMORY_EMBED_MODEL).trim();
  const dimensions = Number(env.AGENTSAM_MEMORY_EMBED_DIMS ?? MEMORY_EMBED_DIMS);
  const index = String(env.AGENTSAM_MEMORY_VECTORIZE_INDEX ?? MEMORY_VECTORIZE_INDEX).trim();
  const gatewayId = String(env.AGENTSAM_MEMORY_AI_GATEWAY_ID ?? '').trim();
  if (!model || !index || !Number.isInteger(dimensions) || dimensions <= 0) {
    throw new Error('memory_embedding_profile_invalid');
  }
  if (index === MEMORY_VECTORIZE_INDEX &&
      (model !== MEMORY_EMBED_MODEL || dimensions !== MEMORY_EMBED_DIMS)) {
    throw new Error('memory_embedding_profile_requires_separate_index');
  }
  return { model, dimensions, index, gatewayId,
    key: JSON.stringify(['cloudflare_workers_ai', model, dimensions, 'cosine', index]) };
}

/** Provider-specific embedding adapter. Never silently retry via a different
 * provider or omit an explicitly requested gateway on failure.
 */
export async function embedCloudflareMemoryText(ai, text, profile) {
  if (typeof ai?.run !== 'function') throw new Error('workers_ai_binding_missing');
  const input = { text: [text] };
  const response = profile.gatewayId
    ? await ai.run(profile.model, input, { gateway: { id: profile.gatewayId, skipCache: false } })
    : await ai.run(profile.model, input);
  const embedding = response?.data?.[0] ?? response?.result?.[0];
  if (!Array.isArray(embedding) || embedding.length !== profile.dimensions ||
      !embedding.every(Number.isFinite)) {
    throw new Error(`unexpected_embedding_dimensions:${embedding?.length ?? 0}`);
  }
  return embedding;
}

export const RETRIEVAL_DEFAULTS = Object.freeze({
  limit: 8,
  maxLimit: 20,
  // Cosine similarity floor for semantic candidates. Below this a match
  // is noise at memory scale; consumers may raise, never silently lower
  // past MIN_THRESHOLD.
  threshold: 0.55,
  minThreshold: 0.35,
});

export const PROJECTION_RETRY = Object.freeze({
  maxAttempts: 5,
  baseDelaySeconds: 60,
  maxDelaySeconds: 3600,
  batchSize: 25,
});

/* ------------------------------------------------------------------ */
/* Sensitivity + projection decisions                                  */
/* ------------------------------------------------------------------ */

export function isWithheldSensitivity(sensitivity) {
  return WITHHELD_SENSITIVITIES.includes(sensitivity ?? 'normal');
}

/**
 * Decide what the projection consumer does with one queued row.
 * record: the current D1 record (or null if gone).
 * Returns { action: 'upsert'|'delete'|'skip', reason }.
 */
export function decideProjection(row, record) {
  const operation = row?.operation ?? 'upsert';
  if (operation === 'delete' || operation === 'deactivate') {
    return { action: 'delete', reason: operation };
  }
  if (!record) return { action: 'delete', reason: 'record_gone' };
  if ((record.status ?? 'active') !== 'active') {
    return { action: 'delete', reason: 'record_inactive' };
  }
  if (isWithheldSensitivity(record.sensitivity)) {
    // Never projected. Delete defensively in case an earlier lane or a
    // sensitivity upgrade left a vector behind.
    return { action: 'delete', reason: 'withheld_sensitivity' };
  }
  if (Number(record.revision ?? 1) !== Number(row.revision ?? 1)) {
    // A newer revision owns the vector; this row is stale.
    return { action: 'skip', reason: 'superseded_revision' };
  }
  return { action: 'upsert', reason: 'active' };
}

/** Next retry delay in seconds, or null when the row dead-letters. */
export function projectionRetryDelaySeconds(attempts) {
  const n = Number(attempts) || 0;
  if (n >= PROJECTION_RETRY.maxAttempts) return null;
  return Math.min(
    PROJECTION_RETRY.baseDelaySeconds * 2 ** n,
    PROJECTION_RETRY.maxDelaySeconds,
  );
}

export function embeddingTextForRecord(record) {
  return [record.title ?? '', record.summary ?? '', record.content ?? '']
    .map(part => String(part).trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 8000);
}

export function vectorMetadataForRecord(record) {
  return {
    account_id: record.account_id,
    sensitivity: record.sensitivity ?? 'normal',
    memory_type: record.memory_type,
    memory_key: record.memory_key,
  };
}

export function canReuseProjection(previous, record, profileKey = null) {
  if (!previous || previous.status !== 'completed' || previous.operation !== 'upsert') return false;
  if (String(previous.semantic_hash ?? '') !== String(record?.semantic_hash ?? '')) return false;
  let metadata;
  try { metadata = JSON.parse(previous.payload_json || '{}'); } catch { return false; }
  return (!profileKey || metadata?.embedding_profile === profileKey)
    && metadata?.account_id === record.account_id
    && metadata?.memory_key === record.memory_key
    && metadata?.memory_type === record.memory_type
    && (metadata?.sensitivity ?? 'normal') === (record.sensitivity ?? 'normal');
}

/* ------------------------------------------------------------------ */
/* Lexical (FTS5) query building                                       */
/* ------------------------------------------------------------------ */

/**
 * Turn free text into a safe FTS5 MATCH expression: quoted terms joined
 * by OR, so user input can never inject FTS operators. Returns null
 * when nothing searchable remains.
 */
export function ftsMatchExpression(query) {
  const terms = String(query ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .map(term => term.trim())
    .filter(term => term.length >= 2)
    .slice(0, 12);
  if (!terms.length) return null;
  return terms.map(term => `"${term.replaceAll('"', '')}"`).join(' OR ');
}

/* ------------------------------------------------------------------ */
/* Retrieval merge + relevance gating                                  */
/* ------------------------------------------------------------------ */

export function resolveRetrievalOptions(options = {}) {
  const limit = Math.min(
    Math.max(1, Number(options.limit) || RETRIEVAL_DEFAULTS.limit),
    RETRIEVAL_DEFAULTS.maxLimit,
  );
  const requested = Number(options.threshold);
  const threshold = Number.isFinite(requested)
    ? Math.min(0.99, Math.max(RETRIEVAL_DEFAULTS.minThreshold, requested))
    : RETRIEVAL_DEFAULTS.threshold;
  return { limit, threshold };
}

/**
 * Merge candidates from the three sources into one ranked, gated list.
 * exact:    [{ id }]                       — key lookup, always kept
 * lexical:  [{ id, rank }]                 — FTS5 bm25 (lower = better)
 * semantic: [{ id, score }]                — cosine similarity
 * Records withheld by sensitivity must already be excluded by callers;
 * merge additionally drops any candidate flagged withheld.
 * Returns [{ id, score, sources: { exact, lexical, semantic } }]
 * where score is the best normalized signal (exact = 1).
 */
export function mergeRetrievalCandidates({ exact = [], lexical = [], semantic = [] } = {}, options = {}) {
  const { limit, threshold } = resolveRetrievalOptions(options);
  const byId = new Map();
  const entry = id => {
    if (!byId.has(id)) byId.set(id, { id, score: 0, sources: {} });
    return byId.get(id);
  };

  for (const hit of exact) {
    if (!hit?.id || hit.withheld) continue;
    const e = entry(hit.id);
    e.sources.exact = true;
    e.score = 1;
  }

  // bm25 ranks are negative-ish and unbounded; normalize within the set
  // to (0,1] preserving order, best hit = 1 before weighting.
  const ranks = lexical.filter(hit => hit?.id && !hit.withheld && Number.isFinite(Number(hit.rank)));
  if (ranks.length) {
    const best = Math.min(...ranks.map(hit => Number(hit.rank)));
    const worst = Math.max(...ranks.map(hit => Number(hit.rank)));
    const span = worst - best;
    for (const hit of ranks) {
      const normalized = span === 0 ? 1 : 1 - (Number(hit.rank) - best) / span;
      // Lexical alone caps below exact/semantic certainty.
      const weighted = 0.5 + 0.45 * normalized;
      const e = entry(hit.id);
      e.sources.lexical = { rank: Number(hit.rank), normalized };
      e.score = Math.max(e.score, weighted);
    }
  }

  for (const hit of semantic) {
    if (!hit?.id || hit.withheld) continue;
    const score = Number(hit.score);
    if (!Number.isFinite(score) || score < threshold) continue;
    const e = entry(hit.id);
    e.sources.semantic = { score };
    e.score = Math.max(e.score, Math.min(1, score));
  }

  return [...byId.values()]
    .filter(e => e.sources.exact || e.score >= Math.min(threshold, 0.5))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* Backend contract                                                    */
/* ------------------------------------------------------------------ */

/**
 * Every projection/retrieval backend implements this shape. The doctor
 * and the contract suite speak only this interface, so "pluggable"
 * means provable, not declared. health() must probe, never assert:
 * return { ok: true|false|null, detail } — null means unprobed/unknown.
 */
export const MEMORY_BACKENDS = Object.freeze({
  cloudflare_vectorize: {
    kind: 'vector',
    description: 'Cloudflare Vectorize (agentsam-memory-bge-m3-1024, BGE-M3 1024)',
    requiresIntegration: false,
  },
  local_exact: {
    kind: 'lexical',
    description: 'D1 exact-key + FTS5 lexical — zero-config default',
    requiresIntegration: false,
  },
  supabase_pgvector: {
    kind: 'vector',
    description: 'Supabase pgvector via node-api bridge (opt-in, least preferred)',
    requiresIntegration: true,
  },
  postgres_pgvector: {
    kind: 'vector',
    description: 'Postgres pgvector (opt-in)',
    requiresIntegration: true,
  },
  none: {
    kind: 'none',
    description: 'No projection; D1 record + lexical only',
    requiresIntegration: false,
  },
});

export function assertMemoryBackend(backend) {
  const required = ['name', 'health', 'upsert', 'query', 'delete'];
  for (const key of required) {
    if (backend?.[key] === undefined) {
      throw new Error(`memory backend missing ${key}`);
    }
  }
  if (!Object.hasOwn(MEMORY_BACKENDS, backend.name)) {
    throw new Error(`unknown memory backend: ${backend.name}`);
  }
  return backend;
}

export { PANEL_SENSITIVITIES };
