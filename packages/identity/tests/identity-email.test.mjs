import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderIdentityEmail } from '../src/recovery/identity-email.js';
test('auth email designs render accessible text and HTML and escape profile input', () => {
  for (const kind of ['password_reset','password_reset_completed','signup_verification','welcome','security_alert']) {
    const message = renderIdentityEmail({ kind, brand: 'AgentSam', name: '<script>alert(1)</script>', from: 'support@example.test', to: 'user@example.test', code: '123456' });
    assert.equal(message.from, 'support@example.test');
    assert.ok(message.subject && message.text && message.html);
    assert.ok(!message.html.includes('<script>'));
    assert.ok(message.html.includes('&lt;script&gt;'));
    assert.equal(message.text.includes('123456'), ['password_reset','signup_verification'].includes(kind));
  }
  assert.throws(() => renderIdentityEmail({ kind: 'password_reset', code: 'invalid' }), /invalid_identity_email_code/);
});
