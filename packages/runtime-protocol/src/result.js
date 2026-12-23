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

function hasExitSignal(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.ok === true) return true;
  if (Number.isInteger(data.exit_code)) return true;
  if (data.timed_out === true) return true;
  return false;
}

/**
 * Terminal-execution responses. An exit code, a timeout report, or an
 * explicit ok:true is required; a signal-less HTTP 200 is not a success.
 */
export function invalidExecResult(data) {
  if (data === null || data === undefined) return 'the runtime returned an empty body';
  if (typeof data !== 'object') return 'the runtime returned an unparseable body';
  if (hasErrorSignal(data)) return 'the runtime returned an error or explicit failure signal';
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
