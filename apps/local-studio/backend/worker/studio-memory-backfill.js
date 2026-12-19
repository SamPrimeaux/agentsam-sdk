/**
 * Idempotent, account-scoped bridge from the pre-canonical memory table.
 * D1 remains the source of truth. Legacy rows are never modified or dropped.
 */
import {
  hashMemoryRecord,
  PANEL_SENSITIVITIES,
} from '@inneranimalmedia/agentsam-sdk/memory/commit';
import { studioMemoryProjectionTarget } from './studio-memory-cloudflare.js';

const BATCH_SIZE = 50;
const MAX_BATCHES = 20;
const RECORD_REQUIRED = [
  'id', 'account_id', 'memory_key', 'memory_type', 'content',
  'content_hash', 'semantic_hash', 'hash_version', 'revision',
  'sensitivity', 'status', 'updated_at',
];
const PROJECTION_REQUIRED = [
  'id', 'memory_id', 'account_id', 'revision', 'content_hash',
  'semantic_hash', 'hash_version', 'operation', 'projection_target',
  'payload_json', 'status', 'attempts', 'next_attempt_at',
  'locked_at', 'claim_token', 'last_error', 'created_at', 'updated_at',
];

async function tableColumns(db, table) {
  try {
    const result = await db.prepare(`PRAGMA table_info('${table}')`).all();
    const rows = result.results || [];
    return rows.length ? new Map(rows.map(row => [row.name, row])) : null;
  } catch { return null; }
}
function parseTags(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter(tag => typeof tag === 'string') : [];
  } catch { return []; }
}
function parseMetadata(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
function epoch(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Pure mapping used by the backfill and unit tests. */
export function buildLegacyMemoryRecord(row, hashes, {
  idempotencyKey = row?.idempotency_key ?? null,
  idempotencyConflict = false,
} = {}) {
  const metadata = {
    ...parseMetadata(row?.metadata_json),
    hash_version: hashes.hashVersion,
    migrated_from: 'agentsam_memory',
  };
  if (row?.source_client != null) metadata.legacy_source_client = row.source_client;
  if (row?.scope_type != null) metadata.legacy_scope_type = row.scope_type;
  if (row?.scope_id != null) metadata.legacy_scope_id = row.scope_id;
  if (idempotencyConflict && row?.idempotency_key) metadata.legacy_idempotency_key = row.idempotency_key;
  const now = Math.floor(Date.now() / 1000);
  const importance = Number(row.importance);
  return {
    id: row.id,
    account_id: row.account_id,
    memory_key: row.memory_key,
    memory_type: row.memory_type,
    title: row.title ?? null,
    content: String(row.content ?? ''),
    summary: row.summary ?? null,
    importance: Number.isFinite(importance) && importance >= 1 && importance <= 10 ? importance : 5,
    tags: JSON.stringify(parseTags(row.tags)),
    status: row.status || 'active',
    is_pinned: Number(row.is_pinned) === 1 ? 1 : 0,
    sensitivity: row.sensitivity || 'normal',
    content_hash: hashes.contentHash,
    semantic_hash: hashes.semanticHash,
    hash_version: hashes.hashVersion,
    revision: Math.max(1, Number(row.revision) || 1),
    source: row.source ?? null,
    source_ref: row.source_ref ?? null,
    supersedes_id: row.supersedes_id ?? null,
    expires_at: row.expires_at ?? null,
    repository_id: row.repository_id && row.repository_id !== 'account-owned'
      ? row.repository_id : null,
    project_id: row.project_id ?? null,
    idempotency_key: idempotencyKey || null,
    metadata_json: JSON.stringify(metadata),
    created_at: epoch(row.created_at, now),
    updated_at: epoch(row.updated_at, now),
  };
}

/** Confidential/secret and inactive records are never projected. */
export function shouldProjectLegacyMemoryRecord(record, projectionTarget) {
  return projectionTarget !== 'none'
    && record?.status === 'active'
    && PANEL_SENSITIVITIES.includes(record?.sensitivity ?? 'normal');
}
function projectionId() {
  return `memout_${crypto.randomUUID().replace(/-/g, '')}`;
}
function insertStatement(db, table, columns, values) {
  const names = Object.keys(values).filter(name => columns.has(name));
  return db.prepare(
    `INSERT OR IGNORE INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`,
  ).bind(...names.map(name => values[name]));
}

/** Copy one authenticated account at a time; repeat calls are safe. */
export async function ensureLegacyMemoryBackfill(env, accountId, schema) {
  const db = env?.DB;
  if (!accountId || !db?.prepare || !schema?.canonical) {
    return { status: 'not_needed', copied: 0, remaining: 0 };
  }
  const legacy = await tableColumns(db, 'agentsam_memory');
  if (!legacy?.has('account_id') || !legacy.has('memory_key') || !legacy.has('id')) {
    return { status: 'not_needed', copied: 0, remaining: 0 };
  }
  const canonical = schema.columns;
  if (!canonical || !RECORD_REQUIRED.every(name => canonical.has(name))) {
    return { status: 'unavailable', reason: 'canonical_schema_incomplete', copied: 0, remaining: null };
  }
  const projections = schema.projections || schema.outbox || null;
  const projectionsTable = schema.projectionsTable || 'agentsam_memory_projections';
  const projectionTarget = schema.projectionTarget
    || studioMemoryProjectionTarget(true);
  if (projectionTarget !== 'none'
      && (!projections || !PROJECTION_REQUIRED.every(name => projections.has(name)))) {
    return { status: 'unavailable', reason: 'projection_schema_incomplete', copied: 0, remaining: null };
  }

  let copied = 0;
  let batches = 0;
  while (batches < MAX_BATCHES) {
    const selected = await db.prepare(
      `SELECT legacy.* FROM agentsam_memory legacy
       WHERE legacy.account_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM agentsam_memory_records canonical
           WHERE canonical.account_id = legacy.account_id
             AND (canonical.memory_key = legacy.memory_key OR canonical.id = legacy.id)
         )
       ORDER BY COALESCE(legacy.created_at, 0), legacy.id
       LIMIT ?`,
    ).bind(accountId, BATCH_SIZE).all();
    const rows = selected.results || [];
    if (!rows.length) break;

    const statements = [];
    for (const row of rows) {
      const hashes = await hashMemoryRecord({
        key: row.memory_key,
        type: row.memory_type,
        title: row.title ?? null,
        content: String(row.content ?? ''),
        summary: row.summary ?? null,
        tags: parseTags(row.tags),
        sensitivity: row.sensitivity || 'normal',
      });
      let idempotencyKey = legacy.has('idempotency_key') ? (row.idempotency_key || null) : null;
      let idempotencyConflict = false;
      if (idempotencyKey && canonical.has('idempotency_key')) {
        const collision = await db.prepare(
          `SELECT memory_key FROM agentsam_memory_records
           WHERE account_id = ? AND idempotency_key = ? LIMIT 1`,
        ).bind(accountId, idempotencyKey).first();
        if (collision && collision.memory_key !== row.memory_key) {
          idempotencyConflict = true;
          idempotencyKey = null;
        }
      }
      const record = buildLegacyMemoryRecord(row, hashes, { idempotencyKey, idempotencyConflict });
      statements.push(insertStatement(db, 'agentsam_memory_records', canonical, record));

      if (shouldProjectLegacyMemoryRecord(record, projectionTarget)) {
        const now = Math.floor(Date.now() / 1000);
        const payload = {
          memory_id: record.id,
          account_id: record.account_id,
          memory_key: record.memory_key,
          memory_type: record.memory_type,
          title: record.title,
          content: record.content,
          summary: record.summary,
          tags: parseTags(record.tags),
          sensitivity: record.sensitivity,
          revision: record.revision,
          content_hash: record.content_hash,
          semantic_hash: record.semantic_hash,
          hash_version: record.hash_version,
          operation: 'upsert',
        };
        const projection = {
          id: projectionId(),
          memory_id: record.id,
          account_id: record.account_id,
          revision: record.revision,
          content_hash: record.content_hash,
          semantic_hash: record.semantic_hash,
          hash_version: record.hash_version,
          operation: 'upsert',
          projection_target: projectionTarget,
          payload_json: JSON.stringify(payload),
          status: 'pending',
          attempts: 0,
          next_attempt_at: null,
          locked_at: null,
          claim_token: null,
          last_error: null,
          created_at: now,
          updated_at: now,
        };
        statements.push(insertStatement(db, projectionsTable, projections, projection));
      }
    }
    if (typeof db.batch === 'function' && statements.length > 1) await db.batch(statements);
    else for (const statement of statements) await statement.run();
    copied += rows.length;
    batches += 1;
    if (rows.length < BATCH_SIZE) break;
  }

  const pending = await db.prepare(
    `SELECT COUNT(*) AS n FROM agentsam_memory legacy
     WHERE legacy.account_id = ?
       AND NOT EXISTS (
         SELECT 1 FROM agentsam_memory_records canonical
         WHERE canonical.account_id = legacy.account_id
           AND (canonical.memory_key = legacy.memory_key OR canonical.id = legacy.id)
       )`,
  ).bind(accountId).first();
  const remaining = Number(pending?.n) || 0;
  return { status: remaining === 0 ? 'complete' : 'pending', copied, remaining };
}
