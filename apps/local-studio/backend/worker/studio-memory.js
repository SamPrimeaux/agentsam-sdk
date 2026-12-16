/**
 * Account-owned memory records, read from the canonical agentsam_memory table.
 *
 * The canonical writer is the hosted IAM_MAIN memory commit path
 * (agentsam_memory_commit / agentsam_memory_save), which owns revision,
 * content_hash, semantic_hash, and the agentsam_memory_outbox projection.
 * This surface is read-only on purpose: the content_hash algorithm lives in
 * that hosted path, not in this repo, so an edit here could not stay
 * commit-faithful. Editing arrives with commit-path wiring, not a naive
 * UPDATE that desyncs hash, revision, and outbox.
 *
 * Ownership is account_id = the authenticated account, resolved by the host;
 * callers never supply a tenant. Capability is probed from the installed
 * schema per request (the portable migration and production have drifted),
 * following the studio-rules.js pattern.
 *
 * Sensitivity: confidential and secret rows are never rendered by this
 * surface. They are excluded from the list and reported only as a count, so
 * the panel is never the first casual place they appear.
 */
const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const REQUIRED = ['id', 'account_id', 'memory_key', 'memory_type', 'content', 'updated_at'];
const OPTIONAL = [
  'title', 'summary', 'importance', 'tags', 'status', 'is_pinned',
  'revision', 'sensitivity', 'source', 'created_at', 'expires_at',
];
const WITHHELD_SENSITIVITIES = ['confidential', 'secret'];
const LIST_LIMIT = 200;

async function memoryColumns(env) {
  if (!env?.DB?.prepare) return null;
  try {
    const info = await env.DB.prepare("PRAGMA table_info('agentsam_memory')").all();
    const columns = new Set((info.results || []).map(row => row.name));
    return REQUIRED.every(name => columns.has(name)) ? columns : null;
  } catch {
    return null;
  }
}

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
    revision: Number(row.revision) || 1,
    source: row.source || null,
    createdAt: epoch(row.created_at),
    updatedAt: epoch(row.updated_at),
  };
}

export async function handleStudioMemory(request, env, accountId) {
  if (!accountId) return reply({ ok: false, error: 'unauthorized' }, 401);
  if (request.method !== 'GET') return reply({ ok: false, error: 'method_not_allowed' }, 405);

  const columns = await memoryColumns(env);
  if (!columns) return reply({ ok: true, memories: [], withheldCount: 0, available: false });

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
    `SELECT ${selected.join(',')} FROM agentsam_memory WHERE ${where.join(' AND ')}${sensitivityFilter}
     ORDER BY ${order} LIMIT ${LIST_LIMIT}`,
  ).bind(...binds, ...(columns.has('sensitivity') ? WITHHELD_SENSITIVITIES : [])).all();

  let withheldCount = 0;
  if (columns.has('sensitivity')) {
    const withheld = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM agentsam_memory WHERE ${where.join(' AND ')}
       AND sensitivity IN (${WITHHELD_SENSITIVITIES.map(() => '?').join(',')})`,
    ).bind(...binds, ...WITHHELD_SENSITIVITIES).first();
    withheldCount = Number(withheld?.n) || 0;
  }

  return reply({
    ok: true,
    available: true,
    memories: (list.results || []).map(display),
    withheldCount,
  });
}
