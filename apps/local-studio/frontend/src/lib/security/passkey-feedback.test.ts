import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPasskeyFailure, canConfirmOnSurface, needsCredentialRecovery, securityErrorCode, SecurityConfirmationError } from './passkey-feedback.ts';

test('a signed in browser cannot confirm native-only credentials', () => {
  const keys = [{ kind: 'device', thumbprint: 'one' }];
  assert.equal(canConfirmOnSurface(keys, false, null), false);
  assert.equal(canConfirmOnSurface(keys, true, 'other'), false);
  assert.equal(canConfirmOnSurface(keys, true, 'one'), true);
  assert.equal(canConfirmOnSurface([...keys, { kind: 'webauthn', thumbprint: null }], false, null), true);
  assert.equal(canConfirmOnSurface([], false, null), true);
});

test('browser cancellation and unavailable passkey remain recoverable without inventing a cause', () => {
  const e = browserPasskeyFailure(new DOMException('no credentials', 'NotAllowedError'));
  assert.equal(needsCredentialRecovery(e), true);
  assert.match(e.message, /registered passkey.*already enrolled AgentSam.app/);
  assert.equal(needsCredentialRecovery(new SecurityConfirmationError('passkey_challenge_expired')), false);
  assert.equal(securityErrorCode({ error: { code: 'passkey_required' } }), 'passkey_required');
});
