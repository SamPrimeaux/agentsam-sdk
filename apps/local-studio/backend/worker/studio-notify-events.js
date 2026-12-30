/**
 * Unified notification events for Local Studio.
 *
 * One logical event (agent done, approval needed, build done, task failed)
 * fans out through the existing account-scoped operations only:
 *   1. in-app inbox row (`notifications`, channel `in_app`) — the SSOT the
 *      frontend polls and the packaged macOS app pulls via
 *      `sync_native_notifications`;
 *   2. Web Push via the existing push channel (`notification_outbox` +
 *      `agentsam_hook` web_push endpoints);
 *   3. Email via the account's own Resend, or the installation's mail without one;
 *   4. iMessage via the Mac pump queue (`notification_outbox`).
 * Every channel the account turned on in Settings is honored — a channel
 * toggle that silently does nothing is a status lie.
 *
 * No tables of its own. No founder gating: every account gets the same
 * machinery under its own account id. Permission respect: push is sent only
 * when the account opted into the push channel AND the mapped settings event
 * is enabled; inbox is written only when the in_app channel is on. Dedup: a
 * caller-supplied `dedupKey` maps to one inbox row and one push outbox row
 * per account — retries and double emits are no-ops.
 */

import { CHANNEL_DEFAULTS } from "./studio-notification-settings.js";

export const NOTIFY_EVENT_TYPES = Object.freeze({
  agent_done: {
    settingsEvent: "notify-runs",
    priority: "normal",
    channel: "agent",
    push: { urgency: "normal", ttl: 14400 },
    defaultTitle: "Agent run finished",
  },
  approval_needed: {
    settingsEvent: "notify-runs",
    priority: "high",
    channel: "agent",
    push: { urgency: "high", ttl: 3600, sticky: true }, // expires with the decision it asks for
    defaultTitle: "Approval needed",
  },
  build_done: {
    settingsEvent: "notify-release",
    priority: "normal",
    channel: "release",
    push: { urgency: "normal", ttl: 14400 },
    defaultTitle: "Build finished",
  },
  task_failed: {
    settingsEvent: "notify-runs",
    priority: "high",
    channel: "alert",
    push: { urgency: "high", ttl: 3600 },
    defaultTitle: "Task failed",
  },
});

const sha256hex = async (text) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const cleanText = (value, max) => String(value ?? "").trim().slice(0, max);

function cleanDestination(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, 250);
  // Same-origin app paths only — a payload must never route off-site.
  return /^\/(?!\/)[a-zA-Z0-9/_?#=&.%-]{0,250}$/.test(trimmed) ? trimmed : null;
}

/**
 * @param {{
 *   db: { prepare(sql:string): any },
 *   push: { send(a:object): Promise<object> },
 *   email?: { send(a:object): Promise<object> } | null,
 *   imessage?: { send(a:object): Promise<object> } | null,
 *   loadPrefs: (accountId:string) => Promise<{ channels?: object, events?: Array<{id:string,enabled:boolean}> }>,
 *   resolveUserId?: (accountId:string) => Promise<string|null>,
 * }} deps — all existing account-scoped operations, injected for testability.
 */
