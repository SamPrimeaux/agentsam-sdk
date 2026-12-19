/**
 * Explicit success-signal checks for runtime adapter responses.
 *
 * Transport success (HTTP 200, a resolved tool call) is never an operation
 * success by itself. Every function here returns null when the body carries
 * an explicit success signal and a machine-readable reason otherwise.
 */

function hasErrorSignal(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.ok === true) return false;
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
  if (hasErrorSignal(data)) return 'the runtime returned an error payload without an explicit success signal';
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
  if (hasErrorSignal(data)) return 'the runtime returned an error payload without an explicit success signal';
  if (!hasExitSignal(data)) return 'the runtime returned no exit signal';
  return null;
}
