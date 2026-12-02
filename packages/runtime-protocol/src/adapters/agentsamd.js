/**
 * agentsamd adapter: POST {base_url}/v1/exec with the pairing token header.
 * agentsamd execs a binary directly (no shell), so the command line is wrapped as
 * `<shell> <shell_flag> <command>`. The shell comes from the connection (`shell`, `shell_args`),
 * falling back to POSIX `/bin/sh -c`, which exists on every supported host.
 */
export const ADAPTER_ID = 'agentsamd';
export const TOKEN_HEADER = 'X-Agentsamd-Token';

export function buildRequest(connection, job) {
  const base = String(connection.base_url || '').replace(/\/+$/, '');
  if (!base) throw dispatchError('connection_incomplete', 'agentsamd connection has no base_url');
  const shell = connection.shell || '/bin/sh';
  const shellArgs = Array.isArray(connection.shell_args) && connection.shell_args.length ? connection.shell_args : ['-c'];
  const headers = { 'Content-Type': 'application/json' };
  if (connection.token) headers[connection.token_header || TOKEN_HEADER] = connection.token;
  return {
    url: `${base}/v1/exec`,
    init: {
      method: 'POST',
      headers,
      body: JSON.stringify({
        command: shell,
        args: [...shellArgs, job.command],
        cwd: job.cwd || '',
        timeout_ms: job.timeout_ms || 0,
        env: job.env || {},
      }),
    },
  };
}

export function parseResponse(res, data) {
  if (!res.ok) {
    const code = data?.error?.code || data?.code || `http_${res.status}`;
    const message = data?.error?.message || data?.message || `agentsamd responded ${res.status}`;
    // 401/403 and 4xx input errors are not worth retrying; 5xx and gateway errors are.
    return { ok: false, retryable: res.status >= 500, error: { code, message } };
  }
  return {
    ok: true,
    exit_code: Number.isInteger(data.exit_code) ? data.exit_code : null,
    stdout: data.stdout ?? '',
    stderr: data.stderr ?? '',
    timed_out: Boolean(data.timed_out),
    duration_ms: data.duration_ms ?? null,
  };
}

function dispatchError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}
