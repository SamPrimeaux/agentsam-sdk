/**
 * Portable iMessage channel for AgentSam.
 *
 * Rows live in the EXISTING notification_outbox (channel = 'imessage'); the
 * decision for an approval stays on agentsam_approval_queue and is written by a
 * host callback. Nothing here knows about a tenant, workspace, or domain, and
 * nothing reads an environment variable.
 *
 * Three pieces, one direction of dependency:
 *   channel  - what the host calls: send, requestApproval, approvalStatus, handleInbound
 *   daemon   - HTTP client for agentsamd's /v1/imessage/* transport (Mac only)
 *   pump     - moves rows between the outbox and the daemon, both ways
 */

import { DaemonError } from '@inneranimalmedia/agentsam-errors';

// DaemonError is owned by @inneranimalmedia/agentsam-errors (canonical error
// taxonomy); re-exported here so existing communications consumers keep working.
export { DaemonError };

const CHANNEL = 'imessage';
const TOKEN_RE = /^[0-9a-f]{8}$/;
const REPLY_RE = /^\s*(approve|approved|yes|y|ok|no|deny|denied|n)\s+([0-9a-f]{8})\s*$/i;
const APPROVE = new Set(['approve', 'approved', 'yes', 'y', 'ok']);
// Daemon codes that mean "the owner must grant access", not "this message is bad".
const PERMISSION_CODES = new Set(['needs_full_disk_access', 'needs_automation_permission',
  'messages_not_configured', 'unsupported_platform']);

function required(value, code) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(code);
  return value.trim();
}

/** Lowercases emails and strips phone formatting, matching the daemon. */
export function normalizeHandle(handle) {
  const h = String(handle || '').trim();
  if (h.includes('@')) return h.toLowerCase();
  return h.replace(/(?!^\+)[^0-9]/g, '');
}

/** Phone numbers are stored the way people type them; Messages wants E.164 (US default). Emails pass through. */
export function toHandle(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.includes('@')) return normalizeHandle(raw);
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return normalizeHandle(raw);
}

/** "approve 1a2b3c4d" / "no 1a2b3c4d" -> { decision, token }, else null. */
export function parseApprovalReply(text) {
  const m = REPLY_RE.exec(String(text || ''));
  if (!m) return null;
  return { decision: APPROVE.has(m[1].toLowerCase()) ? 'approved' : 'denied', token: m[2].toLowerCase() };
}

function defaultToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {{
 *   outbox: ReturnType<import('./outbox.js').createNotificationOutboxStore>,
 *   authorize: (a:{context:object, action:string}) => boolean|Promise<boolean>,
 *   resolveHandle: (a:{context:object, requested?:string}) => string|Promise<string>,
 *   applyDecision: (a:{accountId:string, approvalQueueId:string|null, decision:'approved'|'denied', token:string, via:'imessage'}) => Promise<void>,
 *   newToken?: () => string,
 *   now?: () => number,
 *   approvalTtlSec?: number,
 * }} deps
 */
export function createImessageChannel({ outbox, authorize, resolveHandle, applyDecision,
  newToken = defaultToken, now = () => Math.floor(Date.now() / 1000), approvalTtlSec = 3600 } = {}) {
  if (!outbox || typeof outbox.enqueueChannel !== 'function') throw new TypeError('outbox_required');
  for (const [name, fn] of Object.entries({ authorize, resolveHandle, applyDecision })) {
    if (typeof fn !== 'function') throw new TypeError(`${name}_required`);
  }

  async function allow(context, action) {
    const accountId = required(context?.accountId, 'account_required');
    if ((await authorize({ context, action })) !== true) throw new Error('imessage_not_authorized');
    return accountId;
  }

  async function handleFor(context, requested) {
    const handle = toHandle(await resolveHandle({ context, requested }));
    if (!handle) throw new Error('imessage_handle_required');
    return handle;
  }

  return Object.freeze({
    async send({ context, text, to, purpose = 'imessage.send', sourceId = null }) {
      const accountId = await allow(context, 'imessage.send');
      const body = required(text, 'text_required').slice(0, 4000);
      const handle = await handleFor(context, to);
      const outboxId = await outbox.enqueueChannel({
        channel: CHANNEL, accountId, to: handle, body, sourceId, eventType: purpose,
        payload: { kind: 'send' }, createdBy: context.actorId || 'system',
      });
      return { ok: true, outboxId, channel: CHANNEL, to: handle };
    },

    async requestApproval({ context, text, approvalQueueId = null, ttlSec = approvalTtlSec, to }) {
      const accountId = await allow(context, 'imessage.approval.request');
      const ask = required(text, 'text_required').slice(0, 3500);
      const handle = await handleFor(context, to);
      const token = newToken();
      if (!TOKEN_RE.test(token)) throw new Error('invalid_token');
      const expiresAt = now() + Math.max(60, ttlSec | 0);
      const body = `${ask}\n\nReply "approve ${token}" or "no ${token}".`;
      const outboxId = await outbox.enqueueChannel({
        channel: CHANNEL, accountId, to: handle, body, sourceId: approvalQueueId,
        eventType: 'approval.request',
        payload: { kind: 'approval', token, approval_queue_id: approvalQueueId, expires_at: expiresAt },
        createdBy: context.actorId || 'system',
      });
      return { ok: true, outboxId, token, expiresAt, to: handle };
    },

    async approvalStatus({ context, token }) {
      const accountId = await allow(context, 'imessage.approval.status');
      const row = await outbox.findApprovalByToken({ accountId, channel: CHANNEL, token: String(token || '').toLowerCase() });
      if (!row) return { ok: true, found: false };
      const p = row.payload;
      let status = 'pending';
      if (p.decision) status = p.decision;
      else if (typeof p.expires_at === 'number' && p.expires_at <= now()) status = 'expired';
      return { ok: true, found: true, status, delivery: row.status, approvalQueueId: p.approval_queue_id || null };
    },

    /**
     * Apply reply texts from the daemon. Only the handle the ask was sent to
     * can answer it, an ask can be answered once, and the token must still be
     * live. Everything else is ignored, never an error: texts from strangers
     * are expected.
     */
    async handleInbound({ accountId, messages }) {
      const owner = required(accountId, 'account_required');
      const results = [];
      for (const msg of messages || []) {
        const reply = parseApprovalReply(msg?.text);
        if (!reply) continue;
        const row = await outbox.findApprovalByToken({ accountId: owner, channel: CHANNEL, token: reply.token });
        const base = { rowId: msg.rowId ?? msg.row_id ?? null, token: reply.token };
        if (!row) { results.push({ ...base, outcome: 'unknown_token' }); continue; }
        if (toHandle(msg.handle) !== toHandle(row.to_address)) {
          results.push({ ...base, outcome: 'handle_mismatch' }); continue;
        }
        if (row.payload.decision) { results.push({ ...base, outcome: 'already_decided' }); continue; }
        if (typeof row.payload.expires_at === 'number' && row.payload.expires_at <= now()) {
          results.push({ ...base, outcome: 'expired' }); continue;
        }
        if (!(await outbox.recordDecision({ id: row.id, accountId: owner, decision: reply.decision, via: CHANNEL }))) {
          results.push({ ...base, outcome: 'already_decided' }); continue;
        }
        try {
          await applyDecision({ accountId: owner, approvalQueueId: row.payload.approval_queue_id || null,
            decision: reply.decision, token: reply.token, via: CHANNEL });
          results.push({ ...base, outcome: reply.decision });
        } catch {
          // Let the person reply again instead of leaving the ask wedged.
          await outbox.clearDecision({ id: row.id, accountId: owner });
          results.push({ ...base, outcome: 'apply_failed' });
        }
      }
      return results;
    },
  });
}

