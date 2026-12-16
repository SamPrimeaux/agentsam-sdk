/**
 * Memory projection consumer + relevance-gated retrieval + doctor.
 *
 * Cloudflare-native lane: D1 is the source of truth, FTS5 lexical works
 * with zero configuration, and semantic projection goes to our own
 * Vectorize index (agentsam-memory-bge-m3-1024 — never a customer lane,
 * never a legacy 1536 index) with BGE-M3 embeddings through the
 * AGENTSAM_WAI binding + AI Gateway, the commerce lane's proven pattern.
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
  MEMORY_AI_GATEWAY_ID,
  MEMORY_EMBED_DIMS,
  MEMORY_EMBED_MODEL,
  MEMORY_VECTORIZE_INDEX,
  PROJECTION_RETRY,
  decideProjection,
  embeddingTextForRecord,
  ftsMatchExpression,
  mergeRetrievalCandidates,
  projectionRetryDelaySeconds,
  resolveRetrievalOptions,
  vectorMetadataForRecord,
} from '../../../../src/memory/retrieval.js';
import {
  PANEL_SENSITIVITIES,
  WITHHELD_SENSITIVITIES,
  resolveMemoryProjectionTarget,
} from '../../../../src/memory/commit.js';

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

async function memorySchema(env) {
  const canonical = await tableColumns(env, 'agentsam_memory_records');
  if (canonical?.has('account_id')) {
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
  return binding?.query && binding?.upsert ? binding : null;
}

async function embedText(env, text) {
  const ai = env?.AGENTSAM_WAI || env?.AI;
  if (!ai?.run) throw new Error('workers_ai_binding_missing');
  const resp = await ai.run(
    MEMORY_EMBED_MODEL,
    { text: [text] },
    { gateway: { id: MEMORY_AI_GATEWAY_ID, skipCache: false } },
  );
  const embedding = resp?.data?.[0] ?? resp?.result?.[0];
  if (!Array.isArray(embedding) || embedding.length !== MEMORY_EMBED_DIMS) {
    throw new Error(`unexpected_embedding_dimensions:${embedding?.length ?? 0}`);
  }
  return embedding;
}

/* ------------------------------------------------------------------ */
/* Projection consumer (minute cron)                                   */
/* ------------------------------------------------------------------ */

async function markProjection(env, schema, id, sets, binds) {
  await env.DB.prepare(
    `UPDATE ${schema.projectionsTable} SET ${sets.join(', ')}, updated_at = unixepoch() WHERE id = ?`,
  ).bind(...binds, id).run();
}

/**
 * Drain queued cloudflare_vectorize projections, bounded per run.
 * Rows for other targets are left for their own consumers. Returns a
 * receipt summary; never throws for per-row failures (recorded on the
 * row with backoff, dead-lettered after PROJECTION_RETRY.maxAttempts).
 */
