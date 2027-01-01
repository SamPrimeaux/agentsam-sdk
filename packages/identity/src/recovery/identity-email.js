/** Transactional identity messages are rendered in memory, not from executable R2 code.
 * Never put live codes, recipients, or rendered messages in Canvas, R2 or mail logs. */
export const IDENTITY_EMAIL_TEMPLATE_VERSION = '1.1.0';
export const AGENTSAM_EMAIL_MARK = 'https://agentsam.inneranimalmedia.com/brand/agentsam-mark-on-dark.svg';
export const AGENTSAM_EMAIL_ACCENT = '#82BDCF';

const REQUEST_FIELDS = ['user', 'occurredAt', 'ipAddress', 'userAgent'];
const BACKUP_CODES = {
  body: 'Backup codes let you get back into your account if you lose access to your email or password. Each code works once. Keep them somewhere safe and separate from your password.',
  link: 'Download and store your backup codes',
};
const TWO_FACTOR = (app) => ({
  title: 'Email two-factor authentication is on',
  body: `Each time you sign in to ${app} with your password, we’ll send a one-time code to your verified email address. Enter that code in addition to your password to complete sign-in.`,
});

const copyFor = (app) => ({
  password_reset: {
    subject: `Reset your ${app} password`, heading: 'Reset your password', label: 'Account recovery',
    intro: 'We received a request to reset your password. Enter the one-time code on the password recovery screen.',
    detail: 'This code expires in 15 minutes. Never share it with anyone, including support.',
    footer: 'If you did not request this, ignore this email. Your password has not changed.', needsCode: true,
  },
  password_reset_completed: {
    subject: `Your ${app} password was changed`, heading: 'Your password has been updated', label: 'Security notification',
    intro: 'Your password recovery was completed successfully. You can now sign in with your new password.',
    detail: 'If you did not make this change, reset your password through the official sign-in page and contact support.',
    footer: 'This is an automated security notification.',
  },
  signup_verification: {
    subject: `Verify your email for ${app}`, heading: 'Verify your email address', label: 'Account verification',
    intro: 'Confirm that this email address belongs to you. Enter the one-time code on your account verification screen.',
    detail: 'This code expires in 15 minutes. Never share it with anyone.',
    footer: 'If you did not request an account, ignore this email.', needsCode: true,
    fields: REQUEST_FIELDS, detailsTitle: 'Request details',
  },
  email_verification_completed: {
    subject: `[Confirmation] Your ${app} email address is verified`, heading: 'Email address verified', label: 'Verification complete',
    intro: `You successfully verified the email address associated with your ${app} account. You now have full access to your dashboard.`,
    detail: 'You can turn on two-factor authentication, invite your team and review signed-in devices from your account settings at any time.',
    sections: [{ title: 'Protect your account', ...BACKUP_CODES }],
    footer: 'If you did not verify this address, review your account security immediately.', fields: REQUEST_FIELDS,
    detailsTitle: 'Verification details', action: 'Go to the dashboard', success: true,
  },
  two_factor_code: {
    subject: `Your ${app} verification code`, heading: 'Confirm it’s you', label: 'Two-factor authentication',
    intro: 'Enter this one-time code to continue.',
    detail: 'This code expires in 10 minutes. Never share it with anyone, including support.',
    footer: 'If you did not try to sign in, change your password now. Someone may know it.', needsCode: true,
    fields: REQUEST_FIELDS, detailsTitle: 'Request details',
  },
  account_invitation: {
    subject: `You have an invitation to ${app}`, heading: 'You’re invited to join an account', label: 'Account invitation',
    intro: 'A team has invited you to collaborate. Sign in with the invited email address and review the account, team and proposed role before accepting.',
    detail: 'You can accept or decline the invitation from the authenticated invitation screen. Access is granted only after the invitation is validated and accepted.',
    footer: 'If you were not expecting this invitation, you can ignore it.', fields: ['accountName', 'teamName', 'role', 'email', 'expiresAt'], detailsTitle: 'Invitation details',
    action: 'Review invitation',
  },
  membership_accepted: {
    subject: `Your ${app} membership is active`, heading: 'You’re now a member', label: 'Membership confirmed',
    intro: 'Your invitation has been accepted and your membership is active.',
    detail: 'Your account and team permissions determine what you can access. Switch accounts to see your new workspace.',
    footer: 'If you did not accept this invitation, contact the account administrator.', fields: ['user', 'accountName', 'teamName', 'role', 'occurredAt', 'ipAddress', 'userAgent'], detailsTitle: 'Membership details',
    action: `Open ${app}`, success: true,
  },
  mfa_required: {
    subject: `Additional verification requested for ${app}`, heading: 'Confirm your sign-in', label: 'Multi-factor authentication',
    intro: 'A sign-in requires additional verification. Return to the sign-in screen and use your registered passkey, security key or authenticator, as prompted.',
    detail: 'This email is a security notice, not an authentication factor. Never approve a request you did not initiate.',
    footer: 'If the request was not yours, review your account security.', fields: ['deviceName', 'occurredAt', 'reference'],
  },
  mfa_enabled: {
    subject: `[Confirmation] Two-factor authentication enabled for ${app}`, heading: 'Your account is better protected', label: 'Security confirmation',
    intro: 'Two-factor authentication by email is now enabled for your account.',
    detail: 'You can change your two-factor authentication preferences any time from your account security settings.',
    sections: [TWO_FACTOR(app), { title: 'Download your backup codes', ...BACKUP_CODES }],
    footer: 'If you did not enable this, review account security immediately.', fields: REQUEST_FIELDS,
    detailsTitle: 'Verification details', action: 'Go to the dashboard', success: true,
  },
  mfa_disabled: {
    subject: `Two-factor authentication turned off for ${app}`, heading: 'Two-factor authentication is off', label: 'Security notification',
    intro: 'Email two-factor authentication was turned off for your account. Password sign-ins no longer ask for a code.',
    detail: 'We recommend turning it back on from your account security settings.',
    footer: 'If you did not make this change, reset your password immediately.', fields: REQUEST_FIELDS,
    detailsTitle: 'Change details', action: 'Go to the dashboard',
  },
  device_connection_requested: {
    subject: `Review a device connection for ${app}`, heading: 'A device wants to connect', label: 'Device verification',
    intro: 'A device enrollment was requested for your account. Open your account on a trusted device and compare the pairing details before approving.',
    detail: 'Only approve a device you recognize. This message does not pair a device or authorize terminal access.',
    footer: 'If you did not initiate pairing, decline the request in your account.', fields: ['deviceName', 'platform', 'accountName', 'expiresAt', 'reference'],
    action: 'Review device connection',
  },
  device_connected: {
    subject: `Device connection verified for ${app}`, heading: 'Device connection verified', label: 'Device confirmation',
    intro: 'The device completed enrollment and passed its connection verification.',
    detail: 'Device access is limited by the account’s membership and runtime policies. You can review or revoke the connection at any time.',
    footer: 'If you do not recognize this device, revoke its access.', fields: ['deviceName', 'platform', 'accountName', 'occurredAt', 'reference'],
    action: 'Manage devices', success: true,
  },
  email_verification_reminder: {
    subject: `Finish verifying your email for ${app}`, heading: 'Your email verification is waiting', label: 'Setup reminder',
    intro: 'You opted in to setup reminders and there is still one step waiting for you: verifying your email address.',
    detail: 'Sign in and request a fresh verification code on the verification screen. This email contains no code or approval token.',
    footer: 'You can turn off setup reminders on the account setup page. If you did not request an account, ignore this message.',
    action: 'Review account setup',
  },
  onboarding_reminder: {
    subject: `Continue your ${app} setup`, heading: 'Pick up where you left off', label: 'Setup reminder',
    intro: 'You opted in to setup reminders. Your required account setup is not finished yet.',
    detail: 'Return to your account to review the next step. Completed steps are saved, so you do not need to start again.',
    footer: 'You can turn off setup reminders on the account setup page.',
    action: 'Review account setup',
  },
  onboarding_completed: {
    subject: `Your ${app} setup is complete`, heading: 'You’re ready to get to work', label: 'Setup complete',
    intro: 'Your required account setup steps are complete.',
    detail: 'You can continue with your projects, manage your preferences and connect additional tools or devices when you need them.',
    footer: 'Optional integrations can be changed later in Settings.', fields: ['accountName', 'occurredAt', 'reference'],
    action: `Open ${app}`, success: true,
  },
  security_alert: {
    subject: `Unusual sign-in activity on your ${app} account`, heading: 'Please review your account security', label: 'Security notification',
    intro: 'We detected repeated unsuccessful attempts to sign in to your account.',
    detail: 'If this was you, sign in again after the temporary limit ends or use password recovery. If not, review account security through the official sign-in page.',
    footer: 'We will never ask for your password or verification code by email.',
  },
  welcome: {
    subject: `Welcome to ${app}`, heading: `Welcome to ${app}`, label: 'Welcome',
    intro: 'Your email is verified. Your account is ready, and you can sign in using the credentials you set up.',
    detail: 'Start with your first project, connect the tools you use, and make your workspace your own.',
    footer: 'Need a hand? Visit the account support area.',
  },
});

