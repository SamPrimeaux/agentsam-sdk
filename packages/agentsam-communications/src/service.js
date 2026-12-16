/**
 * Portable communications runtime. No credential storage, owner identity,
 * platform-wide defaults, or provider-specific behavior belongs here.
 */
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_RECIPIENTS = 50;
const MAX_ATTACHMENTS = 32;
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;

function required(value, code) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(code);
  return value.trim();
}

function recipientAddresses(value, { required: isRequired = false } = {}) {
  if (value == null || value === '' || (Array.isArray(value) && value.length === 0)) {
    if (isRequired) throw new TypeError('invalid_email_recipients');
    return [];
  }
  const addresses = Array.isArray(value) ? value : [value];
  if (!addresses.length || addresses.some(item => typeof item !== 'string' || !EMAIL.test(item.trim()))) {
    throw new TypeError('invalid_email_recipients');
  }
  return addresses.map(item => item.trim());
}

function normalizeHeaders(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('invalid_email_headers');
  const entries = Object.entries(value);
  if (entries.length > 20) throw new TypeError('too_many_email_headers');
  const output = {};
  let totalBytes = 0;
  const blocked = new Set(['from','to','cc','bcc','subject','content-type','content-length','host','mime-version']);
  for (const [rawName, rawValue] of entries) {
    const name = String(rawName).trim();
    const headerValue = String(rawValue ?? '').trim();
    if (!/^[!#$%&'*+.^_\u0060|~0-9A-Za-z-]{1,100}$/.test(name) || blocked.has(name.toLowerCase())) {
      throw new TypeError('invalid_email_header_name');
    }
    if (!headerValue || /[\r\n]/.test(headerValue) || headerValue.length > 2048) {
      throw new TypeError('invalid_email_header_value');
    }
    totalBytes += new TextEncoder().encode(name + headerValue).byteLength;
    output[name] = headerValue;
  }
  if (totalBytes > 16 * 1024) throw new TypeError('email_headers_too_large');
  return output;
}

function normalizeAttachments(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) throw new TypeError('invalid_email_attachments');
  let totalBytes = 0;
  return value.map(item => {
    const filename = required(item?.filename,'attachment_filename_required');
    if (filename.length > 255 || /[\\/\r\n]/.test(filename) || filename === '.' || filename === '..') {
      throw new TypeError('invalid_attachment_filename');
    }
    const content = item?.content;
    if (!(typeof content === 'string' || content instanceof ArrayBuffer || ArrayBuffer.isView(content))) {
      throw new TypeError('attachment_content_required');
    }
    if (typeof content === 'string' && !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) {
      throw new TypeError('attachment_content_must_be_base64');
    }
    const size = typeof content === 'string'
      ? Math.floor(content.length * 3 / 4)
      : content.byteLength;
    totalBytes += size;
    if (totalBytes > MAX_MESSAGE_BYTES) throw new TypeError('email_attachments_too_large');
    const contentType = String(item.contentType || item.type || 'application/octet-stream').trim();
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(contentType)) throw new TypeError('invalid_attachment_content_type');
    const disposition = item.disposition || (item.inline ? 'inline' : 'attachment');
    if (!['inline','attachment'].includes(disposition)) throw new TypeError('invalid_attachment_disposition');
    const contentId = item.contentId || item.cid || null;
    if (contentId && (typeof contentId !== 'string' || contentId.length > 255 || /[\r\n<>]/.test(contentId))) {
      throw new TypeError('invalid_attachment_content_id');
    }
    return {
      filename,content,contentType,disposition,
      ...(contentId ? {contentId} : {}),
    };
  });
}

function normalizeResult(result, id) {
  if (!result || result.ok !== true || typeof result.id !== 'string' || !result.id.trim()) {
    return { ok: false, code: result?.code || 'provider_delivery_unconfirmed',
      retryable: result?.retryable === true, provider: id };
  }
  return { ok: true, id: result.id, provider: id, ...(result.threadId ? { threadId: result.threadId } : {}) };
}
function publicFailure(error) {
  // Provider exceptions can contain private headers or payloads: never return their messages.
  return { ok: false, code: 'provider_transport_failed', retryable: false };
}

/**
 * @param {{
 *   providers: Array<{id:string,channel:string,send:function}>,
 *   authorize: function,
 *   resolveSender: function,
 *   selectProvider?: function,
 *   renderTemplate?: function,
 *   outbox?: {enqueue:function,start:function,complete:function},
 * }} options
 */
