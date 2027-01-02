/**
 * execos_legacy adapter: POST {base_url}/run with X-ExecOS-Key, body { command, cwd }.
 * ExecOS already runs commands through a shell, so no wrapping.
 */
import { invalidExecResult, isExecFailureReceipt, runtimeResponseError } from '../result.js';
import { EXECUTION_TIMEOUTS } from '../timeouts.js';

export const ADAPTER_ID = 'execos_legacy';
export const KEY_HEADER = 'X-ExecOS-Key';

export function supportsOperation(operation) {
  return ['terminal.execute', 'runtime.verify'].includes(String(operation || '').trim());
}

/**
 * ExecOS has no self-test route, so the check is the real thing: run a harmless
 * echo with the stored key and require a one-time value back. That proves the
 * address, the key and command execution; a health URL alone proves none of them.
 */
export async function invoke({ connection, operation, fetch: fetchImpl }) {
  if (operation !== 'runtime.verify') {
    throw Object.assign(new Error('execos does not implement ' + operation), { code: 'runtime_operation_unsupported' });
  }
  const challenge = 'agentsam-verify-' + globalThis.crypto.randomUUID();
  const { url, init } = buildRequest(connection, { command: 'echo ' + challenge });
  const started = Date.now();
  let response;
  let data;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(EXECUTION_TIMEOUTS.healthMs) });
    data = await response.json().catch(() => ({}));
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw Object.assign(new Error('execos did not answer'), { code: timedOut ? 'runtime_timeout' : 'transport_error', retryable: true });
  }
  const executed = parseResponse(response, data);
  if (!executed.ok) return executed;
  const verified = executed.exit_code === 0 && String(executed.stdout).trim() === challenge;
  return {
    ok: true,
    result: {
      ok: true, operation,
      result: { execution: { ok: verified, exit_code: executed.exit_code, duration_ms: Date.now() - started } },
    },
  };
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
    init: { method: 'POST', redirect: 'error', headers, body: JSON.stringify({ command: job.command, cwd: job.cwd || undefined }) },
  };
}

export function parseResponse(res, data) {
  if (!res.ok || (data?.ok === false && !isExecFailureReceipt(data))) {
    return runtimeResponseError(res, data, 'execos');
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
    ...(data.signal ? { signal: data.signal } : {}),
    duration_ms: data.latency_ms ?? null,
  };
}
