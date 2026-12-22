/**
 * Local Studio host wiring for the portable notification channels. One outbox
 * (notification_outbox), one decision queue (agentsam_approval_queue), device
 * endpoints on agentsam_hook (handler_type = web_push). No tables of its own.
 */
import {
  createNotificationOutboxStore, createImessageChannel, createPushChannel,
  normalizeHandle, vapidPublicKey,
} from "@inneranimalmedia/agentsam-communications";
import { sendResendNotification } from "./resend-provider.js";
import { createStudioNotifyEvents } from "./studio-notify-events.js";

const decode = (v) => { try { const o = JSON.parse(String(v || "{}")); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

export async function loadNotifyPrefs(env, accountId) {
  const row = await env.DB.prepare("SELECT meta_json FROM accounts WHERE id = ? LIMIT 1").bind(accountId).first();
  const n = decode(row?.meta_json).notifications || {};
  return { phone: typeof n.phone === "string" ? n.phone : "", channels: n.channels || {} };
}

function readVapid(env, origin) {
  let privateJwk;
  try { privateJwk = JSON.parse(String(env.VAPID_PRIVATE_JWK || "")); } catch { privateJwk = null; }
  if (!privateJwk?.d || !privateJwk?.x || !privateJwk?.y) throw new Error("vapid_not_configured");
  return { privateJwk, subject: origin };
}

export function vapidPublicKeyFor(env) {
  return vapidPublicKey(readVapid(env, "https://localhost").privateJwk);
}

export function createPushSubscriptions(env) {
  return {
    async list({ accountId }) {
      const rows = await env.DB.prepare(
        "SELECT handler_config_json,handler_config FROM agentsam_hook WHERE account_id = ? AND handler_type = 'web_push' AND is_active = 1",
      ).bind(accountId).all();
      return (rows.results || []).map((r) => decode(r.handler_config_json || r.handler_config)).filter((c) => c.endpoint && c.keys?.p256dh && c.keys?.auth);
    },
    async save({ accountId, userId, subscription, label = null }) {
      if (!accountId || !userId) throw new Error("authenticated_account_required");
      const endpoint = String(subscription?.endpoint || "");
      if (!/^https:\/\//.test(endpoint) || !subscription?.keys?.p256dh || !subscription?.keys?.auth) throw new Error("invalid_subscription");
      const key = await sha256(endpoint);
      const config = JSON.stringify({ endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } });
      const meta = JSON.stringify({ label: label ? String(label).slice(0, 80) : null });
      const existing = await env.DB.prepare(
        "SELECT id FROM agentsam_hook WHERE account_id = ? AND handler_type = 'web_push' AND external_id = ? LIMIT 1",
      ).bind(accountId, key).first();
      if (existing) {
        await env.DB.prepare("UPDATE agentsam_hook SET handler_config = ?, handler_config_json = ?, metadata = ?, metadata_json = ?, is_active = 1, revision = COALESCE(revision,1) + 1, updated_at = datetime('now'), updated_at_unix = unixepoch() WHERE id = ? AND account_id = ?")
          .bind(config, config, meta, meta, existing.id, accountId).run();
        return { id: existing.id, created: false };
      }
      const id = `hook_push_${key.slice(0, 16)}`;
      await env.DB.prepare(
        "INSERT INTO agentsam_hook (id,account_id,scope_type,scope_ref,source_kind,user_id,provider,external_id,trigger,command,target_id,metadata,metadata_json,is_active,hook_key,handler_type,handler_config,handler_config_json,event_type,match_json,failure_mode,timeout_ms,priority,workflow_id,description,revision,created_at,updated_at,created_at_unix,updated_at_unix) " +
        "VALUES (?,? ,'account',?,'stored',?,'web_push',?,'Notification','','',?,?,1,?,'web_push',?,?,'notification',?,'open',15000,100,NULL,?,1,datetime('now'),datetime('now'),unixepoch(),unixepoch())",
      ).bind(id, accountId, accountId, userId, key, meta, meta, `web_push:${key.slice(0, 16)}`, config, config, JSON.stringify({ eventType: 'notification' }), label ? String(label).slice(0, 500) : null).run();
      return { id, created: true };
    },
    async remove({ accountId, endpoint }) {
      await env.DB.prepare("DELETE FROM agentsam_hook WHERE account_id = ? AND handler_type = 'web_push' AND external_id = ?")
        .bind(accountId, await sha256(String(endpoint))).run();
    },
  };
}

export function createNotifyHost(env, { origin = "https://localhost", fetchImpl = fetch, resolveCredential } = {}) {
  const outbox = createNotificationOutboxStore(env.DB);
  const subscriptions = createPushSubscriptions(env);

  const approvalDecision = async ({ accountId, approvalQueueId, decision, via }) => {
    if (!approvalQueueId) return;
    await env.DB.prepare(
      "UPDATE agentsam_approval_queue SET status = ?, approved_by = ?, decided_at = unixepoch(), " +
      "response_json = json_set(COALESCE(response_json, '{}'), '$.via', ?) " +
      "WHERE id = ? AND account_id = ? AND status = 'pending'",
    ).bind(decision, via, via, approvalQueueId, accountId).run();
  };

  const imessage = createImessageChannel({
    outbox,
    authorize: async ({ context }) => (await loadNotifyPrefs(env, context.accountId)).channels.imessage === true,
    resolveHandle: async ({ context, requested }) => requested || (await loadNotifyPrefs(env, context.accountId)).phone,
    applyDecision: ({ accountId, approvalQueueId, decision, via }) => approvalDecision({ accountId, approvalQueueId, decision, via }),
  });

  const push = createPushChannel({
    outbox, subscriptions, fetchImpl,
    getVapid: () => readVapid(env, origin),
    authorize: async ({ context }) => context.force === true || (await loadNotifyPrefs(env, context.accountId)).channels.push === true,
  });

  // Tool handlers, keyed by agentsam_tools.handler_key. Errors keep their codes
  // so agents see "imessage_not_authorized" rather than a generic failure.
  const handlers = {
    notify: async ({ args, context }) => {
      if (args.to != null || args.from != null) throw new TypeError("recipient_is_session_scoped");
      const subject = String(args.subject || "").trim();
      const text = String(args.message ?? args.text ?? "").trim();
      const html = typeof args.html === "string" ? args.html.trim() : "";
      if (!subject || (!text && !html)) throw new TypeError("subject_and_message_required");
      return sendResendNotification(env, {
        accountId: context?.accountId,
        subject,
        text,
        html,
        context,
        purpose: "agent.notify",
      }, { fetchImpl, ...(resolveCredential ? { resolveCredential } : {}) });
    },
    imessage_send: async ({ args, context }) =>
      imessage.send({ context, text: args.text, to: args.to, purpose: "agent.imessage" }),
    imessage_request_approval: async ({ args, context }) => {
      const accountId = context.accountId;
      const prompt = String(args.prompt || "").trim();
      if (!prompt) throw new TypeError("text_required");
      const id = `appr_${hex(crypto.getRandomValues(new Uint8Array(8)))}`;
      await env.DB.prepare(
        "INSERT INTO agentsam_approval_queue (id, account_id, tool_key, handler_key, action_summary, approval_type, risk_level, expires_at, notified_at) " +
        "VALUES (?, ?, 'agentsam_imessage_request_approval', 'imessage_request_approval', ?, 'tool', 'medium', unixepoch() + 3600, unixepoch())",
      ).bind(id, accountId, prompt.slice(0, 500)).run();
      try {
        const out = await imessage.requestApproval({ context, text: prompt, approvalQueueId: id, to: args.to });
        return { ok: true, token: out.token, approval_id: id, expires_at: out.expiresAt, outbox_id: out.outboxId };
      } catch (error) {
        await env.DB.prepare("DELETE FROM agentsam_approval_queue WHERE id = ? AND account_id = ? AND status = 'pending'").bind(id, accountId).run();
        throw error;
      }
    },
    imessage_approval_status: async ({ args, context }) => {
      const token = String(args.token || "").toLowerCase();
      if (!token) throw new TypeError("token_required");
      const out = await imessage.approvalStatus({ context, token });
      if (!out.found) return { ok: true, found: false };
      if (out.approvalQueueId) {
        // The queue row is the decision of record, so a dashboard approval counts too.
        const row = await env.DB.prepare("SELECT status FROM agentsam_approval_queue WHERE id = ? AND account_id = ?")
          .bind(out.approvalQueueId, context.accountId).first();
        if (row?.status && row.status !== "pending") return { ...out, status: row.status };
      }
      return out;
    },
  };

  const events = createStudioNotifyEvents(env, { push });

  return { outbox, imessage, push, subscriptions, handlers, events, vapidPublicKey: () => vapidPublicKey(readVapid(env, origin).privateJwk) };
}

/**
 * Session-authenticated HTTP surface. `accountId` is always the verified
 * session account; nothing in the request body can name another one.
 */
export async function handleNotifyRoutes(request, env, identity = {}) {
  const accountId = String(identity?.accountId || '').trim();
  const userId = String(identity?.userId || '').trim();
  const url = new URL(request.url);
  const path = url.pathname;
  const host = createNotifyHost(env, { origin: url.origin });
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (!accountId || !userId) return reply({ ok: false, error: "authenticated_account_required" }, 401);
  const body = request.method === "GET" ? {} : await request.json().catch(() => ({}));

  if (path === "/api/push/vapid-key" && request.method === "GET") {
    try { return reply({ ok: true, public_key: host.vapidPublicKey() }); } catch { return reply({ ok: false, error: "vapid_not_configured" }, 503); }
  }
  if (path === "/api/push/subscribe" && request.method === "POST") {
    try { return reply({ ok: true, ...(await host.subscriptions.save({ accountId, userId, subscription: body.subscription, label: body.label })) }); }
    catch (e) { return reply({ ok: false, error: String(e.message).slice(0, 80) }, 400); }
  }
  if (path === "/api/push/subscribe" && request.method === "DELETE") {
    if (!body.endpoint) return reply({ ok: false, error: "endpoint_required" }, 400);
    await host.subscriptions.remove({ accountId, endpoint: body.endpoint });
    return reply({ ok: true });
  }
  if (path === "/api/push/devices" && request.method === "GET") {
    const devices = await host.subscriptions.list({ accountId });
    return reply({ ok: true, count: devices.length, devices: devices.map((d) => ({ host: new URL(d.endpoint).host })) });
  }
  if (path === "/api/notify/event" && request.method === "POST") {
    const out = await host.events.emit({
      accountId, userId,
      type: body.type, title: body.title, body: body.body ?? body.message,
      destination: body.destination ?? body.url, dedupKey: body.dedup_key ?? body.dedupKey ?? null,
    }).catch((error) => ({ ok: false, error: String(error?.message || error).slice(0, 80) }));
    if (out.ok !== true) return reply({ ok: false, error: out.error || "event_rejected" }, 400);
    return reply(out);
  }
  if (path === "/api/push/test" && request.method === "POST") {
    const out = await host.push.send({ context: { accountId, actorId: userId, force: true }, title: "Notifications are on", body: "This device will now get Agent Sam alerts.", url: "/", purpose: "push.test" });
    return reply(out, out.ok ? 200 : out.error === "vapid_not_configured" ? 503 : 409);
  }

  // Mac pump: claim -> send locally -> report. Same verified account, so a
  // phone, the desktop app or the CLI can all drive it with their own session.
  if (path === "/api/notify/imessage/claim" && request.method === "POST") {
    const rows = await host.outbox.claimPending({ channel: "imessage", accountId, limit: Number(body.limit) || 10 });
    return reply({ ok: true, messages: rows.map((r) => ({ id: r.id, to: r.to_address, text: r.body_text })) });
  }
  if (path === "/api/notify/imessage/result" && request.method === "POST") {
    const id = String(body.id || "");
    if (!id) return reply({ ok: false, error: "id_required" }, 400);
    const args = { id, accountId, channel: "imessage", errorCode: body.error_code };
    if (body.ok === true) await host.outbox.complete({ id, accountId, ok: true, channel: "imessage" });
    else if (body.blocked === true) await host.outbox.release(args);
    else await host.outbox.fail(args);
    return reply({ ok: true });
  }
  if (path === "/api/notify/imessage/inbound" && request.method === "POST") {
    const messages = (Array.isArray(body.messages) ? body.messages : []).slice(0, 100)
      .map((m) => ({ rowId: m.row_id, handle: m.handle, text: m.text }));
    return reply({ ok: true, results: await host.imessage.handleInbound({ accountId, messages }) });
  }
  return null;
}
