/** Provider adapters never own OAuth flows or sender authorization. Host injects those. */
function validEmail(message) {
  const to = Array.isArray(message?.to) ? message.to : message?.to ? [message.to] : [];
  const cc = Array.isArray(message?.cc) ? message.cc : message?.cc ? [message.cc] : [];
  const bcc = Array.isArray(message?.bcc) ? message.bcc : message?.bcc ? [message.bcc] : [];
  return Boolean(
    message && message.from && to.concat(cc,bcc).length > 0 &&
    to.concat(cc,bcc).length <= 50 && message.subject &&
    (message.html || message.text),
  );
}
function providerResult(result) {
  if (result?.ok === false) return { ok: false, code: result.code || 'provider_rejected', retryable: result.retryable === true };
  const id = result?.id || result?.messageId || null;
  return id ? { ok: true, id: String(id), ...(result?.threadId ? { threadId: String(result.threadId) } : {}) } :
    { ok: false, code: 'provider_delivery_unconfirmed', retryable: false };
}
function resendAttachment(attachment) {
  return {
    filename: attachment.filename,
    content: attachment.content,
    ...(attachment.contentType || attachment.type ? { content_type: attachment.contentType || attachment.type } : {}),
  };
}
function cloudflareAttachment(attachment) {
  return {
    filename: attachment.filename,
    content: attachment.content,
    type: attachment.contentType || attachment.type || 'application/octet-stream',
    disposition: attachment.disposition || (attachment.inline ? 'inline' : 'attachment'),
    ...(attachment.contentId || attachment.cid ? { contentId: attachment.contentId || attachment.cid } : {}),
  };
}

/**
 * Host supplies per-account key and configured fetch. No env or account IDs in SDK.
 * Resend sends only through a host-authorized, verified sender.
 */
export function createResendEmailAdapter({ getApiKey, fetchImpl = fetch } = {}) {
  if (typeof getApiKey !== 'function' || typeof fetchImpl !== 'function') {
    throw new TypeError('resend_requires_key_resolver_and_fetch');
  }
  return Object.freeze({
    id: 'resend', channel: 'email',
    async send({ message, context, meta }) {
      if (!validEmail(message)) throw new TypeError('invalid_email_message');
      const key = await getApiKey({ context });
      if (!key) return { ok: false, code: 'provider_not_connected', retryable: false };
      const payload = {
        from: message.from, to: message.to, subject: message.subject,
        ...(message.cc?.length ? { cc: message.cc } : {}),
        ...(message.bcc?.length ? { bcc: message.bcc } : {}),
        ...(message.html ? { html: message.html } : {}),
        ...(message.text ? { text: message.text } : {}),
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        ...(message.headers && Object.keys(message.headers).length ? { headers: message.headers } : {}),
        ...(message.attachments?.length ? { attachments: message.attachments.map(resendAttachment) } : {}),
      };
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + key,
          'content-type': 'application/json',
          ...(meta?.sourceId ? { 'Idempotency-Key': 'agentsam-email/' + String(context?.accountId || 'account') + '/' + String(meta.sourceId) } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        return { ok: false, code: 'provider_http_' + response.status,
          retryable: response.status === 408 || response.status === 429 || response.status >= 500 };
      }
      const result = await response.json().catch(() => null);
      return providerResult(result);
    },
  });
}

/**
 * Cloudflare Email Service adapter. The host injects the Worker send_email binding;
 * provider setup, account selection and verified-sender authorization stay in the host.
 */
export function createCloudflareEmailAdapter({ sendEmail } = {}) {
  if (typeof sendEmail !== 'function') throw new TypeError('cloudflare_email_send_callback_required');
  return Object.freeze({
    id: 'cloudflare-email', channel: 'email',
    async send({ message, context, meta }) {
      if (!validEmail(message)) throw new TypeError('invalid_email_message');
      const payload = {
        from: message.from,
        to: message.to,
        subject: message.subject,
        ...(message.cc?.length ? { cc: message.cc } : {}),
        ...(message.bcc?.length ? { bcc: message.bcc } : {}),
        ...(message.html ? { html: message.html } : {}),
        ...(message.text ? { text: message.text } : {}),
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.headers && Object.keys(message.headers).length ? { headers: message.headers } : {}),
        ...(message.attachments?.length ? { attachments: message.attachments.map(cloudflareAttachment) } : {}),
      };
      return providerResult(await sendEmail({ message: payload, context, purpose: meta?.purpose || null }));
    },
  });
}

/**
 * Gmail MCP adapter for a host-authorized connector. The host provides a send
 * callback bound to a specific authenticated Gmail connection. This SDK does
 * not acquire tokens, invoke arbitrary MCP tools, or simulate a connected account.
 */
export function createGmailMcpEmailAdapter({ sendMessage } = {}) {
  if (typeof sendMessage !== 'function') throw new TypeError('gmail_mcp_send_callback_required');
  return Object.freeze({
    id: 'gmail-mcp', channel: 'email',
    async send({ message, context, meta }) {
      if (!validEmail(message)) throw new TypeError('invalid_email_message');
      const result = await sendMessage({ context, message, purpose: meta?.purpose || null });
      return providerResult(result);
    },
  });
}

/**
 * Platform-owned email transport. The host resolves the recipient from the
 * authenticated session and delegates delivery to its trusted platform Worker.
 * No Resend key, sender, recipient, or provider URL is exposed to this adapter.
 */
export function createPlatformEmailAdapter({ sendMessage } = {}) {
  if (typeof sendMessage !== 'function') throw new TypeError('platform_email_send_callback_required');
  return Object.freeze({
    id: 'inneranimalmedia-platform', channel: 'email',
    async send({ message, context, meta } = {}) {
      const subject = String(message?.subject || '').trim();
      const text = typeof message?.text === 'string' ? message.text.trim() : '';
      const html = typeof message?.html === 'string' ? message.html.trim() : '';
      if (!subject || (!text && !html)) throw new TypeError('invalid_email_message');
      if (message?.to != null || message?.from != null || message?.replyTo != null) {
        throw new TypeError('platform_email_recipient_is_session_scoped');
      }
      return providerResult(await sendMessage({
        message: { subject, text, html },
        context,
        purpose: meta?.purpose || null,
      }));
    },
  });
}

/** SMTP, SES, Postmark, Graph, custom MCP, etc. use this same adapter contract. */
export function createCallbackEmailAdapter({ id, send } = {}) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-_]{1,63}$/i.test(id) ||
      typeof send !== 'function' || ['resend', 'gmail-mcp', 'cloudflare-email'].includes(id)) {
    throw new TypeError('invalid_custom_email_adapter');
  }
  return Object.freeze({
    id, channel: 'email',
    async send({ message, context, meta }) {
      if (!validEmail(message)) throw new TypeError('invalid_email_message');
      return providerResult(await send({ message, context, meta }));
    },
  });
}
