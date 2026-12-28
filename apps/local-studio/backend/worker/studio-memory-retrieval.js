/**
 * Memory projection consumer + relevance-gated retrieval + doctor.
 *
 * Cloudflare-native lane: D1 is the source of truth, FTS5 lexical works
 * with zero configuration, and semantic projection goes to our own
 * Vectorize index (agentsam-memory-bge-m3-1024 — never a customer lane,
 * never a legacy 1536 index) with BGE-M3 embeddings through the
 * AGENTSAM_WAI binding directly.
 *
 * Truthfulness rules:
 * - Confidential/secret records are never projected and never returned.
 * - If the Vectorize binding or index is absent, lexical retrieval still
 *   works, projection rows stay queued, and the doctor reports semantic
 *   as unavailable with the backlog — never a decorative healthy.
 * - Retrieval is relevance-gated with transparent per-source scores.
 *   This module does not inject anything into chat; consumers decide.
 */
import {
  PROJECTION_RETRY,
  decideProjection,
  embeddingTextForRecord,
  ftsMatchExpression,
  mergeRetrievalCandidates,
  projectionRetryDelaySeconds,
  resolveRetrievalOptions,
  vectorMetadataForRecord,
} from '@inneranimalmedia/agentsam-sdk/memory/retrieval';
import {
  PANEL_SENSITIVITIES,
  WITHHELD_SENSITIVITIES,
} from '@inneranimalmedia/agentsam-sdk/memory/commit';
import { canReuseProjection } from '@inneranimalmedia/agentsam-sdk/memory/retrieval';
import { ensureLegacyMemoryBackfill } from './studio-memory-backfill.js';
import { resolveCloudflareMemoryProfile, embedCloudflareMemoryText, studioMemoryProjectionTarget } from './studio-memory-cloudflare.js';

const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/* ------------------------------------------------------------------ */
/* Schema probing (canonical preferred, legacy tolerated)              */
/* ------------------------------------------------------------------ */

async function tableColumns(env, table) {
  if (!env?.DB?.prepare) return null;
  try {
    const info = await env.DB.prepare(`PRAGMA table_info('${table}')`).all();
    const rows = info.results || [];
    return rows.length ? new Map(rows.map(row => [row.name, row])) : null;
  } catch {
    return null;
  }
}

const CANONICAL_REQUIRED = [
  'id', 'account_id', 'memory_key', 'memory_type', 'content',
  'content_hash', 'semantic_hash', 'hash_version', 'revision',
  'sensitivity', 'status', 'updated_at',
];

async function memorySchema(env) {
  const canonical = await tableColumns(env, 'agentsam_memory_records');
  if (canonical && CANONICAL_REQUIRED.every(name => canonical.has(name))) {
    return {
      columns: canonical,
      recordsTable: 'agentsam_memory_records',
      projectionsTable: 'agentsam_memory_projections',
      projections: await tableColumns(env, 'agentsam_memory_projections'),
      canonical: true,
    };
  }
  const legacy = await tableColumns(env, 'agentsam_memory');
  if (!legacy?.has('account_id')) return null;
  return {
    columns: legacy,
    recordsTable: 'agentsam_memory',
    projectionsTable: 'agentsam_memory_outbox',
    projections: await tableColumns(env, 'agentsam_memory_outbox'),
    canonical: false,
  };
}

async function ftsAvailable(env) {
  // FTS5 virtual tables report columns via PRAGMA like regular tables.
  const columns = await tableColumns(env, 'agentsam_memory_records_fts');
  return Boolean(columns?.has('memory_id'));
}

function vectorizeBinding(env) {
  const binding = env?.AGENTSAM_MEMORY_VECTORIZE;
  // Require delete support so archive/withhold cannot leave vectors behind.
  return binding?.query && binding?.upsert && binding?.deleteByIds ? binding : null;
}

async function validateVectorizeProfile(binding, profile) {
  if (typeof binding?.describe !== 'function') throw new Error('memory_vectorize_describe_unavailable');
  const described = await binding.describe();
  const dimensions = Number(described?.dimensions ?? described?.config?.dimensions);
  const name = described?.name ?? described?.config?.name;
  if (dimensions !== profile.dimensions) throw new Error('memory_vectorize_dimensions_mismatch');
  if (name && name !== profile.index) throw new Error('memory_vectorize_index_mismatch');
  const metric = described?.metric ?? described?.config?.metric;
  if (metric && metric !== 'cosine') throw new Error('memory_vectorize_metric_mismatch');
}

