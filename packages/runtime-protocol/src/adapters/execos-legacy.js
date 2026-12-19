/**
 * execos_legacy adapter: POST {base_url}/run with X-ExecOS-Key, body { command, cwd }.
 * ExecOS already runs commands through a shell, so no wrapping.
 */
import { invalidExecResult } from '../result.js';

export const ADAPTER_ID = 'execos_legacy';
export const KEY_HEADER = 'X-ExecOS-Key';

export function supportsOperation(operation) {
  return String(operation || '').trim() === 'terminal.execute';
}

export function buildRequest(connection, job) {
  const base = String(connection.base_url || '').replace(/\/+$/, '');
  if (!base) {
    const e = new Error('execos_legacy connection has no base_url');
    e.code = 'connection_incomplete';
    throw e;
  }
  const headers = { 'Content-Type': 'application/json' };
  if (connection.token) headers[connection.token_header || KEY_HEADER] = connection.token;
  return {
    url: `${base}/run`,
    init: { method: 'POST', headers, body: JSON.stringify({ command: job.command, cwd: job.cwd || undefined }) },
  };
}

export function parseResponse(res, data) {
  if (!res.ok || data?.ok === false) {
    return {
      ok: false,
      retryable: res.status >= 500,
      error: { code: data?.error || `http_${res.status}`, message: data?.detail || data?.error || `execos responded ${res.status}` },
    };
  }
  const invalid = invalidExecResult(data);
  if (invalid) {
    return { ok: false, retryable: false, error: { code: 'runtime_result_invalid', message: 'execos returned an unusable result: ' + invalid } };
  }
  return {
    ok: true,
    exit_code: data.exit_code ?? null,
    stdout: data.stdout ?? '',
    stderr: data.stderr ?? '',
    timed_out: Boolean(data.timed_out),
    duration_ms: data.latency_ms ?? null,
  };
}