/** Client for agentsamd's /v1/imessage/*. The token is read per call, never cached. */
export function createDaemonClient({ baseUrl = 'http://127.0.0.1:18765', getToken, fetchImpl = fetch } = {}) {
  if (typeof getToken !== 'function') throw new TypeError('daemon_token_provider_required');
  const root = baseUrl.replace(/\/+$/, '') + '/v1/imessage';
  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(root + path, {
        method,
        headers: { 'X-Agentsamd-Token': await getToken(), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw new DaemonError('daemon_unreachable', 0); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) throw new DaemonError(String(json.error || `http_${res.status}`), res.status);
    return json;
  }
  return Object.freeze({
    status: async () => (await call('GET', '/status')).status,
    send: ({ to, text }) => call('POST', '/send', { to, text }),
    inbound: async ({ after, limit } = {}) => {
      const q = new URLSearchParams();
      if (after != null) q.set('after', String(after));
      if (limit != null) q.set('limit', String(limit));
      const out = await call('GET', '/inbound' + (q.size ? `?${q}` : ''));
      return { messages: out.messages || [], next: out.next };
    },
    ack: rowId => call('POST', '/ack', { row_id: rowId }),
    setAllowedHandles: handles => call('PUT', '/config', { allowed_handles: handles }),
  });
}

/**
 * One pump pass for one account: deliver pending outbound rows, then apply
 * inbound replies. Safe to run on an interval from any host process that can
 * reach both the database and the daemon.
 */
export function createImessagePump({ channel, outbox, daemon, batch = 10 } = {}) {
  if (!channel || !outbox || !daemon) throw new TypeError('pump_dependencies_required');
  return Object.freeze({
    async tick({ accountId }) {
      const owner = required(accountId, 'account_required');
      const report = { sent: 0, failed: 0, blocked: null, replies: [], inbound: 0 };
      let status;
      try { status = await daemon.status(); } catch (e) { report.blocked = e.code || 'daemon_unreachable'; return report; }

      if (status.can_send) {
        const rows = await outbox.claimPending({ channel: CHANNEL, accountId: owner, limit: batch });
        for (const row of rows) {
          try {
            await daemon.send({ to: toHandle(row.to_address), text: row.body_text });
            await outbox.complete({ id: row.id, accountId: owner, ok: true, channel: CHANNEL });
            report.sent++;
          } catch (e) {
            const code = e.code || 'send_failed';
            if (PERMISSION_CODES.has(code)) {
              await outbox.release({ id: row.id, accountId: owner, channel: CHANNEL, errorCode: code });
              report.blocked = code;
              break; // every remaining row would hit the same wall
            }
            await outbox.fail({ id: row.id, accountId: owner, channel: CHANNEL, errorCode: code });
            report.failed++;
          }
        }
      } else {
        report.blocked = (status.blockers && status.blockers[0]) || 'send_unavailable';
      }

      if (status.can_receive) {
        try {
          const { messages, next } = await daemon.inbound();
          report.inbound = messages.length;
          if (messages.length) {
            report.replies = await channel.handleInbound({
              accountId: owner,
              messages: messages.map(m => ({ rowId: m.row_id, handle: m.handle, text: m.text })),
            });
          }
          if (Number.isFinite(next)) await daemon.ack(next);
        } catch (e) {
          report.blocked = report.blocked || e.code || 'inbound_failed';
        }
      } else if (!report.blocked) {
        report.blocked = (status.blockers && status.blockers[0]) || 'receive_unavailable';
      }
      return report;
    },
  });
}
