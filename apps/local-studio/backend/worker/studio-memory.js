/**
 * Studio memory endpoint — one consumer of the SDK-canonical memory
 * commit core (src/memory/commit.js). Validation, hash specification,
 * and commit decisions live there and are shared with the CLI and any
 * package consumer; this module is only the HTTP + D1 adapter.
 *
 * Schema: canonical agentsam_memory_records / agentsam_memory_projections
 * when installed (migration 1477), otherwise the legacy
 * agentsam_memory / agentsam_memory_outbox pair, probed per request so
 * code and migration can land in either order. Account-owned throughout:
 * account_id is the authenticated account, resolved by the host; callers
 * never supply a tenant. Projection target is pluggable via
 * AGENTSAM_MEMORY_PROJECTION_TARGET (core registry; default
 * cloudflare_vectorize — see studio-memory-retrieval.js).
 *
 * Sensitivity: confidential and secret rows are never rendered or edited
 * by this surface — excluded from the list, reported only as a count,
 * write attempts read as not-found. The panel cannot create
 * confidential/secret records or downgrade sensitivity.
 */
import {
  PANEL_SENSITIVITIES,
  WITHHELD_SENSITIVITIES,
  decideMemoryCommit,
  hashMemoryRecord,
  resolveMemoryProjectionTarget,
  sensitivityDowngrade,
  validateMemoryInput,
} from '../../../../src/memory/commit.js';
import { handleMemoryDoctor, handleMemorySearch } from './studio-memory-retrieval.js';
import { ensureLegacyMemoryBackfill } from './studio-memory-backfill.js';

const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:.-]{2,119}$/;
const LIST_LIMIT = 200;
const REQUIRED = ['id', 'account_id', 'memory_key', 'memory_type', 'content', 'updated_at'];
const CANONICAL_REQUIRED = [
  ...REQUIRED, 'content_hash', 'semantic_hash', 'hash_version',
  'revision', 'sensitivity', 'status',
];
const OPTIONAL = [
  'title', 'summary', 'importance', 'tags', 'status', 'is_pinned',
  'revision', 'sensitivity', 'source', 'created_at', 'expires_at',
];
const WRITE_COLUMNS = [
  'repository_id', 'project_id', 'title', 'summary', 'importance', 'tags',
  'status', 'is_pinned', 'content_hash', 'semantic_hash', 'sensitivity',
  'source', 'source_client', 'source_ref', 'supersedes_id', 'expires_at',
  'scope_type', 'scope_id', 'idempotency_key', 'metadata_json', 'hash_version',
  'created_at', 'revision',
];
const OUTBOX_REQUIRED = [
  'id', 'memory_id', 'account_id', 'revision', 'content_hash', 'semantic_hash',
];
const CANONICAL_OUTBOX_REQUIRED = [
  ...OUTBOX_REQUIRED, 'operation', 'projection_target', 'payload_json',
  'status', 'attempts', 'next_attempt_at', 'locked_at', 'claim_token',
  'last_error', 'created_at', 'updated_at',
];

async function tableColumns(env, table) {
  if (!env?.DB?.prepare) return null;
  try {
    const info = await env.DB.prepare(`PRAGMA table_info('${table}')`).all();
    const rows = info.results || [];
    if (!rows.length) return null;
    return new Map(rows.map(row => [row.name, row]));
  } catch {
    return null;
  }
}

async function memorySchema(env) {
  const canonical = await tableColumns(env, 'agentsam_memory_records');
  if (canonical && CANONICAL_REQUIRED.every(name => canonical.has(name))) {
    return {
      columns: canonical,
      recordsTable: 'agentsam_memory_records',
      outbox: await tableColumns(env, 'agentsam_memory_projections'),
      projectionsTable: 'agentsam_memory_projections',
      canonical: true,
    };
  }
  const legacy = await tableColumns(env, 'agentsam_memory');
  if (!legacy || !REQUIRED.every(name => legacy.has(name))) return null;
  return {
    columns: legacy,
    recordsTable: 'agentsam_memory',
    outbox: await tableColumns(env, 'agentsam_memory_outbox'),
    projectionsTable: 'agentsam_memory_outbox',
    canonical: false,
  };
}

