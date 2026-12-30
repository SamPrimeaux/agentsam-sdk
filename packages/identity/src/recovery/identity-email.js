/** Auth messages are rendered in memory; raw recovery codes must never enter a mail log or queue. */
function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function renderIdentityEmail({ kind, brand, name, code, from, to }) {
  const app = String(brand || 'Your account').replace(/[\r\n]/g, ' ').trim();
  const greeting = name ? `Hi ${String(name).replace(/[\r\n]/g, ' ')},` : 'Hello,';
  const copy = {
    password_reset: {
      subject: `Reset your ${app} password`,
      heading: 'Reset your password',
      intro: 'We received a request to reset the password for your account. Enter this one-time code on the password recovery screen.',
      detail: 'This code expires in 15 minutes. Never share it with anyone, including support.',
      footer: 'If you did not request a password reset, you can ignore this email. Your password has not changed.',
      needsCode: true,
    },
    password_reset_completed: {
      subject: `Your ${app} password was changed`,
      heading: 'Your password has been updated',
      intro: 'Your password recovery was completed successfully. You can now sign in with your new password.',
      detail: 'If you did not make this change, reset your password immediately using the official sign-in page and contact support.',
      footer: 'This is an automated security notification.',
    },
    signup_verification: {
      subject: `Verify your email for ${app}`,
      heading: 'Confirm your email address',
      intro: 'Enter this one-time code to verify that this email address belongs to you and continue setting up your account.',
      detail: 'This code expires in 15 minutes. Never share it with anyone.',
      footer: 'If you did not create an account, simply ignore this email.',
      needsCode: true,
    },
    security_alert: {
      subject: `Unusual sign-in activity on your ${app} account`,
      heading: 'Please review your account security',
      intro: 'We detected repeated unsuccessful attempts to sign in to your account.',
      detail: 'If this was you, sign in again after the temporary limit ends or use password recovery. If it was not you, review your account security through the official sign-in page.',
      footer: 'We will never ask for your password or verification code by email.',
    },
    welcome: {
      subject: `Welcome to ${app}`,
      heading: `Welcome to ${app}`,
      intro: 'Your email is verified. Your account is ready, and you can sign in using the credentials you set up.',
      detail: 'Start with your first project, connect the tools you use, and make your workspace your own.',
      footer: 'Need a hand? Reply to this email to reach our team.',
    },
  }[kind];
  if (!copy) throw new TypeError('unknown_identity_email_kind');
  if (copy.needsCode && !/^\d{6}$/.test(String(code))) throw new TypeError('invalid_identity_email_code');
  const codeText = copy.needsCode ? `\n\n${code}` : '';
  const codeHtml = copy.needsCode ? `<p style="margin:24px 0;padding:20px;background:#f1f5f9;border:1px solid #dbe3ec;border-radius:10px;text-align:center;color:#172033;font-size:32px;font-weight:700;letter-spacing:8px;">${escapeHtml(code)}</p>` : '';
  const text = `${greeting}\n\n${copy.intro}${codeText}\n\n${copy.detail}\n\n${copy.footer}\n\n— ${app}`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f3f5f8;font-family:Arial,sans-serif;color:#25334a;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:32px 12px;"><table role="presentation" width="100%" style="max-width:560px;background:#fff;border:1px solid #e0e6ee;border-radius:16px;" cellspacing="0" cellpadding="0"><tr><td style="padding:26px 32px;background:#152235;color:#fff;border-radius:16px 16px 0 0;font-size:16px;font-weight:700;">${escapeHtml(app)}</td></tr><tr><td style="padding:34px 32px;font-size:16px;line-height:1.65;"><h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;color:#152235;">${escapeHtml(copy.heading)}</h1><p>${escapeHtml(greeting)}</p><p>${escapeHtml(copy.intro)}</p>${codeHtml}<p>${escapeHtml(copy.detail)}</p><hr style="border:0;border-top:1px solid #e0e6ee;margin:28px 0;"><p style="font-size:13px;color:#526173;">${escapeHtml(copy.footer)}</p></td></tr></table><p style="font-size:12px;color:#526173;">${escapeHtml(app)} · Account security</p></td></tr></table></body></html>`;
  return { from, to, subject: copy.subject, html, text };
}
