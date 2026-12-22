/**
 * Execution readiness for the hosted ACP runtime.
 *
 * Separates the three phases a cancelled or failed run can hide in:
 * queue wait (agentsam_queue_job created -> agentsam_agent_run started),
 * dispatch/startup (run started -> terminal_jobs started), and execution
 * (terminal_jobs started -> finished). Every statement is account-scoped;
 * a missing table degrades that section to unavailable instead of failing
 * the probe.
 */

const QUEUE_KIND = 'agent.run';
const DEFAULT_WINDOW_MINUTES = 60;
const STUCK_QUEUE_AGE_SECONDS = 10 * 60;

const asNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

async function queryAll(db, sql, ...params) {
  try {
    const result = await db.prepare(sql).bind(...params).all();
    return result?.results || [];
  } catch {
    return null;
  }
}

async function queryFirst(db, sql, ...params) {
  try {
    return await db.prepare(sql).bind(...params).first();
  } catch {
    return null;
  }
}

function countByStatus(rows) {
  const counts = {};
  for (const row of rows || []) {
    counts[String(row.status || 'unknown')] = Number(row.n || 0);
  }
  return counts;
}

export async function collectExecutionReadiness(env, accountId, options = {}) {
  const now = Math.floor(Date.now() / 1000);
  const windowMinutes = Math.max(1, Math.min(24 * 60,
    Number(options.windowMinutes) || DEFAULT_WINDOW_MINUTES));
  const since = now - windowMinutes * 60;
  const reasons = [];

  if (!env?.DB || typeof env.DB.prepare !== 'function') {
    return {
      ok: false, error: 'readiness_db_unavailable', d1: false,
      checked_at: new Date(now * 1000).toISOString(),
    };
  }
  const db = env.DB;

  const queueRows = await queryAll(db,
    "SELECT status, COUNT(*) AS n FROM agentsam_queue_job WHERE account_id = ? AND kind = ? GROUP BY status",
    accountId, QUEUE_KIND);
  const oldestQueued = await queryFirst(db,
    "SELECT MIN(created_at_unix) AS oldest FROM agentsam_queue_job WHERE account_id = ? AND kind = ? AND status = 'queued'",
    accountId, QUEUE_KIND);
  const stuck = await queryFirst(db,
    "SELECT COUNT(*) AS n FROM agentsam_queue_job WHERE account_id = ? AND kind = ? AND status = 'running' AND lease_expires_at <= ?",
    accountId, QUEUE_KIND, now);

  const queue = queueRows === null ? { state: 'unavailable', by_status: {} } : {
    state: 'ready',
    by_status: countByStatus(queueRows),
    oldest_queued_age_s: oldestQueued?.oldest == null ? null : Math.max(0, now - Number(oldestQueued.oldest)),
    stuck_running_leases: stuck == null ? null : Number(stuck.n || 0),
  };
  if (queue.state === 'ready') {
    if ((queue.stuck_running_leases || 0) > 0) {
      reasons.push(`stuck_running_leases:${queue.stuck_running_leases}`);
    }
    if (queue.oldest_queued_age_s != null && queue.oldest_queued_age_s > STUCK_QUEUE_AGE_SECONDS) {
      reasons.push(`queue_backlog_age_s:${queue.oldest_queued_age_s}`);
    }
  } else {
    reasons.push('queue_inventory_unavailable');
  }

  const runRows = await queryAll(db,
    'SELECT status, COUNT(*) AS n FROM agentsam_agent_run WHERE account_id = ? AND created_at_unix >= ? GROUP BY status',
    accountId, since);
  const runTiming = await queryFirst(db,
    'SELECT AVG(r.started_at_unix - q.created_at_unix) AS avg_queue_wait_s, AVG(r.latency_ms) AS avg_latency_ms '
    + 'FROM agentsam_queue_job q JOIN agentsam_agent_run r ON r.id = q.source_run_id AND r.account_id = q.account_id '
    + 'WHERE q.account_id = ? AND q.kind = ? AND r.started_at_unix IS NOT NULL AND q.created_at_unix >= ?',
    accountId, QUEUE_KIND, since);

  const runs = runRows === null ? { state: 'unavailable', by_status: {} } : {
    state: 'ready',
    window_minutes: windowMinutes,
    by_status: countByStatus(runRows),
    avg_queue_wait_s: asNumber(runTiming?.avg_queue_wait_s),
    avg_latency_ms: asNumber(runTiming?.avg_latency_ms),
  };
  if (runs.state === 'ready') {
    const failed = Number(runs.by_status.failed || 0);
    const completed = Number(runs.by_status.completed || 0);
    if (failed + completed > 0 && failed / (failed + completed) > 0.5) {
      reasons.push(`run_failure_rate:${failed}/${failed + completed}`);
    }
  } else {
    reasons.push('run_ledger_unavailable');
  }

  const terminalRows = await queryAll(db,
    'SELECT status, COUNT(*) AS n, AVG(started_at - created_at) AS avg_queue_wait_s, '
    + 'AVG(finished_at - started_at) AS avg_execution_s FROM terminal_jobs '
    + 'WHERE account_id = ? AND created_at >= ? GROUP BY status',
    accountId, since);
  const cancelRequested = await queryFirst(db,
    'SELECT COUNT(*) AS n FROM terminal_jobs WHERE account_id = ? AND created_at >= ? AND cancel_requested_at IS NOT NULL',
    accountId, since);
  const terminalTiming = await queryFirst(db,
    'SELECT AVG(started_at - created_at) AS avg_queue_wait_s, AVG(finished_at - started_at) AS avg_execution_s '
    + 'FROM terminal_jobs WHERE account_id = ? AND created_at >= ? AND started_at IS NOT NULL',
    accountId, since);

  const terminal = terminalRows === null ? { state: 'unavailable', by_status: {} } : {
    state: 'ready',
    window_minutes: windowMinutes,
    by_status: countByStatus(terminalRows),
    avg_queue_wait_s: asNumber(terminalTiming?.avg_queue_wait_s),
    avg_execution_s: asNumber(terminalTiming?.avg_execution_s),
    cancel_requested: cancelRequested == null ? null : Number(cancelRequested.n || 0),
  };
  if (terminal.state !== 'ready') reasons.push('terminal_ledger_unavailable');

  return {
    ok: true,
    d1: true,
    checked_at: new Date(now * 1000).toISOString(),
    window_minutes: windowMinutes,
    queue,
    runs,
    terminal,
    readiness: { ready: reasons.length === 0, reasons },
  };
}

export async function handleExecutionReadiness(request, env, accountId) {
  if (!accountId || typeof accountId !== 'string' || !accountId.trim()) {
    return Response.json({ ok: false, error: 'authenticated_account_required' }, {
      status: 401, headers: { 'cache-control': 'private, no-store' },
    });
  }
  if (request.method !== 'GET') {
    return Response.json({ ok: false, error: 'method_not_allowed' }, {
      status: 405, headers: { 'cache-control': 'private, no-store', allow: 'GET' },
    });
  }
  const url = new URL(request.url);
  const windowMinutes = Number.parseInt(url.searchParams.get('window') || '', 10);
  const body = await collectExecutionReadiness(env, accountId,
    Number.isFinite(windowMinutes) ? { windowMinutes } : {});
  const status = body.ok ? 200 : 503;
  return Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
}