async function embedText(env, text, profile) {
  return embedCloudflareMemoryText(env?.AGENTSAM_WAI || env?.AI, text, profile);
}

/* ------------------------------------------------------------------ */
/* Projection consumer (minute cron)                                   */
/* ------------------------------------------------------------------ */

async function markProjection(env, schema, id, claimToken, sets, binds) {
  await env.DB.prepare(
    `UPDATE ${schema.projectionsTable}
     SET ${sets.join(', ')}, updated_at = unixepoch()
     WHERE id = ? AND claim_token = ?`,
  ).bind(...binds, id, claimToken).run();
}

/** D1 lease claims prevent overlapping cron invocations from duplicating work. */
export async function drainMemoryProjections(env) {
  const summary = {
    ok: true, claimed: 0, upserted: 0, reused: 0, deleted: 0,
    skipped: 0, failed: 0, unavailable: null,
  };
  const schema = await memorySchema(env);
  if (!schema?.canonical || !schema?.projections) {
    summary.unavailable = 'canonical_projection_contract_missing';
    return summary;
  }
  const requiredProjectionColumns = [
    'claim_token', 'locked_at', 'next_attempt_at', 'last_error',
    'attempts', 'created_at', 'updated_at', 'projection_target',
    'status', 'operation', 'payload_json',
  ];
  if (!requiredProjectionColumns.every(name => schema.projections.has(name))) {
    summary.unavailable = 'projection_claim_contract_missing';
    return summary;
  }
  const target = studioMemoryProjectionTarget(true);
  if (target !== 'cloudflare_vectorize') {
    summary.unavailable = 'vectorize_projection_not_configured';
    return summary;
  }
  const binding = vectorizeBinding(env);
  if (!binding) {
    summary.unavailable = 'vectorize_full_lifecycle_binding_missing';
    return summary;
  }

  let profile;
  try {
    profile = resolveCloudflareMemoryProfile();
    await validateVectorizeProfile(binding, profile);
  } catch (error) {
    summary.unavailable = String(error?.message || error);
    return summary;
  }
  const leaseSeconds = 300;
  await env.DB.prepare(
    `UPDATE ${schema.projectionsTable}
     SET status = 'failed', next_attempt_at = NULL,
         last_error = COALESCE(last_error, 'projection_lease_expired_max_attempts'),
         locked_at = NULL, claim_token = NULL, updated_at = unixepoch()
     WHERE projection_target = 'cloudflare_vectorize'
       AND status = 'processing' AND attempts >= ?
       AND (locked_at IS NULL OR locked_at <= unixepoch() - ?)`,
  ).bind(PROJECTION_RETRY.maxAttempts, leaseSeconds).run();

  const claimToken = `memclaim_${crypto.randomUUID().replace(/-/g, '')}`;
  await env.DB.prepare(
    `UPDATE ${schema.projectionsTable}
     SET status = 'processing', locked_at = unixepoch(), claim_token = ?,
         attempts = attempts + 1, updated_at = unixepoch()
     WHERE id IN (
       SELECT id FROM ${schema.projectionsTable}
       WHERE projection_target = 'cloudflare_vectorize'
         AND status IN ('pending','failed','processing')
         AND attempts < ?
         AND (next_attempt_at IS NULL OR next_attempt_at <= unixepoch())
         AND (locked_at IS NULL OR locked_at <= unixepoch() - ?)
       ORDER BY created_at ASC LIMIT ?
     )
       AND (status IN ('pending','failed') OR locked_at IS NULL
            OR locked_at <= unixepoch() - ?)`,
  ).bind(claimToken, PROJECTION_RETRY.maxAttempts, leaseSeconds, PROJECTION_RETRY.batchSize, leaseSeconds).run();

  const due = await env.DB.prepare(
    `SELECT * FROM ${schema.projectionsTable}
     WHERE claim_token = ? AND status = 'processing'
     ORDER BY created_at ASC LIMIT ?`,
  ).bind(claimToken, PROJECTION_RETRY.batchSize).all();
  const rows = due.results || [];
  summary.claimed = rows.length;

  for (const row of rows) {
    try {
      const record = await env.DB.prepare(
        `SELECT * FROM ${schema.recordsTable} WHERE id = ? AND account_id = ?`,
      ).bind(row.memory_id, row.account_id).first();
      const decision = decideProjection(row, record);
      if (decision.action === 'upsert') {
        const previous = await env.DB.prepare(
          `SELECT operation, status, semantic_hash, payload_json, revision
           FROM ${schema.projectionsTable}
           WHERE memory_id = ? AND projection_target = 'cloudflare_vectorize'
             AND revision < ?
           ORDER BY revision DESC LIMIT 1`,
        ).bind(row.memory_id, row.revision).first();
        if (canReuseProjection(previous, record, profile.key)) {
          summary.reused += 1;
        } else {
          const embedding = await embedText(env, embeddingTextForRecord(record), profile);
          await binding.upsert([{
            id: record.id,
            values: embedding,
            metadata: { ...vectorMetadataForRecord(record), embedding_profile: profile.key },
          }]);
          summary.upserted += 1;
        }
      } else if (decision.action === 'delete') {
        await binding.deleteByIds([row.memory_id]);
        summary.deleted += 1;
      } else {
        summary.skipped += 1;
      }
      await markProjection(env, schema, row.id, claimToken, [
        "status = 'completed'", 'attempts = 0', 'locked_at = NULL',
        'claim_token = NULL', 'last_error = NULL', 'next_attempt_at = NULL',
        ...(decision.action === 'upsert'
          ? ["payload_json = json_set(payload_json, '$.embedding_profile', ?)"]
          : ["payload_json = json_remove(payload_json, '$.embedding_profile')"]),
      ], decision.action === 'upsert' ? [profile.key] : []);
    } catch (error) {
      summary.failed += 1;
      const attempts = Math.max(1, Number(row.attempts) || 1);
      const delay = projectionRetryDelaySeconds(attempts);
      const message = String(error?.message || error).slice(0, 500);
      if (delay === null) {
        await markProjection(env, schema, row.id, claimToken, [
          "status = 'failed'", 'attempts = ?', 'next_attempt_at = NULL',
          'last_error = ?', 'locked_at = NULL', 'claim_token = NULL',
        ], [attempts, message]);
      } else {
        await markProjection(env, schema, row.id, claimToken, [
          "status = 'failed'", 'attempts = ?', 'next_attempt_at = unixepoch() + ?',
          'last_error = ?', 'locked_at = NULL', 'claim_token = NULL',
        ], [attempts, delay, message]);
      }
    }
  }
  return summary;
}