export function createCommunications(options = {}) {
  if (typeof options.authorize !== 'function') throw new TypeError('authorize_callback_required');
  if (typeof options.resolveSender !== 'function') throw new TypeError('resolve_sender_callback_required');
  const providers = new Map();
  for (const provider of options.providers || []) {
    if (!provider?.id || provider.channel !== 'email' || typeof provider.send !== 'function' ||
        providers.has(provider.id)) throw new TypeError('invalid_or_duplicate_email_provider');
    providers.set(provider.id, provider);
  }

  async function sendEmail(input) {
    const context = input?.context;
    const accountId = required(context?.accountId, 'account_id_required');
    const to = recipientAddresses(input?.to);
    const cc = recipientAddresses(input?.cc);
    const bcc = recipientAddresses(input?.bcc);
    const recipients = [...to,...cc,...bcc];
    if (!recipients.length || recipients.length > MAX_RECIPIENTS) throw new TypeError('invalid_email_recipients');
    const uniqueRecipients = new Set(recipients.map(value=>value.toLowerCase()));
    if (uniqueRecipients.size !== recipients.length) throw new TypeError('duplicate_email_recipient');

    const requestedProvider = input?.providerId || null;
    const providerId = options.selectProvider
      ? await options.selectProvider({ channel: 'email', context, to: recipients, requestedProvider, purpose: input?.purpose || null })
      : requestedProvider || (providers.size === 1 ? providers.keys().next().value : null);
    if (!providerId || !providers.has(providerId)) return { ok: false, code: 'provider_not_configured' };
    const provider = providers.get(providerId);

    const granted = await options.authorize({
      action: 'communications.email.send', context, accountId, to: recipients,
      providerId, purpose: input?.purpose || null,
    });
    if (granted !== true && granted?.allowed !== true) {
      return { ok: false, code: 'send_not_authorized' };
    }

    const sender = await options.resolveSender({ context, providerId, to: recipients, cc, bcc });
    const from = required(sender?.from, 'verified_sender_required');
    let body;
    if (input.templateId) {
      if (typeof options.renderTemplate !== 'function') return { ok: false, code: 'template_renderer_not_configured' };
      const rendered = await options.renderTemplate({
        templateId: input.templateId, data: input.data || {}, brand: sender.brand || null, context,
      });
      body = { ...input, ...(rendered || {}) };
    } else {
      body = input;
    }
    const subject = required(body?.subject, 'email_subject_required');
    if (!body?.html && !body?.text) throw new TypeError('email_body_required');
    const headers = normalizeHeaders(body.headers);
    if (body.inReplyTo) headers['In-Reply-To'] = required(body.inReplyTo,'invalid_in_reply_to');
    if (body.references) {
      const references = Array.isArray(body.references) ? body.references.join(' ') : String(body.references);
      headers.References = required(references,'invalid_email_references');
    }
    const attachments = normalizeAttachments(body.attachments);

    const message = {
      from, to,
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      subject,
      html: typeof body.html === 'string' ? body.html : undefined,
      text: typeof body.text === 'string' ? body.text : undefined,
      replyTo: sender.replyTo || null,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(body.threadId ? { threadId: body.threadId } : {}),
    };
    const meta = {
      accountId, recipientAccountId: input.recipientAccountId || null,
      providerId, purpose: input.purpose || null, sourceId: input.sourceId || null,
      threadId: body.threadId || null,
      createdBy: context.actorId || 'system',
    };

    let outboxId = null;
    if (options.outbox) {
      outboxId = await options.outbox.enqueue({ meta, message });
      const claimed = await options.outbox.start({ id: outboxId, accountId });
      if (!claimed) return { ok: false, code: 'outbox_not_claimed', outboxId };
    }
    let response;
    try {
      response = normalizeResult(await provider.send({ message, context, meta }), providerId);
    } catch (error) {
      response = publicFailure(error);
    }
    if (outboxId) {
      try {
        await options.outbox.complete({
          id: outboxId, accountId, ok: response.ok,
          providerMessageId: response.id || null, errorCode: response.code || null,
        });
      } catch {
        // A provider might already have accepted this email. Never invite blind retry
        // because the local receipt write failed.
        return { ...response, outboxId, channel: 'email', receiptPersisted: false,
          ledgerError: 'outbox_completion_failed' };
      }
    }
    return { ...response, outboxId, channel: 'email', receiptPersisted: Boolean(outboxId) };
  }

  return Object.freeze({
    providers: () => [...providers.keys()],
    sendEmail,
  });
}
