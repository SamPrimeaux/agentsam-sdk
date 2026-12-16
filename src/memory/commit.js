/**
 * AgentSam memory commit core — the SDK-canonical implementation.
 *
 * One reusable core for every consumer: the studio worker endpoint is one
 * consumer today; the CLI and packages consume the same validation, hash
 * specification, and commit decisions instead of duplicating them. The SDK
 * is canonical — other deployments adopt this specification; this module
 * does not contort itself for any hosted variant.
 *
 * Hash specification, version 1 (MEMORY_HASH_VERSION):
 *   content_hash  = sha256_hex("agentsam-memory/content/v1\n" + canonical)
 *     canonical   = JSON.stringify([memory_key, memory_type, title, content,
 *                     summary, tags, sensitivity])
 *                   null title/summary as "", tags sorted lexicographically,
 *                   strings exactly as stored (validation trims first).
 *   semantic_hash = sha256_hex("agentsam-memory/semantic/v1\n" + normalized)
 *     normalized  = title/summary/content joined by newlines, Unicode NFKC,
 *                   lowercased, whitespace runs collapsed, trimmed. Cosmetic
 *                   edits keep the same semantic identity so projection
 *                   consumers can skip re-embedding.
 * Every write records the hash version (hash_version column on the
 * canonical schema; metadata_json.hash_version on the legacy schema), so
 * future algorithm changes never silently invalidate rows.
 *
 * Canonical schema: agentsam_memory_records + agentsam_memory_projections
 * (see MEMORY_SCHEMA_SQL and migration 1477). Account-owned throughout:
 * account_id is the authority; repository/project are optional semantic
 * scope, never authorization. Projection target is pluggable — the outbox
 * is a queue of named targets, not one hardcoded lane.
 */

export const MEMORY_HASH_VERSION = 1;
export const MEMORY_TYPES = ['fact', 'preference', 'decision', 'policy', 'state', 'procedure'];
export const MEMORY_SENSITIVITIES = ['normal', 'internal', 'confidential', 'secret'];
export const PANEL_SENSITIVITIES = ['normal', 'internal'];
export const WITHHELD_SENSITIVITIES = ['confidential', 'secret'];
export const MEMORY_KEY_PATTERN = /^[a-z][a-z0-9_-]*:[a-z0-9_-]+:[a-z0-9_-]+$/i;
const MAX_CONTENT_BYTES = 65536;



/* ------------------------------------------------------------------ */
/* Pure commit logic (unit-tested in test/unit/memory-commit.test.mjs) */
/* ------------------------------------------------------------------ */