/* ------------------------------------------------------------------ */
/* Relevance-gated retrieval                                           */
/* ------------------------------------------------------------------ */

function displayRecord(row) {
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags || '[]');
    if (Array.isArray(parsed)) tags = parsed.filter(tag => typeof tag === 'string').slice(0, 12);
  } catch { /* non-JSON tags read as none */ }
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
    updatedAt: Number(row.updated_at) > 0 ? Number(row.updated_at) : null,
  };
}

export async function handleMemorySearch(request, env, accountId) {
  if (!accountId) return reply({ ok: false, error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const query = String(url.searchParams.get('q') || '').trim().slice(0, 500);
  const key = String(url.searchParams.get('key') || '').trim().toLowerCase();
  if (!query && !key) return reply({ ok: false, error: 'memory_query_or_key_required' }, 400);
  const { limit, threshold } = resolveRetrievalOptions({
    limit: url.searchParams.get('limit'),
    threshold: url.searchParams.get('threshold'),
  });

  const schema = await memorySchema(env);
  if (!schema) {
    return reply({ ok: true, available: false, results: [], sources: { exact: 0, lexical: 0, semantic: 0 } });
  }
  schema.projectionTarget = studioMemoryProjectionTarget(schema.canonical);
  const migration = schema.canonical
    ? await ensureLegacyMemoryBackfill(env, accountId, schema)
    : { status: 'not_needed', copied: 0, remaining: 0 };
  if (migration.status === 'pending' || migration.status === 'unavailable') {
    return reply({ ok: false, error: 'memory_backfill_incomplete', migration }, 503);
  }
  const { columns } = schema;
  const scopes = ['project_id','repository_id'].flatMap(column => {
    const value = String(url.searchParams.get(column) || '').trim();
    return value ? [{column,value}] : [];
  });
  if (scopes.some(({column,value}) => !columns.has(column) || value.length > 160)) {
    return reply({ok:false,error:'memory_scope_unavailable_or_invalid'},400);
  }
  const activeWhere = [
    'account_id = ?',
    ...scopes.map(({column}) => column+' = ?'),
    ...(columns.has('status') ? ["status = 'active'"] : []),
    ...(columns.has('expires_at') ? ['(expires_at IS NULL OR expires_at > unixepoch())'] : []),
    ...(columns.has('sensitivity')
      ? [`sensitivity IN (${PANEL_SENSITIVITIES.map(() => '?').join(',')})`]
      : []),
  ].join(' AND ');
  const activeBinds = [accountId, ...scopes.map(({value}) => value), ...(columns.has('sensitivity') ? PANEL_SENSITIVITIES : [])];

  const exact = [];
  if (key) {
    const row = await env.DB.prepare(
      `SELECT id FROM ${schema.recordsTable} WHERE ${activeWhere} AND memory_key = ? LIMIT 1`,
    ).bind(...activeBinds, key).first();
    if (row) exact.push({ id: row.id });
  }

  let lexical = [];
  let lexicalMode = 'none';
  const match = query ? ftsMatchExpression(query) : null;
  if (match && schema.canonical && await ftsAvailable(env)) {
    lexicalMode = 'fts5';
    const qualifiedWhere = activeWhere
      .replaceAll('account_id = ?', 'r.account_id = ?')
      .replaceAll('project_id = ?', 'r.project_id = ?')
      .replaceAll('repository_id = ?', 'r.repository_id = ?')
      .replaceAll("status = 'active'", "r.status = 'active'")
      .replaceAll('expires_at', 'r.expires_at')
      .replaceAll('sensitivity IN', 'r.sensitivity IN');
    const rows = await env.DB.prepare(
      `SELECT f.memory_id AS id, bm25(agentsam_memory_records_fts) AS rank
       FROM agentsam_memory_records_fts f
       JOIN ${schema.recordsTable} r ON r.id = f.memory_id
       WHERE agentsam_memory_records_fts MATCH ?
         AND ${qualifiedWhere}
       ORDER BY rank ASC LIMIT ?`,
    ).bind(match, ...activeBinds, limit * 2).all().catch(() => ({ results: [] }));
    lexical = (rows.results || []).map(row => ({ id: row.id, rank: Number(row.rank) }));
  } else if (query) {
    // Either-order tolerance: before migration 1478 (or on legacy
    // schema) lexical falls back to LIKE over title/summary/content.
    lexicalMode = 'like';
    const like = `%${query.replaceAll('%', '').replaceAll('_', '')}%`;
    const rows = await env.DB.prepare(
      `SELECT id FROM ${schema.recordsTable}
       WHERE ${activeWhere}
         AND (title LIKE ? OR summary LIKE ? OR content LIKE ? OR memory_key LIKE ?)
       ORDER BY ${columns.has('importance') ? 'importance DESC,' : ''} updated_at DESC LIMIT ?`,
    ).bind(...activeBinds, like, like, like, like, limit * 2).all().catch(() => ({ results: [] }));
    lexical = (rows.results || []).map((row, index) => ({ id: row.id, rank: index }));
  }

  let semantic = [];
  const binding = vectorizeBinding(env);
  const semanticEnabled = schema.canonical && schema.projectionTarget === 'cloudflare_vectorize';
  const aiPresent = Boolean(env.AGENTSAM_WAI || env.AI);
  let semanticState = !semanticEnabled
    ? 'not_configured'
    : (binding && aiPresent ? 'available' : 'unavailable');
  if (query && semanticEnabled && binding && aiPresent) {
    try {
      const profile = resolveCloudflareMemoryProfile();
      await validateVectorizeProfile(binding, profile);
      const embedding = await embedText(env, query, profile);
      const result = await binding.query(embedding, {
        topK: limit * 2,
        returnMetadata: 'all',
        filter: {
          account_id: accountId,
          sensitivity: { $in: PANEL_SENSITIVITIES },
        },
      });
      semantic = (result?.matches || [])
        .filter(m => m?.metadata?.account_id === accountId
          && m?.metadata?.embedding_profile === profile.key
          && !WITHHELD_SENSITIVITIES.includes(m?.metadata?.sensitivity))
        .map(m => ({ id: m.id, score: Number(m.score) }));
      semanticState = 'ok';
    } catch (error) {
      semanticState = `error:${String(error?.message || error).slice(0, 120)}`;
    }
  }

  const merged = mergeRetrievalCandidates({ exact, lexical, semantic }, { limit, threshold });
  const results = [];
  for (const hit of merged) {
    const row = await env.DB.prepare(
      `SELECT * FROM ${schema.recordsTable} WHERE ${activeWhere} AND id = ? LIMIT 1`,
    ).bind(...activeBinds, hit.id).first();
    if (!row) continue; // sensitivity/status re-checked at hydrate
    results.push({ ...displayRecord(row), score: hit.score, sources: hit.sources });
  }

  return reply({
    ok: true,
    available: true,
    threshold,
    limit,
    lexicalMode,
    semanticState,
    sources: { exact: exact.length, lexical: lexical.length, semantic: semantic.length },
    migration,
    results,
  });
}

/* ------------------------------------------------------------------ */
/* Doctor: probed truth, unknown when unprobed                         */
/* ------------------------------------------------------------------ */

export async function handleMemoryDoctor(request, env, accountId) {
  if (!accountId) return reply({ ok: false, error: 'unauthorized' }, 401);
  const schema = await memorySchema(env);
  if (schema) {
    schema.projectionTarget = studioMemoryProjectionTarget(schema.canonical);
  }
  const migration = schema?.canonical
    ? await ensureLegacyMemoryBackfill(env, accountId, schema)
    : { status: 'not_needed', copied: 0, remaining: 0 };
  const binding = vectorizeBinding(env);
  const aiPresent = Boolean(env?.AGENTSAM_WAI?.run || env?.AI?.run);

  let profile = null;
  let profileError = null;
  try { profile = resolveCloudflareMemoryProfile(); } catch (error) {
    profileError = String(error?.message || error);
  }
  let indexProbe = profileError
    ? { state: 'error', detail: profileError }
    : { state: 'unknown', detail: 'binding_missing' };
  if (binding && profile) {
    if (typeof binding.describe === 'function') {
      try {
        const described = await binding.describe();
        const name = described?.name ?? described?.config?.name ?? null;
        const dimensions = Number(described?.dimensions ?? described?.config?.dimensions) || null;
        const metric = described?.metric ?? described?.config?.metric;
        if (metric && metric !== 'cosine') {
          indexProbe = { state: 'error', detail: 'index_metric_mismatch', name, dimensions };
        } else if (name && name !== profile.index) {
          indexProbe = { state: 'error', detail: 'index_name_mismatch', name, dimensions };
        } else if (dimensions && dimensions !== profile.dimensions) {
          indexProbe = { state: 'error', detail: 'index_dimensions_mismatch', name, dimensions };
        } else if (dimensions === profile.dimensions) {
          indexProbe = { state: 'ok', detail: name || profile.index, dimensions };
        } else {
          indexProbe = { state: 'unknown', detail: 'incomplete_index_probe', name, dimensions };
        }
      } catch (error) {
        indexProbe = { state: 'error', detail: String(error?.message || error).slice(0, 200) };
      }
    } else {
      indexProbe = { state: 'unknown', detail: 'describe_unavailable' };
    }
  }

  let backlog = null;
  let lastError = null;
  if (schema?.projections) {
    const rows = await env.DB.prepare(
      `SELECT projection_target, status, COUNT(*) AS n
       FROM ${schema.projectionsTable} WHERE account_id = ?
       GROUP BY projection_target, status`,
    ).bind(accountId).all().catch(() => ({ results: [] }));
    backlog = {};
    for (const row of rows.results || []) {
      backlog[row.projection_target] ??= {};
      backlog[row.projection_target][row.status] = Number(row.n) || 0;
    }
    const failed = await env.DB.prepare(
      `SELECT last_error, updated_at FROM ${schema.projectionsTable}
       WHERE account_id = ? AND status = 'failed' AND last_error IS NOT NULL
       ORDER BY updated_at DESC LIMIT 1`,
    ).bind(accountId).first().catch(() => null);
    if (failed) lastError = { message: failed.last_error, at: Number(failed.updated_at) || null };
  }

  const target = schema
    ? studioMemoryProjectionTarget(schema.canonical)
    : studioMemoryProjectionTarget(true);
  const semanticReady = !schema || target !== 'cloudflare_vectorize' || !binding || !aiPresent
    || indexProbe.state === 'error'
    ? false
    : indexProbe.state === 'ok' ? true : null;
  return reply({
    ok: true,
    schema: schema ? (schema.canonical ? 'canonical' : 'legacy') : 'missing',
    lexical: {
      mode: schema?.canonical && await ftsAvailable(env) ? 'fts5' : (schema ? 'like' : 'unavailable'),
      zeroConfig: true,
    },
    semantic: {
      backend: 'cloudflare_vectorize',
      index: profile?.index ?? null,
      embedModel: profile?.model ?? null,
      dimensions: profile?.dimensions ?? null,
      embeddingProfile: profile?.key ?? null,
      bindingPresent: Boolean(binding),
      workersAiPresent: aiPresent,
      indexProbe,
      ready: semanticReady,
    },
    projection: {
      configuredTarget: target,
      activeBackend: target === 'cloudflare_vectorize' && semanticReady === true
        ? 'cloudflare_vectorize'
        : (schema ? 'local_exact' : 'none'),
      backlog,
      lastError,
    },
    sensitivity: 'confidential/secret never projected or returned',
    migration,
  });
}