const fieldLabels = Object.freeze({
  user: 'User', ipAddress: 'IP address', userAgent: 'User agent',
  email: 'Email address', accountName: 'Account', teamName: 'Team', role: 'Proposed or assigned role',
  deviceName: 'Device', platform: 'Platform', method: 'Verification method',
  occurredAt: 'Time (UTC)', expiresAt: 'Expires (UTC)', reference: 'Event reference',
});
const escapeHtml = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 300);
const appName = (brand) => clean(brand) || 'Your account';

function trustedActionUrl(value, trustedOrigin) {
  if (!value || !trustedOrigin) return null;
  try {
    const url = new URL(value);
    const origin = new URL(trustedOrigin);
    if (url.protocol !== 'https:' || origin.protocol !== 'https:' || url.origin !== origin.origin ||
      url.username || url.password || url.hash || origin.username || origin.password) return null;
    return url.href;
  } catch { return null; }
}

export function listIdentityEmailTemplates(brand = 'AgentSam') {
  return Object.entries(copyFor(appName(brand))).map(([kind, copy]) => ({
    kind, subject: copy.subject, heading: copy.heading, needsCode: !!copy.needsCode,
    fields: [...(copy.fields || [])], action: copy.action || null,
  }));
}

function render({ kind, brand, name, code, from, to, details = {}, actionUrl, securityUrl, trustedOrigin }, preview = false) {
  const app = appName(brand);
  const catalog = copyFor(app);
  if (!Object.hasOwn(catalog, kind)) throw new TypeError('unknown_identity_email_kind');
  const copy = catalog[kind];
  if (copy.needsCode && !preview && !/^\d{6}$/.test(String(code))) throw new TypeError('invalid_identity_email_code');
  const greeting = clean(name) ? `Hi ${clean(name)},` : 'Hello,';
  const rows = (copy.fields || []).filter(key => Object.hasOwn(details, key) && clean(details[key]))
    .map(key => [fieldLabels[key], clean(details[key])]);
  const action = copy.action && trustedActionUrl(actionUrl, trustedOrigin);
  const security = trustedActionUrl(securityUrl, trustedOrigin);
  const sections = copy.sections || [];
  const sectionsText = sections.map((part) => [part.title, part.body, part.link && security ? `${part.link}: ${security}` : ''].filter(Boolean).join('\n'));
  const sectionsHtml = sections.map((part) => `<h2 style="margin:26px 0 8px;font-size:17px;color:#132b38;">${escapeHtml(part.title)}</h2><p style="margin:0;">${part.link && security ? `<a href="${escapeHtml(security)}" style="color:#1f6f8b;font-weight:bold;">${escapeHtml(part.link)}</a>. ` : ''}${escapeHtml(part.body)}</p>`).join('');
  const codeValue = preview ? '{{verification_code}}' : String(code ?? '');
  const codeText = copy.needsCode ? `\n\nVerification code: ${codeValue}` : '';
  const codeHtml = copy.needsCode ? `<div style="margin:24px 0;padding:21px 14px;background:#e8f3f6;border:1px solid #b4d6e0;border-radius:12px;text-align:center;color:#142e3b;"><p style="margin:0 0 8px;font-size:12px;font-weight:bold;text-transform:uppercase;letter-spacing:1.3px;">One-time verification code</p><p style="margin:0;font-size:${preview ? '16px' : '32px'};line-height:1.4;font-family:monospace;font-weight:bold;letter-spacing:${preview ? '0' : '5px'};overflow-wrap:anywhere;">${escapeHtml(codeValue)}</p></div>` : '';
  const detailsHtml = rows.length ? `<h2 style="margin:28px 0 10px;font-size:16px;color:#132b38;">${escapeHtml(copy.detailsTitle || 'Details')}</h2><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #dce5e9;border-radius:10px;background:#f6f9fa;">${rows.map(([label, value]) => `<tr><td style="padding:11px 14px;border-bottom:1px solid #e4ecef;font-size:13px;color:#526573;vertical-align:top;width:38%;">${escapeHtml(label)}</td><td style="padding:11px 14px;border-bottom:1px solid #e4ecef;font-size:14px;color:#192f3c;overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(value)}</td></tr>`).join('')}</table>` : '';
  const actionHtml = action ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0;"><tr><td bgcolor="#82BDCF" style="border-radius:8px;"><a href="${escapeHtml(action)}" style="display:inline-block;padding:14px 22px;color:#102635;font-size:15px;font-weight:bold;text-decoration:none;">${escapeHtml(copy.action)}</a></td></tr></table>` : '';
  const logo = ['agentsam', 'agentsam local studio'].includes(app.toLowerCase()) ? `<img src="${AGENTSAM_EMAIL_MARK}" width="38" height="27" alt="" style="display:inline-block;vertical-align:middle;margin-right:10px;width:38px;height:27px;border:0;">` : '';
  const text = [greeting, copy.intro + codeText, copy.detail, ...sectionsText, action ? `${copy.action}: ${action}` : '', rows.length ? `${copy.detailsTitle || 'Details'}:\n` + rows.map(([k,v]) => `${k}: ${v}`).join('\n') : '', copy.footer, `— ${app}`].filter(Boolean).join('\n\n');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(copy.subject)}</title></head><body style="margin:0;background:#edf2f4;font-family:Arial,Helvetica,sans-serif;color:#213643;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#edf2f4"><tr><td align="center" style="padding:24px 12px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;border:1px solid #dce6ea;border-radius:14px;background:#ffffff;overflow:hidden;"><tr><td bgcolor="#112632" style="padding:23px 25px;border-radius:13px 13px 0 0;border-bottom:4px solid #82BDCF;color:#ffffff;font-size:22px;font-weight:bold;letter-spacing:-.5px;">${logo}<span style="vertical-align:middle;">${escapeHtml(app)}</span></td></tr><tr><td style="padding:29px 25px 30px;font-size:16px;line-height:1.65;"><p style="margin:0 0 12px;color:#315b6c;font-size:12px;font-weight:bold;text-transform:uppercase;letter-spacing:1.2px;">${escapeHtml(copy.label)}</p><h1 style="margin:0 0 19px;font-size:28px;line-height:1.2;color:#142e3b;letter-spacing:-.6px;">${escapeHtml(copy.heading)}</h1><p style="margin:0 0 12px;">${escapeHtml(greeting)}</p><p style="margin:0 0 18px;">${escapeHtml(copy.intro)}</p>${codeHtml}<p style="margin:0;">${escapeHtml(copy.detail)}</p>${sectionsHtml}${actionHtml}${detailsHtml}<hr style="margin:28px 0 18px;border:0;border-top:1px solid #dce5e9;"><p style="margin:0;font-size:13px;line-height:1.6;color:#4c6170;">${escapeHtml(copy.footer)}</p></td></tr></table><p style="margin:18px 0 0;font-size:12px;color:#4c6170;">${escapeHtml(app)} &middot; Account security</p></td></tr></table></body></html>`;
  return { from, to, subject: copy.subject, html, text };
}

export function renderIdentityEmail(input) {
  return render(input);
}

/** Only this export makes non-deliverable, generic preview content. */
export function renderIdentityEmailTemplate(kind) {
  const details = Object.fromEntries(Object.keys(fieldLabels).map(k => [k, '{{' + k + '}}']));
  const result = render({ kind, brand: 'AgentSam', name: '{{recipient_name}}', details,
    actionUrl: 'https://example.invalid/verification-preview', securityUrl: 'https://example.invalid/security-preview', trustedOrigin: 'https://example.invalid' }, true);
  return { subject: result.subject, html: result.html, text: result.text };
}
