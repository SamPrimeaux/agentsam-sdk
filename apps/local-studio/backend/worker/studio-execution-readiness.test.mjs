import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectExecutionReadiness,
  handleExecutionReadiness,
} from './studio-execution-readiness.js';

const request = (path = '/api/health/readiness') => new Request('https://agentsam.test' + path);

function mockDb(handlers) {
  return {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            all: async () => ({ results: handlers.all(sql, params) }),
            first: async () => handlers.first(sql, params),
          };
        },
      };
    },
  };
}

const healthyDb = () => mockDb({
  all: (sql) => {
    if (sql.includes('FROM agentsam_queue_job')) return [{ status: 'completed', n: 4 }];
    if (sql.includes('FROM agentsam_agent_run')) return [{ status: 'completed', n: 4 }];
    if (sql.includes('FROM terminal_jobs')) {
      return [{ status: 'completed', n: 3, avg_queue_wait_s: 2, avg_execution_s: 41 }];
    }
    return [];
  },
  first: (sql) => {
    if (sql.includes('MIN(created_at_unix)')) return { oldest: Math.floor(Date.now() / 1000) - 30 };
    if (sql.includes('lease_expires_at')) return { n: 0 };
    if (sql.includes('AVG(r.started_at_unix')) return { avg_queue_wait_s: 5, avg_latency_ms: 12000 };
    if (sql.includes('AVG(started_at - created_at)')) return { avg_queue_wait_s: 2, avg_execution_s: 41 };
    if (sql.includes('cancel_requested_at')) return { n: 0 };
    return null;
  },
});

test('readiness separates queue wait from execution time and reports ready', async () => {
  const body = await collectExecutionReadiness({ DB: healthyDb() }, 'acct-1');
  assert.equal(body.ok, true);
  assert.equal(body.d1, true);
  assert.equal(body.queue.by_status.completed, 4);
  assert.equal(body.queue.stuck_running_leases, 0);
  assert.equal(body.runs.avg_queue_wait_s, 5);
  assert.equal(body.runs.avg_latency_ms, 12000);
  assert.equal(body.terminal.avg_queue_wait_s, 2);
  assert.equal(body.terminal.avg_execution_s, 41);
  assert.equal(body.terminal.cancel_requested, 0);
  assert.deepEqual(body.readiness, { ready: true, reasons: [] });
});

test('stuck leases and stale backlog mark the runtime not ready with reasons', async () => {
  const db = mockDb({
    all: (sql) => {
      if (sql.includes('FROM agentsam_queue_job')) {
        return [{ status: 'queued', n: 6 }, { status: 'running', n: 1 }];
      }
      if (sql.includes('FROM agentsam_agent_run')) return [{ status: 'completed', n: 1 }];
      if (sql.includes('FROM terminal_jobs')) return [{ status: 'cancelled', n: 2 }];
      return [];
    },
    first: (sql) => {
      if (sql.includes('MIN(created_at_unix)')) return { oldest: Math.floor(Date.now() / 1000) - 3600 };
      if (sql.includes('lease_expires_at')) return { n: 2 };
      if (sql.includes('AVG(r.started_at_unix')) return { avg_queue_wait_s: 900, avg_latency_ms: null };
      if (sql.includes('AVG(started_at - created_at)')) return { avg_queue_wait_s: null, avg_execution_s: null };
      if (sql.includes('cancel_requested_at')) return { n: 2 };
      return null;
    },
  });
  const body = await collectExecutionReadiness({ DB: db }, 'acct-1');
  assert.equal(body.readiness.ready, false);
  assert.ok(body.readiness.reasons.some((reason) => reason.startsWith('stuck_running_leases:2')));
  assert.ok(body.readiness.reasons.some((reason) => reason.startsWith('queue_backlog_age_s:')));
  assert.equal(body.terminal.by_status.cancelled, 2);
  assert.equal(body.terminal.cancel_requested, 2);
});

test('missing tables degrade sections instead of failing the probe', async () => {
  const db = { prepare: () => { throw new Error('no such table'); } };
  const body = await collectExecutionReadiness({ DB: db }, 'acct-1');
  assert.equal(body.ok, true);
  assert.equal(body.queue.state, 'unavailable');
  assert.equal(body.runs.state, 'unavailable');
  assert.equal(body.terminal.state, 'unavailable');
  assert.equal(body.readiness.ready, false);
});

test('handler requires an account and a database', async () => {
  const anonymous = await handleExecutionReadiness(request(), { DB: healthyDb() }, null);
  assert.equal(anonymous.status, 401);
  const noDb = await handleExecutionReadiness(request(), {}, 'acct-1');
  assert.equal(noDb.status, 503);
  const wrongMethod = await handleExecutionReadiness(
    new Request('https://agentsam.test/api/health/readiness', { method: 'POST' }),
    { DB: healthyDb() }, 'acct-1');
  assert.equal(wrongMethod.status, 405);
  const ok = await handleExecutionReadiness(request(), { DB: healthyDb() }, 'acct-1');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);
});
