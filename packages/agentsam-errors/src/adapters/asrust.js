import { createErrorEnvelope } from '../envelope.js';
import { ASRUST_KMS_CODE_REASON, ERROR_REASON_POLICY, GRPC_STATUS } from '../vocabulary.js';

// A projection of decoded ASRust protobuf KmsError, NOT a second error catalog.
// Raw upstream messages/handles/tenant metadata are intentionally not copied.
export function classifyAsrustFailure(evidence = {}, context = {}) {
  const wireCode = evidence?.code;
  const mappedReason = Number.isInteger(wireCode) ? ASRUST_KMS_CODE_REASON[wireCode] : undefined;
  const wireReason = evidence?.canonicalReason ?? evidence?.canonical_reason;
  const wireStatus = evidence?.grpcStatus ?? evidence?.grpc_status;
  const fallback = evidence?.fallbackPermitted ?? evidence?.fallback_permitted;
  const mode = evidence?.custodyMode ?? evidence?.custody_mode;
  const directive = evidence?.retry?.directive ?? 1;
  const cache = evidence?.retry?.allowCachedDekRead ?? evidence?.retry?.allow_cached_dek_read;
  const invalid = !mappedReason ||
    (wireReason && wireReason !== mappedReason) ||
    (wireStatus != null && wireStatus !== GRPC_STATUS[ERROR_REASON_POLICY[mappedReason].code]) ||
    fallback === true || cache === true ||
    !Number.isInteger(mode) || mode < 0 || mode > 7 ||
    !Number.isInteger(directive) || directive < 0 || directive > 5;
  const reason = invalid ? 'kms_protocol_mismatch' : mappedReason;
  return createErrorEnvelope({
    reason,
    message: invalid ? 'ASRust returned an invalid or inconsistent cryptographic error.' :
      'ASRust operation failed: ' + reason.slice(4).replaceAll('_', ' ') + '.',
    source: { kind: 'agentsam', name: 'asrust', service: 'kms' },
    feature: 'kms',
    transport: context.transport || 'grpc',
    protocol: 'agentsam.asrust.errors.v1',
    request_id: context.request_id || null,
    retryable: false,
    retry: { allowed: false, strategy: 'none', max_attempts: 0 },
    fallback: { allowed: false, preserve_semantics: true },
    // A deadline or failed audit can leave a mutation's outcome uncertain.
    side_effect_state: 'unknown',
    details: { asrust: {
      wire_code: Number.isInteger(wireCode) && wireCode >= 0 && wireCode <= 2147483647 ? wireCode : 0,
      custody_mode: Number.isInteger(mode) && mode >= 0 && mode <= 7 ? mode : 0,
      retry_directive: invalid ? 1 : directive,
      fail_closed: true,
    } },
  });
}