/* ------------------------------------------------------------------ */
/* Display                                                             */
/* ------------------------------------------------------------------ */

function display(row) {
  const epoch = value => {
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  };
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags || '[]');
    if (Array.isArray(parsed)) tags = parsed.filter(tag => typeof tag === 'string').slice(0, 12);
  } catch { /* Stored tags that are not JSON read as none, not as an error. */ }
  return {
    id: row.id,
    key: row.memory_key,
    type: row.memory_type,
    title: row.title || null,
    summary: row.summary || null,
    content: row.content,
    importance: Number.isFinite(Number(row.importance)) ? Number(row.importance) : null,
    pinned: Number(row.is_pinned) === 1,
    tags,
    sensitivity: row.sensitivity || 'normal',
    revision: Number(row.revision) || 1,
    source: row.source || null,
    createdAt: epoch(row.created_at),
    updatedAt: epoch(row.updated_at),
  };
}

/* ------------------------------------------------------------------ */
/* Handler                                                             */
/* ------------------------------------------------------------------ */

function outboxStatement(env, schema, { memoryId, accountId, revision, hashes, operation, record, repositoryId }) {
  if (schema.projectionTarget === 'none') return null;
  if (!schema.outbox || !OUTBOX_REQUIRED.every(name => schema.outbox.has(name))) return null;
  const values = {
    id: `memout_${crypto.randomUUID().replace(/-/g, '')}`,
    memory_id: memoryId,
    account_id: accountId,
    revision,
    content_hash: hashes.contentHash,
    semantic_hash: hashes.semanticHash,
    operation,
    projection_target: schema.projectionTarget,
    payload_json: JSON.stringify({
      memory_id: memoryId,
      account_id: accountId,
      memory_key: record.key,
      memory_type: record.type,
      title: record.title,
      content: record.content,
      summary: record.summary,
      tags: record.tags,
      sensitivity: record.sensitivity,
      revision,
      content_hash: hashes.contentHash,
      semantic_hash: hashes.semanticHash,
      hash_version: hashes.hashVersion,
      operation,
    }),
    hash_version: hashes.hashVersion,
    status: 'pending',
    attempts: 0,
  };
  if (schema.outbox.has('repository_id')) values.repository_id = repositoryId;
  const names = Object.keys(values).filter(name => schema.outbox.has(name));
  return env.DB.prepare(
    `INSERT INTO ${schema.projectionsTable} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`,
  ).bind(...names.map(name => values[name]));
}

async function runBatch(env, statements) {
  const present = statements.filter(Boolean);
  if (typeof env.DB.batch === 'function' && present.length > 1) {
    await env.DB.batch(present);
  } else {
    for (const statement of present) await statement.run();
  }
}

function storedHashVersion(row) {
  if (row?.hash_version !== undefined && row?.hash_version !== null
      && Number.isFinite(Number(row.hash_version))) return Number(row.hash_version);
  try {
    const metadata = JSON.parse(row?.metadata_json || '{}');
    if (metadata?.hash_version !== undefined && metadata?.hash_version !== null
        && Number.isFinite(Number(metadata.hash_version))) return Number(metadata.hash_version);
  } catch { /* A pre-version row remains explicitly unknown. */ }
  return null;
}

