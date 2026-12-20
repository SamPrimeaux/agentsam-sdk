import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AgentSamError,
  DaemonError,
  ERROR_REASON_POLICY,
  canonicalizeErrorReason,
  classifyDaemonFailure,
  daemonErrorReason,
  isErrorEnvelope,
  normalizeError,
  renderCliError,
} from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'protocol/errors/error-catalog.json'), 'utf8'));
const catalogReasons = new Set(catalog.reasons.map(row => row.name));

test('DaemonError is a canonical AgentSamError with preserved wire surface', () => {
  const error = new DaemonError('needs_full_disk_access', 424);
  assert.ok(error instanceof AgentSamError);
  assert.ok(error instanceof Error);
  // Pre-canonical consumer surface.
  assert.equal(error.name, 'DaemonError');
  assert.equal(error.code, 'needs_full_disk_access');
  assert.equal(error.message, 'needs_full_disk_access');
  assert.equal(error.status, 424);
  // Canonical surface owned by agentsam-errors.
  assert.ok(isErrorEnvelope(error.envelope));
  assert.equal(error.reason, 'imessage_full_disk_access_required');
  assert.equal(error.canonicalCode, 'PERMISSION_DENIED');
  assert.equal(error.envelope.code, 'PERMISSION_DENIED');
  assert.equal(error.envelope.http_status, 424);
  assert.equal(error.envelope.provider_code, 'needs_full_disk_access');
  assert.equal(error.severity, ERROR_REASON_POLICY.imessage_full_disk_access_required.severity);
  assert.equal(error.retryable, false);
  assert.equal(normalizeError(error), error.envelope);
});

test('daemon wire codes resolve to catalog reasons, unknown codes stay truthful', () => {
  const cases = {
    daemon_unreachable: 'daemon_unreachable',
    daemon_token_missing: 'daemon_token_missing',
    needs_full_disk_access: 'imessage_full_disk_access_required',
    needs_automation_permission: 'imessage_automation_permission_required',
    needs_automation: 'imessage_automation_permission_required',
    automation_denied: 'imessage_automation_permission_required',
    messages_not_configured: 'imessage_not_configured',
    unsupported_platform: 'imessage_unsupported_platform',
    handle_not_allowed: 'imessage_handle_not_allowed',
    invalid_handle: 'imessage_invalid_handle',
    invalid_text: 'imessage_invalid_text',
    self_handle_unknown: 'imessage_self_handle_unknown',
    imessage_error: 'daemon_request_failed',
    auth_required: 'auth_missing',
    invalid_json: 'input_invalid',
    not_found: 'target_not_found',
    http_500: 'daemon_request_failed',
    something_new_from_daemon: 'daemon_request_failed',
  };
  for (const [wire, reason] of Object.entries(cases)) {
    assert.equal(daemonErrorReason(wire), reason, wire);
    assert.ok(catalogReasons.has(reason), `${reason} must be registered in the canonical catalog`);
    assert.ok(ERROR_REASON_POLICY[reason], `${reason} must have a generated policy`);
  }
  // Catalog aliases resolve through the generic canonicalizer too.
  assert.equal(canonicalizeErrorReason('needs_full_disk_access'), 'imessage_full_disk_access_required');
  const unknown = new DaemonError('something_new_from_daemon', 500);
  assert.equal(unknown.code, 'something_new_from_daemon');
  assert.equal(unknown.envelope.provider_code, 'something_new_from_daemon');
  assert.equal(unknown.envelope.http_status, 500);
});

test('unreachable daemon is retryable, token-missing is not, status 0 means no response', () => {
  const down = new DaemonError('daemon_unreachable', 0);
  assert.equal(down.status, 0);
  assert.equal(down.envelope.http_status, null);
  assert.equal(down.canonicalCode, 'UNAVAILABLE');
  assert.equal(down.retryable, true);
  const token = new DaemonError('daemon_token_missing', 0);
  assert.equal(token.canonicalCode, 'UNAUTHENTICATED');
  assert.equal(token.retryable, false);
});

test('renderCliError renders daemon failures from the canonical envelope', () => {
  const text = renderCliError(new DaemonError('daemon_unreachable', 0));
  assert.match(text, /agentsamd.*unreachable/i);
  assert.match(text, /reason: daemon_unreachable/);
  const json = JSON.parse(renderCliError(new DaemonError('needs_automation_permission', 424), { json: true }));
  assert.equal(json.reason, 'imessage_automation_permission_required');
  assert.equal(json.code, 'PERMISSION_DENIED');
});

test('redaction applies to daemon error message and details', () => {
  const error = new DaemonError('daemon_request_failed', 500, {
    message: 'daemon said Bearer abcdefghijklmnopqrstuvwxyz',
    details: { api_key: 'sk-abcdefghijklmnopqrstuvwxyz', daemon_code: 'daemon_request_failed' },
  });
  assert.ok(!error.envelope.message.includes('abcdefghijklmnopqrstuvwxyz'));
  assert.equal(error.envelope.details.api_key, '[REDACTED]');
  const envelope = classifyDaemonFailure({ code: 'daemon_unreachable', status: 0 });
  assert.ok(isErrorEnvelope(envelope));
  assert.equal(envelope.reason, 'daemon_unreachable');
});
