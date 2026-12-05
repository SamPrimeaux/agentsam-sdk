/**
 * SDK terminal dispatcher. Pure: the caller supplies resolved connections and a fetch.
 * No environment variables, hosts or tokens are read here.
 *
 *   dispatch({ connections, job, fetch, maxAttempts, backoffMs, sleep })
 *
 * `connections` is an ordered list (primary first, then fallbacks). Each item:
 *   { id, runtime_adapter, base_url, token, token_header?, shell?, shell_args? }
 * A command that RAN and exited non-zero is a result, never a retry or fallback.
 * Transport failures (network error, 5xx) retry up to maxAttempts on the same connection,
 * then fall through to the next connection.
 */
import * as agentsamd from './adapters/agentsamd.js';
import * as execosLegacy from './adapters/execos-legacy.js';

export const ADAPTERS = Object.freeze({
  [agentsamd.ADAPTER_ID]: agentsamd,
  [execosLegacy.ADAPTER_ID]: execosLegacy,
});

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function attemptOnce(adapter, connection, job, fetchImpl) {
  if (job?.operation && typeof adapter.invoke === 'function') {
    try {
      return await adapter.invoke({ connection, operation: job.operation, input: job.input || {}, fetch: fetchImpl });
    } catch (err) {
      return { ok: false, retryable: false, error: { code: err.code || 'runtime_adapter_failed', message: String(err?.message || err) } };
    }
  }
  if (job?.operation && typeof adapter.invoke !== 'function') {
    return { ok: false, retryable: false, error: { code: 'runtime_operation_unsupported', message: 'the selected runtime adapter does not support this operation' } };
  }
  if (typeof adapter.execute === 'function') {
    try {
      return await adapter.execute({ connection, job, fetch: fetchImpl });
    } catch (err) {
      return { ok: false, retryable: false, error: { code: err.code || 'runtime_adapter_failed', message: String(err?.message || err) } };
    }
  }
  let req;
  try {
    req = adapter.buildRequest(connection, job);
  } catch (err) {
    return { ok: false, retryable: false, error: { code: err.code || 'connection_incomplete', message: err.message } };
  }
  let res;
  try {
    res = await fetchImpl(req.url, req.init);
  } catch (err) {
    return { ok: false, retryable: true, error: { code: 'transport_error', message: String(err?.message || err) } };
  }
  const data = await res.json().catch(() => ({}));
  return adapter.parseResponse(res, data);
}

export async function dispatch({ connections, job, fetch: fetchImpl = globalThis.fetch, maxAttempts = 1, backoffMs = 250, sleep = defaultSleep, adapters = ADAPTERS }) {
  if (!Array.isArray(connections) || connections.length === 0) {
    return { ok: false, error: { code: 'no_connection', message: 'no runtime connection available' }, attempts: [] };
  }
  if (!job || (!String(job.command || '').trim() && !String(job.operation || '').trim())) {
    return { ok: false, error: { code: 'input_invalid', message: 'command or runtime operation is required' }, attempts: [] };
  }
  const attempts = [];
  for (const connection of connections) {
    const adapter = adapters?.[connection.runtime_adapter];
    if (!adapter) {
      attempts.push({ connection_id: connection.id, adapter: connection.runtime_adapter, ok: false, error: { code: 'adapter_unsupported', message: `no adapter for ${connection.runtime_adapter}` } });
      continue;
    }
    for (let n = 1; n <= Math.max(1, maxAttempts); n += 1) {
      const out = await attemptOnce(adapter, connection, job, fetchImpl);
      attempts.push({ connection_id: connection.id, adapter: connection.runtime_adapter, attempt: n, ok: out.ok, error: out.error });
      if (out.ok) return { ...out, connection_id: connection.id, runtime_adapter: connection.runtime_adapter, attempts };
      if (!out.retryable) break;
      if (n < maxAttempts) await sleep(backoffMs * 2 ** (n - 1));
    }
  }
  const last = attempts[attempts.length - 1];
  return { ok: false, error: last?.error || { code: 'dispatch_failed', message: 'all connections failed' }, attempts };
}
