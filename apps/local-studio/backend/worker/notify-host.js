/**
 * Local Studio host wiring for the portable notification channels. One outbox
 * (notification_outbox), one decision queue (agentsam_approval_queue), device
 * endpoints on agentsam_hook (handler_type = web_push). No tables of its own.
 */
import {
  createNotificationOutboxStore, createImessageChannel, createPushChannel,
  toHandle, vapidPublicKey,
} from "@inneranimalmedia/agentsam-communications";
import { platformMailReady, sendResendNotification } from "./resend-provider.js";
import { CHANNEL_DEFAULTS } from "./studio-notification-settings.js";
import { assertApprovalStepUp } from "./passkeys.js";
import { createD1QueueControl, decideAgentApproval } from "@inneranimalmedia/agentsam-sdk/acp/dependencies";
import { createStudioNotifyEvents } from "./studio-notify-events.js";

const decode = (v) => { try { const o = JSON.parse(String(v || "{}")); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

export async function loadNotifyPrefs(env, accountId) {
  const row = await env.DB.prepare("SELECT meta_json FROM accounts WHERE id = ? LIMIT 1").bind(accountId).first();
  const n = decode(row?.meta_json).notifications || {};
  return { phone: typeof n.phone === "string" ? n.phone : "", channels: n.channels || CHANNEL_DEFAULTS };
}

// The account's own verified Cloudflare sender, when the Worker has the EMAIL binding.
async function cloudflareSender(env, accountId) {
  if (!env.EMAIL?.send) return null;
  return Promise.resolve(env.DB.prepare(
    "SELECT a.address FROM email_addresses a JOIN email_domain_providers p ON p.id = a.email_domain_provider_id " +
    "WHERE a.account_id = ? AND p.account_id = a.account_id AND p.domain_id = a.domain_id AND a.status = 'active' AND a.address_type = 'sender' AND LOWER(p.provider) = 'cloudflare' AND LOWER(COALESCE(a.provider, p.provider)) = 'cloudflare' " +
    "AND p.can_send = 1 AND p.verification_status = 'verified' AND p.status = 'active' ORDER BY a.address LIMIT 1",
  ).bind(accountId).first()).then((row) => row?.address || null, () => null);
}

async function accountEmail(env, accountId) {
  return Promise.resolve(env.DB.prepare(
    "SELECT COALESCE(NULLIF(notification_email, ''), email) AS email FROM accounts WHERE id = ? LIMIT 1",
  ).bind(accountId).first()).then((row) => row?.email || null, () => null);
}

// Cloudflare first, Resend otherwise. A failed Cloudflare send is reported,
// not retried elsewhere, so one alert is never delivered twice.
async function sendAccountEmail(env, message, options) {
  const from = await cloudflareSender(env, message.accountId);
  const to = from ? await accountEmail(env, message.accountId) : null;
  if (!from || !to) return sendResendNotification(env, message, options);
  const sent = await env.EMAIL.send({
    from, to, subject: message.subject,
    ...(message.text ? { text: message.text } : {}),
    ...(message.html ? { html: message.html } : {}),
  });
  return { ok: true, provider: "cloudflare-email", recipient_scope: "account_notification", id: sent?.messageId || null };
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
    // Channel delivery is not the decision authority. Apply the same
    // expiry, account scope, execution step transition and run wake as web.
    const row = await env.DB.prepare("SELECT status FROM agentsam_approval_queue WHERE id=? AND account_id=?").bind(approvalQueueId,accountId).first();
    if (!row) throw new Error('approval_not_found');
    // A text reply cannot carry a passkey assertion for a NEW high-risk decision.
    if (decision === 'approved' && row.status === 'pending') await assertApprovalStepUp(null, env, accountId, approvalQueueId);
    const result = await decideAgentApproval(env.DB, {
      id: approvalQueueId, accountId, actorId: via, decision, via,
      queueControl: createD1QueueControl(env.DB, { environment: env.AGENTSAM_ENVIRONMENT || "production", leaseOwner: "agentsam-control-plane" }),
    });
    if (result?.approval?.status !== decision) throw new Error('approval_decision_not_recorded');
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
      return sendAccountEmail(env, {
        accountId: context?.accountId,
        subject,
        text,
        html,
        context,
        purpose: "agent.notify",
      }, { fetchImpl, origin, ...(resolveCredential ? { resolveCredential } : {}) });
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

  // Email delivery rides the same outbox so every channel leaves a receipt.
  // Accounts without their own Resend are served by the installation's mail.
  // Only when neither exists does the refusal reach the Settings UI.
  const email = {
    async send({ context, subject, text, purpose = "notify.email", sourceId = null }) {
      const accountId = context?.accountId;
      if (!accountId) throw new TypeError("account_required");
      const outboxId = await outbox.enqueue({
        meta: { accountId, recipientAccountId: null, providerId: null, purpose, sourceId, createdBy: context.actorId || "system" },
        message: { to: ["account_notification"], subject, text },
      });
      await outbox.start({ id: outboxId, accountId, channel: "email" });
      try {
        const sent = await sendAccountEmail(env, {
          accountId, subject, text, context, purpose,
        }, { fetchImpl, origin, ...(resolveCredential ? { resolveCredential } : {}) });
        await outbox.complete({ id: outboxId, accountId, ok: true, providerMessageId: sent.id || null, channel: "email" });
        return { ok: true, outboxId, provider: sent.provider };
      } catch (error) {
        const code = String(error?.code || error?.message || "email_send_failed").slice(0, 80);
        await outbox.complete({ id: outboxId, accountId, ok: false, errorCode: code, channel: "email" });
        throw Object.assign(new Error(code), { code, outboxId });
      }
    },
  };

  const events = createStudioNotifyEvents(env, { push, email, imessage });

  return { outbox, imessage, push, email, subscriptions, handlers, events, vapidPublicKey: () => vapidPublicKey(readVapid(env, origin).privateJwk) };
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

  if (path === "/api/notify/status" && request.method === "GET") {
    const prefs = await loadNotifyPrefs(env, accountId);
    const devices = await Promise.resolve(host.subscriptions.list({ accountId })).catch(() => []);
    let vapid = true;
    try { host.vapidPublicKey(); } catch { vapid = false; }
    const resend = await Promise.resolve(env.DB.prepare(
      "SELECT i.enabled, i.setup_status FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id = i.plugin_id WHERE i.account_id = ? AND p.plugin_key = 'resend' AND i.instance_key = 'default' LIMIT 1",
    ).bind(accountId).first()).catch(() => null);
    const contact = await accountEmail(env, accountId);
    const cloudflare = await cloudflareSender(env, accountId);
    const ownResend = Boolean(resend && Number(resend.enabled) === 1 && resend.setup_status === "connected");
    const recent = await Promise.resolve(env.DB.prepare(
      "SELECT channel, status, event_type, last_error, created_at FROM notification_outbox WHERE account_id = ? ORDER BY created_at DESC LIMIT 10",
    ).bind(accountId).all()).catch(() => ({ results: [] }));
    return reply({
      ok: true,
      account_id: accountId,
      channels: {
        in_app: prefs.channels.in_app !== false,
        email: prefs.channels.email === true,
        push: prefs.channels.push === true,
        imessage: prefs.channels.imessage === true,
      },
      push: { configured: vapid, devices: devices.length },
      email: {
        connected: Boolean(cloudflare) || ownResend || platformMailReady(env),
        provider: cloudflare ? "cloudflare-email" : ownResend ? "resend" : platformMailReady(env) ? "platform" : null,
        setup_status: cloudflare ? "connected" : resend?.setup_status || "not_installed",
        has_address: Boolean(contact),
        connect_path: "/admin/settings/customize?view=plugins",
      },
      imessage: { has_phone: Boolean(prefs.phone), pump: "mac" },
      recent: (recent.results || []).map((r) => ({
        channel: r.channel, status: r.status, event: r.event_type,
        error: r.last_error || null, at: r.created_at,
      })),
    });
  }
  if (path === "/api/notify/test" && request.method === "POST") {
    const channel = String(body.channel || "");
    const context = { accountId, actorId: userId, force: true };
    try {
      if (channel === "push") {
        const out = await host.push.send({ context, title: "Notifications are on", body: "This device will now get Agent Sam alerts.", url: "/", purpose: "push.test" });
        return reply(out, out.ok ? 200 : out.error === "vapid_not_configured" ? 503 : 409);
      }
      if (channel === "email") {
        const out = await host.email.send({ context, subject: "AgentSam notifications are on", text: "Email alerts for this account are working.", purpose: "email.test" });
        return reply(out);
      }
      if (channel === "imessage") {
        const prefs = await loadNotifyPrefs(env, accountId);
        if (!prefs.phone) return reply({ ok: false, error: "phone_not_configured", connect_path: "/admin/settings/notifications" }, 409);
        const out = await host.imessage.send({ context: { ...context }, text: "AgentSam notifications are on. This number will get alerts from your Mac.", purpose: "imessage.test" })
          .catch((error) => {
            // Test must work before the channel toggle is flipped: enqueue
            // directly when only the preference gate refused.
            if (String(error?.message) !== "imessage_not_authorized") throw error;
            return host.outbox.enqueueChannel({
              channel: "imessage", accountId, to: toHandle(prefs.phone) || prefs.phone,
              body: "AgentSam notifications are on. This number will get alerts from your Mac.",
              payload: { kind: "send" }, eventType: "imessage.test", createdBy: userId,
            }).then((outboxId) => ({ ok: true, outboxId, channel: "imessage", queued: true }));
          });
        return reply({ ...out, queued_for_mac: true });
      }
      return reply({ ok: false, error: "unknown_channel" }, 400);
    } catch (error) {
      const code = String(error?.code || error?.message || "test_failed").slice(0, 80);
      return reply({
        ok: false, error: code,
        connect_path: code.startsWith("resend_") ? "/admin/settings/customize?view=plugins" : "/admin/settings/notifications",
      }, code === "vapid_not_configured" ? 503 : 409);
    }
  }

  // Mac pump: claim -> send locally -> report. Same verified account, so a
  // phone, the desktop app or the CLI can all drive it with their own session.
  if (path === "/api/notify/imessage/claim" && request.method === "POST") {
    const rows = await host.outbox.claimPending({ channel: "imessage", accountId, limit: Number(body.limit) || 10 });
    return reply({ ok: true, messages: rows.map((r) => ({ id: r.id, to: toHandle(r.to_address), text: r.body_text })) });
  }
  if (path === "/api/notify/imessage/result" && request.method === "POST") {
    const id = String(body.id || "");
    if (!id) return reply({ ok: false, error: "id_required" }, 400);
    const args = { id, accountId, channel: "imessage", errorCode: body.error_code };
    if (body.ok === true) await host.outbox.complete({ id, accountId, ok: true, channel: "imessage" });
    // A refused recipient is this row's problem: spend an attempt so it cannot loop forever.
    else if (body.blocked === true && body.error_code !== "handle_not_allowed") await host.outbox.release(args);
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

/**
 * Product-code emitter: fire a logical notification event server-side where
 * it happens (run finished, approval needed, build done, task failed).
 * Never throws into the caller — a notification failure must not fail the
 * work that produced the event. Dedup keys make retries no-ops.
 */
export async function emitStudioNotifyEvent(env, event = {}) {
  try {
    if (!env?.DB || !event.accountId || !event.type) return { ok: false, error: "event_unavailable" };
    const origin = String(env.AGENTSAM_PUBLIC_ORIGIN || env.PUBLIC_ORIGIN || "https://agentsam.inneranimalmedia.com");
    const host = createNotifyHost(env, { origin });
    return await host.events.emit(event);
  } catch (error) {
    return { ok: false, error: String(error?.code || error?.message || error).slice(0, 80) };
  }
}
