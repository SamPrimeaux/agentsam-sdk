import assert from 'node:assert/strict';
import test from 'node:test';
import { ASRUST_KMS_CODE_REASON, ERROR_REASON_POLICY, GRPC_STATUS, classifyAsrustFailure, classifyFailure } from '../src/index.js';

test('every ASRust wire code maps to its catalog reason and canonical gRPC status', () => {
  assert.equal(Object.keys(ASRUST_KMS_CODE_REASON).length, 36);
  for (const [code, reason] of Object.entries(ASRUST_KMS_CODE_REASON)) {
    const policy = ERROR_REASON_POLICY[reason];
    const wire = { code: Number(code), custodyMode: 4, canonicalReason: reason, grpcStatus: GRPC_STATUS[policy.code] };
    const envelope = classifyFailure('asrust', wire);
    assert.equal(envelope.reason, reason);
    assert.equal(envelope.code, policy.code);
    assert.equal(envelope.grpc_status, GRPC_STATUS[policy.code]);
    assert.equal(envelope.retryable, false);
    assert.equal(envelope.retry.allowed, false);
    assert.equal(envelope.fallback.allowed, false);
  }
});

test('unknown, inconsistent, or fallback-enabled ASRust errors fail closed', () => {
  for (const patch of [{ code: 999 }, { canonicalReason: 'kms_key_destroyed' }, { grpcStatus: 31 },
    { fallbackPermitted: true }, { custodyMode: 999 }, { retry: { directive: 4, allowCachedDekRead: true } }]) {
    const e = classifyAsrustFailure({ code: 31, custodyMode: 4, ...patch });
    assert.equal(e.reason, 'kms_protocol_mismatch');
    assert.equal(e.retryable, false);
    assert.equal(e.fallback.allowed, false);
  }
});

test('upstream diagnostics and unverified tenant metadata are not exposed', () => {
  const secret = 'never-expose-this-fixture';
  const e = classifyAsrustFailure({ code: 32, custodyMode: 4, tenantId: secret, message: secret, upstream: { providerErrorClass: secret } });
  assert.equal(e.code, 'UNAUTHENTICATED');
  assert.equal(e.reason, 'kms_upstream_auth_failed');
  assert.ok(!JSON.stringify(e).includes(secret));
});

test('caller recovery overrides cannot permit KMS retry, fallback, or replanning', async () => {
  const { createErrorEnvelope, shouldRetry, planRecovery } = await import('../src/index.js');
  const e = createErrorEnvelope({
    reason: 'kms_upstream_timeout', retryable: true,
    retry: { allowed: true }, fallback: { allowed: true, target: 'software' },
    side_effect_state: 'confirmed_not_applied',
  });
  assert.equal(e.retryable, false);
  assert.equal(e.retry.allowed, false);
  assert.equal(e.fallback.allowed, false);
  assert.equal(shouldRetry({ ...e, retryable: true }), false);
  const plan = planRecovery({ ...e, retryable: true }, { fallback_allowed: true, replan_allowed: true, max_attempts: 7 });
  assert.equal(plan.disposition, 'abort');
  assert.equal(plan.fallback, null);
});
