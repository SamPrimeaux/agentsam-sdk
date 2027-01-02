/**
 * Explicit success-signal checks for runtime adapter responses.
 *
 * Transport success (HTTP 200, a resolved tool call) is never an operation
 * success by itself. Every function here returns null when the body carries
 * an explicit success signal and a machine-readable reason otherwise.
 */

function hasErrorSignal(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.ok === false) return true;
  const error = data.error;
  if (!error) return false;
  if (typeof error === 'string') return error.trim().length > 0;
  if (typeof error === 'object') return true;
  return false;
}

/**
 * Operation-route responses (filesystem.*, git.*, terminal.sessions.*,
 * process.*, runtime.health, /v1/runtime/invoke). Accepts an explicit
 * ok:true envelope or a bare result object, and rejects error payloads
 * and empty bodies that previous code reported as success.
 */
export function invalidOperationResult(data) {
  if (data === null || data === undefined) return 'the runtime returned an empty body';
  if (typeof data !== 'object' || Array.isArray(data)) return 'the runtime returned an unparseable body';
  if (Object.keys(data).length === 0) return 'the runtime returned an empty object';
  if (hasErrorSignal(data)) return 'the runtime returned an error or explicit failure signal';
  return null;
}

/** A delivered process outcome is independent of transport success. */
export function terminalProcessStatus(receipt) {
  if (receipt?.timed_out === true) return 'timed_out';
  return receipt?.exit_code === 0 && !receipt?.signal ? 'completed' : 'failed';
}

function hasExitSignal(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.ok === true) return true;
  if (Number.isInteger(data.exit_code)) return true;
  if (data.timed_out === true) return true;
  return false;
}

/** A daemon's unsuccessful process is still a delivered execution receipt.
 * Only exec responses may use ok:false this way; typed runtime errors remain
 * transport/operation failures even when they also contain an exit code. */
export function isExecFailureReceipt(data) {
  return Boolean(data && typeof data === 'object' && !Array.isArray(data)
    && data.ok === false && !data.error
    && !(typeof data.code === 'string' && data.code.trim())
    && ((Number.isInteger(data.exit_code) && data.exit_code !== 0) || data.timed_out === true));
}

/**
 * Terminal-execution responses. An exit code, a timeout report, or an
 * explicit ok:true is required; a signal-less HTTP 200 is not a success.
 * An explicit unsuccessful process receipt is not a failed runtime transport.
 */
export function invalidExecResult(data) {
  if (data === null || data === undefined) return 'the runtime returned an empty body';
  if (typeof data !== 'object') return 'the runtime returned an unparseable body';
  if (hasErrorSignal(data) && !isExecFailureReceipt(data)) return 'the runtime returned an error or explicit failure signal';
  if (!hasExitSignal(data)) return 'the runtime returned no exit signal';
  return null;
}

/** Preserve a runtime's machine-readable error and HTTP status at the boundary. */
export function runtimeResponseError(response, data, implementation) {
  const detail = data?.error;
  const code = typeof detail === 'object' && typeof detail?.code === 'string' ? detail.code
    : typeof detail === 'string' && /^[a-z0-9_.:-]+$/i.test(detail) ? detail
    : typeof data?.code === 'string' ? data.code
    : response.ok ? 'runtime_operation_failed' : `http_${response.status}`;
  const message = [detail?.message, data?.message, data?.detail, typeof detail === 'string' ? detail : null]
    .find(value => typeof value === 'string' && value.trim())
    || `${implementation} responded ${response.status}`;
  const retryable = typeof detail?.retryable === 'boolean' ? detail.retryable : response.status >= 500;
  return {
    ok: false, retryable, status: response.status, result: data,
    error: {
      code, message,
      reason: typeof detail?.reason === 'string' ? detail.reason : null,
      remediation: typeof detail?.remediation === 'string' ? detail.remediation : null,
    },
  };
}

// Tagged receipts are validated at the transport boundary before any UI or
// caller can classify a successful HTTP response as observed readiness.
const MEASUREMENTS = ['duration_ms', 'exit_code', 'output_bytes', 'challenge_bytes', 'http_status'];
const STAGES = ['liveness', 'authentication', 'execution', 'connectivity'];
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v, min = 0) => Number.isSafeInteger(v) && v >= min;
const nonempty = (v) => typeof v === 'string' && v.trim().length > 0;
export function invalidRuntimeProbe(operation, body) {
  if (operation === 'runtime.health') {
    if (body.ok !== true) return 'health has no explicit liveness signal';
    if (body.result_schema === undefined) return null; // legacy descriptor
    if (body.result_schema !== 'agentsam.runtime.health.v1' || body.schema !== 'agentsam.runtime.v1'
      || body.implementation !== 'agentsamd' || body.role !== 'machine' || body.service !== 'agentsamd'
      || !['go','rust','python'].includes(body.language) || body.runtime !== body.language
      || !nonempty(body.target) || !integer(body.pid, 1)) return 'invalid health contract';
    return null;
  }
  if (operation !== 'runtime.verify') return null;
  if (body.ok !== true || (body.operation !== undefined && body.operation !== operation)) return 'verification envelope mismatch';
  const report = body.result ?? body;
  if (!isRecord(report) || !isRecord(report.execution) || typeof report.execution.ok !== 'boolean') return 'missing execution evidence';
  // Older daemons speak the untagged contract; do not reinterpret them as
  // versioned measurement evidence. Tagged reports must never downgrade.
  if (report.result_schema === undefined) return null;
  if (report.result_schema !== 'agentsam.runtime.verify.v1' || report.schema !== 'agentsam.runtime.v1'
    || !integer(report.pid, 1) || !isRecord(report.unavailable)
    || typeof report.ready_local !== 'boolean') return 'invalid verification contract';
  if (report.ppid === null ? !nonempty(report.unavailable.ppid)
    : !integer(report.ppid) || Object.hasOwn(report.unavailable, 'ppid')) return 'invalid parent PID observation';
  for (const name of STAGES) {
    const stage = report[name];
    if (!isRecord(stage) || typeof stage.ok !== 'boolean' || !nonempty(stage.state)
      || !integer(stage.observed_at_unix_ms, 1) || !isRecord(stage.unavailable)
      || (!stage.ok && !nonempty(stage.reason))) return 'invalid ' + name + ' stage';
    for (const key of MEASUREMENTS) {
      if (stage[key] === null) {
        if (!nonempty(stage.unavailable[key])) return 'missing reason for ' + name + '.' + key;
      } else if (!integer(stage[key], key === 'http_status' ? 100 : 0)
        || (key === 'http_status' && stage[key] > 599) || Object.hasOwn(stage.unavailable, key)) {
        return 'invalid ' + name + '.' + key;
      }
    }
  }
  const e = report.execution;
  if (report.ready_local !== e.ok || (e.ok && (!report.liveness.ok || !report.authentication.ok
    || e.state !== 'verified' || e.exit_code !== 0 || !integer(e.duration_ms)
    || !integer(e.output_bytes, 1) || !integer(e.challenge_bytes, 1)))) return 'contradictory execution evidence';
  if (report.connectivity.ok && (report.connectivity.state !== 'valid' || report.connectivity.http_status !== 200)) return 'contradictory connectivity evidence';
  return null;
}