export function createNotifyEvents({ db, push, email = null, imessage = null, loadPrefs, resolveUserId = null } = {}) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("events_database_required");
  if (!push || typeof push.send !== "function") throw new TypeError("events_push_required");
  if (typeof loadPrefs !== "function") throw new TypeError("events_prefs_required");

  const eventEnabled = (prefs, settingsEvent) => {
    const events = Array.isArray(prefs?.events) ? prefs.events : null;
    if (!events) return true; // No stored prefs yet: keep default catalog behavior.
    const row = events.find((e) => e && e.id === settingsEvent);
    return row ? row.enabled === true : true;
  };

  async function emit({ accountId, userId, type, title, body, destination = null, dedupKey = null }) {
    const account = cleanText(accountId, 128);
    let user = cleanText(userId, 128);
    const def = NOTIFY_EVENT_TYPES[String(type ?? "")];
    if (!account) throw new TypeError("authenticated_account_required");
    if (!user && resolveUserId) user = cleanText(await resolveUserId(account).catch(() => null), 128);
    if (!def) throw new TypeError("unknown_event_type");
    const subject = cleanText(title, 120) || def.defaultTitle;
    const message = cleanText(body, 1000);
    if (!message) throw new TypeError("message_required");
    const url = cleanDestination(destination) || "/";
    const key = dedupKey == null || dedupKey === "" ? null : cleanText(dedupKey, 128);

    const prefs = await loadPrefs(account);
    const channels = prefs?.channels && typeof prefs.channels === "object" ? prefs.channels : {};
    const eventOn = eventEnabled(prefs, def.settingsEvent);
    const wantInbox = channels.in_app !== false && Boolean(user);
    const wantPush = channels.push === true && eventOn;
    const wantEmail = channels.email === true && eventOn && Boolean(email?.send);
    const wantImessage = channels.imessage === true && eventOn && Boolean(imessage?.send);
    if (!wantInbox && !wantPush && !wantEmail && !wantImessage) {
      return { ok: true, delivered: [], deduped: false, skipped: "channels_off" };
    }

    const inboxId = key ? `notif_evt_${await sha256hex(`${account}:${type}:${key}`)}` : null;
    const data = JSON.stringify({ destination: url, event: type, dedupKey: key });
    let inbox = false;
    let deduped = false;

    if (wantInbox) {
      if (inboxId) {
        const result = await db
          .prepare(
            "INSERT INTO notifications (id, recipient_id, recipient_type, channel, subject, message, data, entity_type, entity_id, priority, status) " +
              "VALUES (?, ?, 'user', 'in_app', ?, ?, ?, 'notify_event', ?, ?, 'pending') ON CONFLICT(id) DO NOTHING",
          )
          .bind(inboxId, user, subject, message, data, `${type}:${key}`, def.priority)
          .run();
        inbox = Number(result?.meta?.changes || 0) === 1;
        deduped = !inbox;
      } else {
        await db
          .prepare(
            "INSERT INTO notifications (id, recipient_id, recipient_type, channel, subject, message, data, entity_type, entity_id, priority, status) " +
              "VALUES ('notif_' || lower(hex(randomblob(8))), ?, 'user', 'in_app', ?, ?, ?, 'notify_event', ?, ?, 'pending')",
          )
          .bind(user, subject, message, data, type, def.priority)
          .run();
        inbox = true;
      }
    }

    // A repeat emit must not re-send on any channel: the first emit's
    // outbox row (or the inbox no-op above) proves delivery was attempted.
    const channelOut = {};
    const sendChannel = async (name, send) => {
      if (inboxId) {
        const prior = await Promise.resolve(db
          .prepare(
            "SELECT id FROM notification_outbox WHERE account_id = ? AND channel = ? AND event_type = ? AND source_id = ? AND status IN ('pending','queued','sent') LIMIT 1",
          )
          .bind(account, name, `notify.${type}`, inboxId)
          .first())
          .catch(() => null);
        if (prior) { deduped = true; return { delivered: false, skipped: true, reason: "deduped" }; }
      }
      try {
        const sent = await send();
        return {
          delivered: sent?.ok === true,
          skipped: sent?.ok !== true,
          reason: sent?.ok === true ? undefined : String(sent?.error || "delivery_failed").slice(0, 80),
          outboxId: sent?.outboxId || null,
        };
      } catch (error) {
        // Channel authorization/connect state lives in the channel: a refusal
        // is a skip with a reason the UI can turn into a connect path, not a
        // failure of the logical event (inbox still holds it).
        return { delivered: false, skipped: true, reason: String(error?.code || error?.message || error).slice(0, 80) };
      }
    };
    const context = { accountId: account, actorId: user || "system" };
    if (wantPush && !(deduped && inboxId)) {
      channelOut.push = await sendChannel("push", () =>
        push.send({
          context, title: subject, body: message, url, purpose: `notify.${type}`, sourceId: inboxId,
          ...def.push,
          // A keyed event is one logical notification: a repeat or an update
          // replaces it on the device and at the push service instead of
          // stacking. Unkeyed events are independent and carry no tag.
          ...(key ? { tag: `${type}:${key}` } : {}),
        }));
    }
    if (wantEmail) {
      channelOut.email = await sendChannel("email", () =>
        email.send({ context, subject, text: message, url, purpose: `notify.${type}`, sourceId: inboxId }));
    }
    if (wantImessage) {
      channelOut.imessage = await sendChannel("imessage", () =>
        imessage.send({ context, text: `${subject}\n${message}`, purpose: `notify.${type}`, sourceId: inboxId }));
    }
    const pushOut = channelOut.push || { delivered: false, skipped: true };

    const delivered = [
      ...(inbox ? ["in_app"] : []),
      ...Object.entries(channelOut).filter(([, out]) => out.delivered).map(([name]) => name),
    ];
    return { ok: true, delivered, deduped, inbox, push: pushOut, channels: channelOut };
  }

  return Object.freeze({ emit, types: Object.keys(NOTIFY_EVENT_TYPES) });
}

/** Wire the fanout to the real Studio operations (same account, same prefs, same outbox). */
export function createStudioNotifyEvents(env, { push, email = null, imessage = null } = {}) {
  if (!env?.DB) throw new TypeError("events_database_required");
  if (!push?.send) throw new TypeError("events_push_required");
  return createNotifyEvents({
    db: env.DB,
    push,
    email,
    imessage,
    resolveUserId: async (accountId) => {
      const row = await env.DB.prepare("SELECT user_id FROM accounts WHERE id = ? LIMIT 1").bind(accountId).first();
      return row?.user_id || null;
    },
    loadPrefs: async (accountId) => {
      const row = await env.DB.prepare("SELECT meta_json FROM accounts WHERE id = ? LIMIT 1").bind(accountId).first();
      let parsed = {};
      try {
        parsed = JSON.parse(String(row?.meta_json || "{}"));
      } catch {
        parsed = {};
      }
      const stored = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.notifications || {} : {};
      return { channels: stored.channels || CHANNEL_DEFAULTS, events: stored.events ?? null };
    },
  });
}