export function validateMemoryInput(data, { partial = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const out = {};
  const has = name => data[name] !== undefined;

  if (!partial || has('key')) {
    const key = String(data.key ?? '').trim().toLowerCase();
    if (!MEMORY_KEY_PATTERN.test(key) || key.length > 160) return null;
    out.key = key;
  }
  if (!partial || has('type')) {
    const type = String(data.type ?? out.key?.split(':')[0] ?? '').trim().toLowerCase();
    // The table CHECK admits six types; the CLI also names event/error,
    // which the installed schema would reject — validation follows schema.
    if (!MEMORY_TYPES.includes(type)) return null;
    out.type = type;
  }
  if (!partial || has('title')) {
    const title = data.title == null ? null : String(data.title).trim();
    if (title !== null && (title.length < 1 || title.length > 240)) return null;
    out.title = title;
  }
  if (!partial || has('content')) {
    const content = String(data.content ?? '').trim();
    if (!content || new TextEncoder().encode(content).length > MAX_CONTENT_BYTES) return null;
    out.content = content;
  }
  if (has('summary')) {
    const summary = data.summary == null ? null : String(data.summary).trim();
    if (summary !== null && summary.length > 1000) return null;
    out.summary = summary || null;
  } else if (!partial) out.summary = null;
  if (has('importance')) {
    const importance = Number(data.importance);
    if (!Number.isInteger(importance) || importance < 1 || importance > 10) return null;
    out.importance = importance;
  } else if (!partial) out.importance = 5;
  if (has('tags')) {
    if (!Array.isArray(data.tags) || data.tags.length > 12) return null;
    const tags = data.tags.map(tag => String(tag).trim().toLowerCase()).filter(Boolean);
    if (tags.some(tag => tag.length > 48)) return null;
    out.tags = [...new Set(tags)];
  } else if (!partial) out.tags = [];
  if (has('pinned')) {
    if (typeof data.pinned !== 'boolean') return null;
    out.pinned = data.pinned;
  } else if (!partial) out.pinned = false;
  if (has('sensitivity')) {
    const sensitivity = String(data.sensitivity).trim().toLowerCase();
    if (!MEMORY_SENSITIVITIES.includes(sensitivity)) return null;
    out.sensitivity = sensitivity;
  } else if (!partial) out.sensitivity = 'normal';
  if (has('idempotencyKey')) {
    const idempotencyKey = String(data.idempotencyKey).trim();
    if (!idempotencyKey || idempotencyKey.length > 160) return null;
    out.idempotencyKey = idempotencyKey;
  }
  if (has('sourceRef')) {
    const sourceRef = data.sourceRef == null ? null : String(data.sourceRef).trim();
    if (sourceRef !== null && sourceRef.length > 500) return null;
    out.sourceRef = sourceRef || null;
  }
  return out;
}

export function canonicalContentInput(record) {
  return JSON.stringify([
    record.key,
    record.type,
    record.title ?? '',
    record.content,
    record.summary ?? '',
    [...(record.tags ?? [])].sort(),
    record.sensitivity ?? 'normal',
  ]);
}

export function normalizeSemanticText(record) {
  return [record.title ?? '', record.summary ?? '', record.content]
    .join('\n')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function hashMemoryRecord(record) {
  const [contentHash, semanticHash] = await Promise.all([
    sha256Hex(`agentsam-memory/content/v${MEMORY_HASH_VERSION}\n${canonicalContentInput(record)}`),
    sha256Hex(`agentsam-memory/semantic/v${MEMORY_HASH_VERSION}\n${normalizeSemanticText(record)}`),
  ]);
  return { contentHash, semanticHash, hashVersion: MEMORY_HASH_VERSION };
}

/** Editable-field equality, independent of which algorithm hashed the row. */
export function memoryFieldsEqual(existing, next) {
  const tagsOf = value => {
    if (Array.isArray(value)) return [...value].sort();
    try {
      const parsed = JSON.parse(value || '[]');
      return Array.isArray(parsed) ? [...parsed].sort() : [];
    } catch { return []; }
  };
  return existing.memory_key === next.key
    && existing.memory_type === next.type
    && (existing.title ?? null) === (next.title ?? null)
    && existing.content === next.content
    && (existing.summary ?? null) === (next.summary ?? null)
    && Number(existing.importance ?? 5) === Number(next.importance ?? 5)
    && JSON.stringify(tagsOf(existing.tags)) === JSON.stringify(tagsOf(next.tags))
    && (Number(existing.is_pinned) === 1) === Boolean(next.pinned)
    && (existing.sensitivity ?? 'normal') === (next.sensitivity ?? 'normal')
    && (existing.status ?? 'active') === 'active';
}

/**
 * Decide a commit against the existing row (or null).
 * Returns { action: 'create'|'update'|'noop'|'conflict', reason? }.
 */
export function decideMemoryCommit(existing, next, hashes) {
  if (!existing) return { action: 'create' };
  if (next.idempotencyKey && existing.idempotency_key === next.idempotencyKey) {
    return memoryFieldsEqual(existing, next)
      ? { action: 'noop', reason: 'idempotent_replay' }
      : { action: 'conflict', reason: 'idempotency_key_reused' };
  }
  if (memoryFieldsEqual(existing, next)) return { action: 'noop', reason: 'unchanged' };
  if (existing.content_hash === hashes.contentHash
      && Number(existing.importance ?? 5) === Number(next.importance ?? 5)
      && (Number(existing.is_pinned) === 1) === Boolean(next.pinned)) {
    return { action: 'noop', reason: 'unchanged' };
  }
  return { action: 'update' };
}

export function sensitivityDowngrade(existing, next) {
  const rank = value => MEMORY_SENSITIVITIES.indexOf(value ?? 'normal');
  return rank(next.sensitivity) < rank(existing?.sensitivity);
}


/* ------------------------------------------------------------------ */
/* Projection targets: pluggable lanes, one default                    */
/* ------------------------------------------------------------------ */

export const MEMORY_PROJECTION_TARGETS = Object.freeze({
  node_api_pgvector: { kind: 'vector', description: 'Node API / Supabase pgvector lane' },
  cloudflare_vectorize: { kind: 'vector', description: 'Cloudflare Vectorize lane' },
  none: { kind: 'none', description: 'No projection; D1 record only' },
});
// Cloudflare-native by default: Vectorize lane in the same account,
// no external integration. node_api_pgvector stays registered for
// installs that explicitly choose it; it is never the default.
export const DEFAULT_MEMORY_PROJECTION_TARGET = 'cloudflare_vectorize';

export function resolveMemoryProjectionTarget(requested, { canonical = true } = {}) {
  const target = Object.hasOwn(MEMORY_PROJECTION_TARGETS, requested)
    ? requested
    : DEFAULT_MEMORY_PROJECTION_TARGET;
  // The legacy outbox CHECK only permits node_api_pgvector.
  return !canonical && target === 'cloudflare_vectorize' ? 'node_api_pgvector' : target;
}

/* ------------------------------------------------------------------ */
/* Canonical schema (migration 1477 creates exactly this)              */
/* ------------------------------------------------------------------ */

export const MEMORY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agentsam_memory_records (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  memory_type TEXT NOT NULL
    CHECK (memory_type IN ('fact','preference','decision','policy','state','procedure')),
  title TEXT,
  content TEXT NOT NULL,
  summary TEXT,
  importance INTEGER NOT NULL DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','archived','deleted')),
  is_pinned INTEGER NOT NULL DEFAULT 0,
  sensitivity TEXT NOT NULL DEFAULT 'normal'
    CHECK (sensitivity IN ('normal','internal','confidential','secret')),
  content_hash TEXT NOT NULL,
  semantic_hash TEXT NOT NULL,
  hash_version INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  source TEXT,
  source_ref TEXT,
  supersedes_id TEXT,
  expires_at INTEGER,
  repository_id TEXT,
  project_id TEXT,
  idempotency_key TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id, memory_key)
);
CREATE INDEX IF NOT EXISTS idx_agentsam_memory_records_account
  ON agentsam_memory_records(account_id, status, is_pinned DESC, importance DESC, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_memory_records_idempotency
  ON agentsam_memory_records(account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
CREATE TABLE IF NOT EXISTS agentsam_memory_projections (
  id TEXT PRIMARY KEY NOT NULL,
  memory_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  semantic_hash TEXT NOT NULL,
  hash_version INTEGER NOT NULL,
  operation TEXT NOT NULL DEFAULT 'upsert'
    CHECK (operation IN ('upsert','deactivate','delete')),
  projection_target TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  locked_at INTEGER,
  claim_token TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(memory_id, revision, operation, projection_target)
);
CREATE INDEX IF NOT EXISTS idx_agentsam_memory_projections_pending
  ON agentsam_memory_projections(status, projection_target, next_attempt_at)
  WHERE status IN ('pending','failed','processing');
`;