export async function drainMemoryProjections(env) {
  const summary = { ok: true, claimed: 0, upserted: 0, deleted: 0, skipped: 0, failed: 0, unavailable: null };
  const schema = await memorySchema(env);
  if (!schema?.projections) {
    summary.unavailable = 'projection_table_missing';
    return summary;
  }
  const binding = vectorizeBinding(env);
  if (!binding) {
    // Rows stay queued; doctor reports the backlog. Lexical unaffected.
    summary.unavailable = 'vectorize_binding_missing';
    return summary;
  }

  const due = await env.DB.prepare(
    `SELECT * FROM ${schema.projectionsTable}
     WHERE projection_target = 'cloudflare_vectorize'
       AND status IN ('pending', 'failed')
       AND attempts < ?
       AND (next_attempt_at IS NULL OR next_attempt_at <= unixepoch())
     ORDER BY created_at ASC LIMIT ?`,
  ).bind(PROJECTION_RETRY.maxAttempts, PROJECTION_RETRY.batchSize).all();

  for (const row of due.results || []) {
    summary.claimed += 1;
    try {
      const record = await env.DB.prepare(
        `SELECT * FROM ${schema.recordsTable} WHERE id = ? AND account_id = ?`,
      ).bind(row.memory_id, row.account_id).first();
      const decision = decideProjection(row, record);
      if (decision.action === 'upsert') {
        const embedding = await embedText(env, embeddingTextForRecord(record));
        await binding.upsert([{
          id: record.id,
          values: embedding,
          metadata: vectorMetadataForRecord(record),
        }]);
        summary.upserted += 1;
      } else if (decision.action === 'delete') {
        if (typeof binding.deleteByIds === 'function') {
          await binding.deleteByIds([row.memory_id]);
        }
        summary.deleted += 1;
      } else {
        summary.skipped += 1;
      }
      await markProjection(env, schema, row.id,
        ["status = 'completed'", 'locked_at = NULL', 'last_error = NULL'], []);
    } catch (error) {
      summary.failed += 1;
      const attempts = (Number(row.attempts) || 0) + 1;
      const delay = projectionRetryDelaySeconds(attempts);
      const message = String(error?.message || error).slice(0, 500);
      if (delay === null) {
        // Dead-letter: failed with no next attempt; last_error kept.
        await markProjection(env, schema, row.id,
          ["status = 'failed'", 'attempts = ?', 'next_attempt_at = NULL', 'last_error = ?'],
          [attempts, message]);
      } else {
        await markProjection(env, schema, row.id,
          ["status = 'failed'", 'attempts = ?', 'next_attempt_at = unixepoch() + ?', 'last_error = ?'],
          [attempts, delay, message]);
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
  const { columns } = schema;
  const activeWhere = [
    'account_id = ?',
    ...(columns.has('status') ? ["status = 'active'"] : []),
    ...(columns.has('expires_at') ? ['(expires_at IS NULL OR expires_at > unixepoch())'] : []),
    ...(columns.has('sensitivity')
      ? [`sensitivity IN (${PANEL_SENSITIVITIES.map(() => '?').join(',')})`]
      : []),
  ].join(' AND ');
  const activeBinds = [accountId, ...(columns.has('sensitivity') ? PANEL_SENSITIVITIES : [])];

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
    // Either-order tolerance: before migration 1477 (or on legacy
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
  let semanticState = 'unavailable';
  const binding = vectorizeBinding(env);
  if (query && binding) {
    try {
      const embedding = await embedText(env, query);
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
    results,
  });
}

/* ------------------------------------------------------------------ */
/* Doctor: probed truth, unknown when unprobed                         */
/* ------------------------------------------------------------------ */

export async function handleMemoryDoctor(request, env, accountId) {
  if (!accountId) return reply({ ok: false, error: 'unauthorized' }, 401);
  const schema = await memorySchema(env);
  const binding = vectorizeBinding(env);
  const aiPresent = Boolean(env?.AGENTSAM_WAI?.run || env?.AI?.run);

  let indexProbe = { state: 'unknown', detail: 'binding_missing' };
  if (binding) {
    if (typeof binding.describe === 'function') {
      try {
        const described = await binding.describe();
        indexProbe = {
          state: 'ok',
          detail: described?.name || MEMORY_VECTORIZE_INDEX,
          dimensions: described?.dimensions ?? described?.config?.dimensions ?? null,
        };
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

  const target = resolveMemoryProjectionTarget(env.AGENTSAM_MEMORY_PROJECTION_TARGET);
  const semanticReady = Boolean(binding) && aiPresent && indexProbe.state !== 'error';
  return reply({
    ok: true,
    schema: schema ? (schema.canonical ? 'canonical' : 'legacy') : 'missing',
    lexical: {
      mode: schema?.canonical && await ftsAvailable(env) ? 'fts5' : (schema ? 'like' : 'unavailable'),
      zeroConfig: true,
    },
    semantic: {
      backend: 'cloudflare_vectorize',
      index: MEMORY_VECTORIZE_INDEX,
      embedModel: MEMORY_EMBED_MODEL,
      dimensions: MEMORY_EMBED_DIMS,
      bindingPresent: Boolean(binding),
      workersAiPresent: aiPresent,
      indexProbe,
      ready: semanticReady,
    },
    projection: {
      configuredTarget: target,
      activeBackend: target === 'cloudflare_vectorize' && semanticReady
        ? 'cloudflare_vectorize'
        : (schema ? 'local_exact' : 'none'),
      backlog,
      lastError,
    },
    sensitivity: 'confidential/secret never projected or returned',
  });
}