function metadataWithHashVersion(existingMetadata, hashVersion) {
  let metadata = {};
  try {
    const parsed = JSON.parse(existingMetadata || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed;
  } catch { /* Unparseable stored metadata is replaced, not propagated. */ }
  return JSON.stringify({ ...metadata, hash_version: hashVersion });
}

export async function handleStudioMemory(request, env, accountId) {
  if (!accountId) return reply({ ok: false, error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const suffix = url.pathname.slice('/api/settings/memory'.length);
  if (request.method === 'GET' && suffix === '/search') {
    return handleMemorySearch(request, env, accountId);
  }
  if (request.method === 'GET' && suffix === '/doctor') {
    return handleMemoryDoctor(request, env, accountId);
  }
  const match = /^\/([^/]+)(\/archive)?$/.exec(suffix);
  if (suffix && (!match || !ID_PATTERN.test(decodeURIComponent(match[1])))) {
    return reply({ ok: false, error: 'memory_path_invalid' }, 404);
  }
  const id = match ? decodeURIComponent(match[1]) : null;
  const archiving = Boolean(match?.[2]);

  const schema = await memorySchema(env);
  let migration = { status: 'not_needed', copied: 0, remaining: 0 };
  if (schema) {
    schema.projectionTarget = resolveMemoryProjectionTarget(
      env.AGENTSAM_MEMORY_PROJECTION_TARGET,
      { canonical: schema.canonical },
    );
    const requiredOutbox = schema.canonical ? CANONICAL_OUTBOX_REQUIRED : OUTBOX_REQUIRED;
    schema.outboxReady = schema.projectionTarget === 'none'
      || Boolean(schema.outbox && requiredOutbox.every(name => schema.outbox.has(name)));
    schema.writable = schema.outboxReady;
    if (schema.canonical) {
      migration = await ensureLegacyMemoryBackfill(env, accountId, schema);
      if (migration.status === 'pending' || migration.status === 'unavailable') {
        return reply({ ok: false, error: 'memory_backfill_incomplete', migration }, 503);
      }
    }
  }
  if (request.method === 'GET' && !id) {
    if (!schema) return reply({ ok: true, memories: [], withheldCount: 0, available: false, writable: false });
    const { columns } = schema;
    const selected = [...REQUIRED, ...OPTIONAL.filter(name => columns.has(name))];
    const where = ['account_id = ?'];
    const binds = [accountId];
    if (columns.has('status')) where.push("status = 'active'");
    if (columns.has('expires_at')) where.push('(expires_at IS NULL OR expires_at > unixepoch())');
    const sensitivityFilter = columns.has('sensitivity')
      ? ` AND sensitivity NOT IN (${WITHHELD_SENSITIVITIES.map(() => '?').join(',')})`
      : '';
    const order = [
      columns.has('is_pinned') ? 'is_pinned DESC' : null,
      columns.has('importance') ? 'importance DESC' : null,
      'updated_at DESC',
    ].filter(Boolean).join(', ');
    const list = await env.DB.prepare(
      `SELECT ${selected.join(',')} FROM ${schema.recordsTable} WHERE ${where.join(' AND ')}${sensitivityFilter}
       ORDER BY ${order} LIMIT ${LIST_LIMIT}`,
    ).bind(...binds, ...(columns.has('sensitivity') ? WITHHELD_SENSITIVITIES : [])).all();
    let withheldCount = 0;
    if (columns.has('sensitivity')) {
      const withheld = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${schema.recordsTable} WHERE ${where.join(' AND ')}
         AND sensitivity IN (${WITHHELD_SENSITIVITIES.map(() => '?').join(',')})`,
      ).bind(...binds, ...WITHHELD_SENSITIVITIES).first();
      withheldCount = Number(withheld?.n) || 0;
    }
    return reply({
      ok: true,
      available: true,
      writable: schema.writable,
      memories: (list.results || []).map(display),
      withheldCount,
      migration,
    });
  }

  if (!['POST', 'PUT'].includes(request.method)
      || (request.method === 'POST' && id && !archiving)
      || (request.method === 'PUT' && (!id || archiving))) {
    return reply({ ok: false, error: 'method_not_allowed' }, 405);
  }
  if (request.headers.get('origin') && request.headers.get('origin') !== url.origin) {
    return reply({ ok: false, error: 'origin_not_allowed' }, 403);
  }
  if (!schema || !schema.writable) {
    return reply({ ok: false, error: 'memory_unavailable' }, 503);
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return reply({ ok: false, error: 'json_content_type_required' }, 415);
  }
  const data = await request.json().catch(() => null);
  const { columns } = schema;
  const has = name => columns.has(name);
  const selectAll = `SELECT * FROM ${schema.recordsTable} WHERE account_id = ?`;

  /* Archive: status transition + deactivate outbox row, revision bump. */
  if (archiving) {
    const existing = await env.DB.prepare(`${selectAll} AND id = ?`).bind(accountId, id).first();
    if (!existing || WITHHELD_SENSITIVITIES.includes(existing.sensitivity)) {
      return reply({ ok: false, error: 'memory_not_found' }, 404);
    }
    if ((existing.status ?? 'active') !== 'active') {
      return reply({ ok: true, archived: true, revision: Number(existing.revision) || 1, noop: true });
    }
    const revision = (Number(existing.revision) || 1) + 1;
    const record = {
      key: existing.memory_key, type: existing.memory_type, title: existing.title ?? null,
      content: existing.content, summary: existing.summary ?? null,
      tags: display(existing).tags, sensitivity: existing.sensitivity ?? 'normal',
    };
    const hashes = await hashMemoryRecord(record);
    const sets = ['updated_at = unixepoch()'];
    const binds = [];
    if (has('status')) sets.push("status = 'archived'");
    if (has('revision')) { sets.push('revision = ?'); binds.push(revision); }
    if (has('content_hash')) { sets.push('content_hash = ?'); binds.push(hashes.contentHash); }
    if (has('semantic_hash')) { sets.push('semantic_hash = ?'); binds.push(hashes.semanticHash); }
    if (has('hash_version')) { sets.push('hash_version = ?'); binds.push(hashes.hashVersion); }
    if (has('metadata_json')) {
      sets.push('metadata_json = ?');
      binds.push(metadataWithHashVersion(existing.metadata_json, hashes.hashVersion));
    }
    await runBatch(env, [
      env.DB.prepare(`UPDATE ${schema.recordsTable} SET ${sets.join(', ')} WHERE id = ? AND account_id = ?`)
        .bind(...binds, id, accountId),
      outboxStatement(env, schema, {
        memoryId: id, accountId, revision, hashes, operation: 'deactivate', record,
        repositoryId: existing.repository_id ?? (schema.canonical ? null : 'account-owned'),
      }),
    ]);
    return reply({ ok: true, archived: true, revision });
  }

  /* Commit: POST creates/upserts by memory_key; PUT edits by id. */
  const input = validateMemoryInput(data, { partial: request.method === 'PUT' });
  if (!input) return reply({ ok: false, error: 'memory_validation_failed' }, 400);
  if (input.sensitivity && !PANEL_SENSITIVITIES.includes(input.sensitivity)) {
    return reply({ ok: false, error: 'memory_sensitivity_not_editable_here' }, 400);
  }

  let existing = null;
  if (id) {
    existing = await env.DB.prepare(`${selectAll} AND id = ?`).bind(accountId, id).first();
  } else if (input.idempotencyKey && has('idempotency_key')) {
    existing = await env.DB.prepare(`${selectAll} AND idempotency_key = ?`)
      .bind(accountId, input.idempotencyKey).first();
    if (!existing) {
      existing = await env.DB.prepare(`${selectAll} AND memory_key = ?`)
        .bind(accountId, input.key).first();
    }
  } else {
    existing = await env.DB.prepare(`${selectAll} AND memory_key = ?`)
      .bind(accountId, input.key).first();
  }
  if (id && (!existing || WITHHELD_SENSITIVITIES.includes(existing.sensitivity))) {
    return reply({ ok: false, error: 'memory_not_found' }, 404);
  }
  if (existing && WITHHELD_SENSITIVITIES.includes(existing.sensitivity)) {
    // A panel commit must never overwrite or expose a withheld record,
    // including by reusing its memory_key.
    return reply({ ok: false, error: 'memory_key_withheld' }, 409);
  }

  const record = existing && request.method === 'PUT'
    ? {
        key: input.key ?? existing.memory_key,
        type: input.type ?? existing.memory_type,
        title: input.title !== undefined ? input.title : (existing.title ?? null),
        content: input.content ?? existing.content,
        summary: input.summary !== undefined ? input.summary : (existing.summary ?? null),
        importance: input.importance ?? Number(existing.importance ?? 5),
        tags: input.tags ?? display(existing).tags,
        pinned: input.pinned ?? Number(existing.is_pinned) === 1,
        sensitivity: input.sensitivity ?? existing.sensitivity ?? 'normal',
        idempotencyKey: input.idempotencyKey,
        sourceRef: input.sourceRef,
      }
    : { ...input, summary: input.summary ?? null, importance: input.importance ?? 5,
        tags: input.tags ?? [], pinned: input.pinned ?? false, sensitivity: input.sensitivity ?? 'normal' };

  if (existing && sensitivityDowngrade(existing, record)) {
    return reply({ ok: false, error: 'memory_sensitivity_downgrade_refused' }, 400);
  }

  const hashes = await hashMemoryRecord(record);
  const decision = decideMemoryCommit(existing, record, hashes);
  if (decision.action === 'conflict') {
    return reply({ ok: false, error: 'memory_idempotency_conflict' }, 409);
  }
  if (decision.action === 'noop') {
    return reply({
      ok: true, noop: true, reason: decision.reason,
      memory: display(existing), revision: Number(existing.revision) || 1,
      contentHash: existing.content_hash ?? hashes.contentHash,
      hashVersion: storedHashVersion(existing),
    });
  }

  if (input.idempotencyKey && has('idempotency_key')
      && existing.idempotency_key !== input.idempotencyKey) {
    // Record a new replay key without bumping revision or projecting unchanged content.
    await env.DB.prepare(
      `UPDATE ${schema.recordsTable} SET idempotency_key = ?, updated_at = unixepoch()
       WHERE id = ? AND account_id = ?`,
    ).bind(input.idempotencyKey, existing.id, accountId).run();
  }

  const revision = decision.action === 'create' ? 1 : (Number(existing.revision) || 1) + 1;
  const memoryId = existing?.id ?? `mem_${crypto.randomUUID().replace(/-/g, '')}`;
  const repositoryId = existing?.repository_id
    ?? (typeof data.repositoryId === 'string' && data.repositoryId.trim()
      ? data.repositoryId.trim().slice(0, 160)
      : (schema.canonical ? null : 'account-owned'));

  const values = {
    id: memoryId,
    account_id: accountId,
    repository_id: repositoryId,
    project_id: typeof data.projectId === 'string' ? data.projectId.slice(0, 160) : (existing?.project_id ?? null),
    memory_key: record.key,
    memory_type: record.type,
    title: record.title,
    content: record.content,
    summary: record.summary,
    importance: record.importance,
    tags: JSON.stringify(record.tags),
    status: 'active',
    is_pinned: record.pinned ? 1 : 0,
    content_hash: hashes.contentHash,
    semantic_hash: hashes.semanticHash,
    hash_version: hashes.hashVersion,
    sensitivity: record.sensitivity,
    source: existing?.source ?? 'companion-panel',
    source_client: 'local-studio',
    source_ref: record.sourceRef ?? existing?.source_ref ?? null,
    supersedes_id: existing?.supersedes_id ?? null,
    expires_at: existing?.expires_at ?? null,
    scope_type: existing?.scope_type ?? null,
    scope_id: existing?.scope_id ?? null,
    idempotency_key: record.idempotencyKey ?? existing?.idempotency_key ?? null,
    metadata_json: metadataWithHashVersion(existing?.metadata_json, hashes.hashVersion),
    revision,
  };
  const writeNames = Object.keys(values).filter(name => has(name));

  let write;
  if (decision.action === 'create') {
    write = env.DB.prepare(
      `INSERT INTO ${schema.recordsTable} (${writeNames.join(',')}) VALUES (${writeNames.map(() => '?').join(',')})`,
    ).bind(...writeNames.map(name => values[name]));
  } else {
    const updateNames = writeNames.filter(name => !['id', 'account_id'].includes(name));
    write = env.DB.prepare(
      `UPDATE ${schema.recordsTable} SET ${updateNames.map(name => `${name} = ?`).join(', ')},
       updated_at = unixepoch() WHERE id = ? AND account_id = ?`,
    ).bind(...updateNames.map(name => values[name]), memoryId, accountId);
  }
  await runBatch(env, [
    write,
    outboxStatement(env, schema, {
      memoryId, accountId, revision, hashes, operation: 'upsert', record, repositoryId,
    }),
  ]);

  const saved = await env.DB.prepare(`${selectAll} AND id = ?`).bind(accountId, memoryId).first();
  return reply({
    ok: true,
    created: decision.action === 'create',
    memory: saved ? display(saved) : null,
    revision,
    contentHash: hashes.contentHash,
    semanticHash: hashes.semanticHash,
    hashVersion: hashes.hashVersion,
    projection: schema.projectionTarget === 'none' ? 'disabled' : 'queued',
  }, decision.action === 'create' ? 201 : 200);
}
