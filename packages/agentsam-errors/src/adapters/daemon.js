import { AgentSamError } from '../error.js';
import { createErrorEnvelope } from '../envelope.js';
import { ERROR_REASON, ERROR_REASON_ALIASES, ERROR_REASON_POLICY } from '../vocabulary.js';

/**
 * Canonical owner for agentsamd daemon failures.
 *
 * The daemon speaks short wire codes (`daemon_unreachable`,
 * `needs_full_disk_access`, ...). Those codes are evidence, not a taxonomy:
 * classification, severity, retry, redaction and rendering all come from
 * @inneranimalmedia/agentsam-errors. Wire codes map to catalog reasons
 * (directly, or through catalog aliases); anything unrecognized becomes
 * `daemon_request_failed` with the raw code preserved as provider_code.
 */

// Wire codes whose canonical reason already exists under a generic name.
const WIRE_CODE_REASONS = Object.freeze({
  auth_required: ERROR_REASON.AUTH_MISSING,
  invalid_json: ERROR_REASON.INPUT_INVALID,
  not_found: ERROR_REASON.TARGET_NOT_FOUND,
});

const MESSAGES = Object.freeze({
  daemon_unreachable: 'The local AgentSam daemon (agentsamd) is unreachable.',
  daemon_token_missing: 'The local AgentSam daemon token is missing.',
  daemon_request_failed: 'The local AgentSam daemon request failed.',
  imessage_full_disk_access_required: 'iMessage needs Full Disk Access on this Mac.',
  imessage_automation_permission_required: 'iMessage needs Automation permission on this Mac.',
  imessage_not_configured: 'iMessage is not configured on this Mac.',
  imessage_unsupported_platform: 'iMessage is not supported on this platform.',
  imessage_handle_not_allowed: 'That iMessage handle is not on the daemon allowlist.',
  imessage_invalid_handle: 'That iMessage handle is invalid.',
  imessage_invalid_text: 'That iMessage text is invalid.',
  imessage_self_handle_unknown: 'The daemon does not know its own iMessage handle yet.',
  auth_missing: 'The local AgentSam daemon requires authentication.',
  input_invalid: 'The local AgentSam daemon rejected the request as invalid.',
  target_not_found: 'The local AgentSam daemon route was not found.',
});

export function daemonErrorReason(daemonCode) {
  const code = String(daemonCode || '').trim();
  if (ERROR_REASON_POLICY[code]) return code;
  return ERROR_REASON_ALIASES[code] || WIRE_CODE_REASONS[code] || ERROR_REASON.DAEMON_REQUEST_FAILED;
}

export function classifyDaemonFailure(evidence = {}, context = {}) {
  const daemonCode = String(evidence.code || evidence.daemon_code || 'daemon_request_failed');
  const reason = context.reason || daemonErrorReason(daemonCode);
  const status = Number(evidence.status ?? evidence.http_status ?? 0) || 0;
  return createErrorEnvelope({
    reason,
    message: context.message || evidence.message || MESSAGES[reason] || MESSAGES.daemon_request_failed,
    // 0 means "no HTTP response" on the wire; the envelope stores null then.
    http_status: status,
    source: { kind: 'runtime', name: 'agentsamd', service: context.service || 'imessage' },
    adapter: 'daemon',
    transport: 'http',
    feature: context.feature || 'communications.imessage.daemon',
    provider: 'agentsamd',
    provider_code: daemonCode,
    native: { code: daemonCode, exception_type: 'DaemonError' },
    details: evidence.details || { daemon_code: daemonCode },
    remediation: context.remediation || undefined,
  });
}

/**
 * Thin compatibility adapter over the canonical AgentSamError.
 *
 * Preserved public surface (pre-canonical consumers): `name`, `code` and
 * `message` carry the daemon wire code, `status` carries the HTTP status
 * (0 when no response arrived). Canonical surface: `envelope`, `reason`,
 * `canonicalCode`, `severity`, `retryable`, `fingerprint`, and rendering via
 * renderCliError/normalizeError. `code` intentionally stays the wire code;
 * the canonical broad code lives at `envelope.code` / `canonicalCode`.
 */
export class DaemonError extends AgentSamError {
  constructor(code, status = 0, options = {}) {
    const daemonCode = String(code || 'daemon_request_failed');
    super(classifyDaemonFailure(
      { code: daemonCode, status, message: options.message, details: options.details },
      options,
    ), options.cause ? { cause: options.cause } : {});
    this.name = 'DaemonError';
    this.message = daemonCode;
    this.code = daemonCode;
    this.daemonCode = daemonCode;
    this.canonicalCode = this.envelope.code;
    this.status = Number(status) || 0;
  }
}
