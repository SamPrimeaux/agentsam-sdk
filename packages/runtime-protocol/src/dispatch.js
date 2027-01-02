/**
 * SDK terminal dispatcher. Pure: the caller supplies resolved connections and a fetch.
 * No environment variables, hosts or tokens are read here.
 *
 *   dispatch({ connection, job, fetch, maxAttempts, backoffMs, sleep })
 *
 * Dispatch accepts exactly one already-selected connection. Runtime selection
 * happens before dispatch; transport failure may retry that same connection,
 * but must never silently move execution to another machine or provider.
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
      return await adapter.invoke({ connection, operation: job.operation, input: job.input || {}, ...(job.binarySource ? { binarySource: job.binarySource } : {}), fetch: fetchImpl });
    } catch (err) {
      return { ok: false, retryable: err.retryable === true, status: err.status, error: { code: err.code || 'runtime_adapter_failed', message: String(err?.message || err), reason: err.reason || null, remediation: err.remediation || null } };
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

export async function dispatch({ connection, connections, job, fetch: fetchImpl = globalThis.fetch, maxAttempts = 1, backoffMs = 250, sleep = defaultSleep, adapters = ADAPTERS }) {
  const targets = Array.isArray(connections) ? connections : (connection ? [connection] : []);
  if (targets.length === 0) {
    return { ok: false, error: { code: 'no_connection', message: 'no runtime connection available' }, attempts: [] };
  }
  if (targets.length !== 1) {
    return {
      ok: false,
      error: {
        code: 'runtime_connection_selection_required',
        message: 'select exactly one runtime connection before dispatch; cross-connection fallback is forbidden',
      },
      attempts: [],
    };
  }
  if (!job || (!String(job.command || '').trim() && !String(job.operation || '').trim())) {
    return { ok: false, error: { code: 'input_invalid', message: 'command or runtime operation is required' }, attempts: [] };
  }

  const target = targets[0];
  if(job.binarySource && (target.runtime_adapter!=='agentsamd'||job.operation!=='filesystem.write')){
    return {ok:false,retryable:false,error:{code:'binary_transfer_unsupported',message:'the selected operation or adapter does not support verified binary creation'},attempts:[]};
  }
  const adapter = adapters?.[target.runtime_adapter];
  if (!adapter) {
    return {
      ok: false,
      connection_id: target.id,
      runtime_adapter: target.runtime_adapter,
      error: { code: 'runtime_adapter_unsupported', message: 'no adapter for ' + (target.runtime_adapter || 'the selected connection') },
      attempts: [],
    };
  }

  const requiredOperation = String(job.operation || 'terminal.execute').trim();
  if (typeof adapter.supportsOperation === 'function' && !adapter.supportsOperation(requiredOperation, target)) {
    return {
      ok: false,
      connection_id: target.id,
      runtime_adapter: target.runtime_adapter,
      error: { code: 'runtime_operation_unsupported', message: 'adapter ' + target.runtime_adapter + ' does not support ' + requiredOperation },
      attempts: [],
    };
  }
  if (job.operation && typeof adapter.invoke !== 'function') {
    return {
      ok: false,
      connection_id: target.id,
      runtime_adapter: target.runtime_adapter,
      error: { code: 'runtime_operation_unsupported', message: 'adapter ' + target.runtime_adapter + ' does not implement runtime operations' },
      attempts: [],
    };
  }
  if (!job.operation && typeof adapter.execute !== 'function' && typeof adapter.buildRequest !== 'function') {
    return {
      ok: false,
      connection_id: target.id,
      runtime_adapter: target.runtime_adapter,
      error: { code: 'runtime_operation_unsupported', message: 'adapter ' + target.runtime_adapter + ' does not implement terminal execution' },
      attempts: [],
    };
  }

  const attempts = [];
  let lastOut = null;
  const attemptLimit = Math.max(1, Number(maxAttempts) || 1);
  for (let n = 1; n <= attemptLimit; n += 1) {
    const out = await attemptOnce(adapter, target, job, fetchImpl);
    lastOut = out;
    attempts.push({ connection_id: target.id, adapter: target.runtime_adapter, attempt: n, ok: out.ok, status: out.status, error: out.error });
    if (out.ok) return { ...out, connection_id: target.id, runtime_adapter: target.runtime_adapter, attempts };
    if (!out.retryable || n === attemptLimit) break;
    await sleep(backoffMs * 2 ** (n - 1));
  }
  return {
    ok: false,
    connection_id: target.id,
    runtime_adapter: target.runtime_adapter,
    retryable: lastOut?.retryable === true,
    status: lastOut?.status,
    result: lastOut?.result,
    error: lastOut?.error || { code: 'dispatch_failed', message: 'runtime connection failed' },
    attempts,
  };
}
