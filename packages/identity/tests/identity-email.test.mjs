import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderIdentityEmail, listIdentityEmailTemplates, renderIdentityEmailTemplate, AGENTSAM_EMAIL_MARK } from '../src/recovery/identity-email.js';

test('every identity template has accessible text and HTML, escapes profile input, and only code messages include codes', () => {
  const kinds = listIdentityEmailTemplates();
  assert.equal(kinds.length, 17);
  for (const { kind, needsCode } of kinds) {
    const message = renderIdentityEmail({ kind, brand: 'AgentSam', name: '<script>alert(1)</script>', from: 'support@example.test', to: 'user@example.test', code: '123456' });
    assert.equal(message.from, 'support@example.test');
    assert.ok(message.subject && message.text && message.html);
    assert.ok(!message.html.includes('<script>'));
    assert.ok(message.html.includes('&lt;script&gt;'));
    assert.equal(message.text.includes('123456'), needsCode);
    assert.equal(message.html.includes('123456'), needsCode);
    assert.ok(message.html.includes(AGENTSAM_EMAIL_MARK));
    assert.ok(message.html.includes('#82BDCF'));
  }
  assert.throws(() => renderIdentityEmail({ kind: 'password_reset', code: 'invalid' }), /invalid_identity_email_code/);
  assert.throws(() => renderIdentityEmail({ kind: 'signup_verification', code: '{{verification_code}}' }), /invalid_identity_email_code/);
  assert.throws(() => renderIdentityEmail({ kind: 'toString' }), /unknown_identity_email_kind/);
});

test('invitations and devices use caller-authorized same-origin review links; never render arbitrary detail keys or secret codes', () => {
  const args = {
    kind: 'device_connection_requested', brand: 'AgentSam',
    details: { deviceName: '<img src=x onerror=alert(1)>', reference: 'evt_receipt', code: '999999', token: 'SECRET_TOKEN' },
    trustedOrigin: 'https://studio.example', actionUrl: 'https://studio.example/settings/connections',
  };
  const good = renderIdentityEmail(args);
  assert.match(good.html, /href="https:\/\/studio.example\/settings\/connections"/);
  assert.match(good.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(good.html, /999999|SECRET_TOKEN|<img src=x/);
  for (const url of ['https://evil.example/verify', 'javascript:alert(1)', 'http://studio.example/verify', 'https://user@studio.example/verify', 'https://studio.example/verify#secret']) {
    assert.doesNotMatch(renderIdentityEmail({ ...args, actionUrl: url }).html, /<a href=/);
  }
  assert.doesNotMatch(renderIdentityEmail({ ...args, trustedOrigin: undefined }).html, /<a href=/);
});

test('MFA notification does not send an email OTP or claim to authenticate', () => {
  const message = renderIdentityEmail({ kind: 'mfa_required', code: '123456' });
  assert.match(message.text, /not an authentication factor/);
  assert.doesNotMatch(message.text, /123456/);
});

test('generic R2 template compilation uses placeholders and non-deliverable preview links only', () => {
  for (const { kind, needsCode } of listIdentityEmailTemplates()) {
    const template = renderIdentityEmailTemplate(kind);
    assert.deepEqual(Object.keys(template), ['subject', 'html', 'text']);
    assert.match(template.text, /\{\{recipient_name\}\}/);
    assert.equal(template.text.includes('{{verification_code}}'), needsCode);
    assert.doesNotMatch(template.html, /@|123456/);
    assert.doesNotMatch(template.html, /href="https:\/\/(?!example\.invalid)/);
  }
  assert.match(renderIdentityEmail({ kind: 'onboarding_reminder', brand: 'AgentSam Local Studio' }).html, /agentsam-mark-on-dark/);
  assert.doesNotMatch(renderIdentityEmail({ kind: 'welcome', brand: 'Other app' }).html, /agentsam-mark-on-dark/);
});
