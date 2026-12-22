/**
 * Unified notification events for Local Studio.
 *
 * One logical event (agent done, approval needed, build done, task failed)
 * fans out through the existing account-scoped operations only:
 *   1. in-app inbox row (`notifications`, channel `in_app`) — the SSOT the
 *      frontend polls and the packaged macOS app pulls via
 *      `sync_native_notifications`;
 *   2. Web Push via the existing push channel (`notification_outbox` +
 *      `agentsam_hook` web_push endpoints).
 *
 * No tables of its own. No founder gating: every account gets the same
 * machinery under its own account id. Permission respect: push is sent only
 * when the account opted into the push channel AND the mapped settings event
 * is enabled; inbox is written only when the in_app channel is on. Dedup: a
 * caller-supplied `dedupKey` maps to one inbox row and one push outbox row
 * per account — retries and double emits are no-ops.
 */

export const NOTIFY_EVENT_TYPES = Object.freeze({
  agent_done: {
    settingsEvent: "notify-runs",
    priority: "normal",
    channel: "agent",
    defaultTitle: "Agent run finished",
  },
  approval_needed: {
    settingsEvent: "notify-runs",
    priority: "high",
    channel: "agent",
    defaultTitle: "Approval needed",
  },
  build_done: {
    settingsEvent: "notify-release",
    priority: "normal",
    channel: "release",
    defaultTitle: "Build finished",
  },
  task_failed: {
    settingsEvent: "notify-runs",
    priority: "high",
    channel: "alert",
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
 *   push: { send(a:{context:object,title:string,body:string,url:string,purpose:string}): Promise<object> },
 *   loadPrefs: (accountId:string) => Promise<{ channels?: object, events?: Array<{id:string,enabled:boolean}> }>,
 * }} deps — all existing account-scoped operations, injected for testability.
 */
export function createNotifyEvents({ db, push, loadPrefs } = {}) {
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
    const user = cleanText(userId, 128);
    const def = NOTIFY_EVENT_TYPES[String(type ?? "")];
    if (!account || !user) throw new TypeError("authenticated_account_required");
    if (!def) throw new TypeError("unknown_event_type");
    const subject = cleanText(title, 120) || def.defaultTitle;
    const message = cleanText(body, 1000);
    if (!message) throw new TypeError("message_required");
    const url = cleanDestination(destination) || "/";
    const key = dedupKey == null || dedupKey === "" ? null : cleanText(dedupKey, 128);

    const prefs = await loadPrefs(account);
    const channels = prefs?.channels && typeof prefs.channels === "object" ? prefs.channels : {};
    const wantInbox = channels.in_app !== false;
    const wantPush = channels.push === true && eventEnabled(prefs, def.settingsEvent);
    if (!wantInbox && !wantPush) return { ok: true, delivered: [], deduped: false, skipped: "channels_off" };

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

    // A repeat emit must not re-push: the first emit's outbox row (or the
    // inbox no-op above) proves delivery was already attempted.
    let pushOut = { delivered: false, skipped: true };
    if (wantPush && !(deduped && inboxId)) {
      if (inboxId) {
        const prior = await db
          .prepare(
            "SELECT id FROM notification_outbox WHERE account_id = ? AND event_type = ? AND source_id = ? AND status IN ('pending','queued','sent') LIMIT 1",
          )
          .bind(account, `notify.${type}`, inboxId)
          .first();
        if (prior) {
          deduped = true;
        } else {
          try {
            const sent = await push.send({
              context: { accountId: account, actorId: user },
              title: subject,
              body: message,
              url,
              purpose: `notify.${type}`,
              sourceId: inboxId,
            });
            pushOut = { delivered: sent?.ok === true, skipped: false, outboxId: sent?.outboxId || null };
          } catch (error) {
            // Push authorization/prefs live in the channel: not-authorized is
            // a skip, not a failure of the logical event (inbox still holds it).
            pushOut = { delivered: false, skipped: true, reason: String(error?.message || error).slice(0, 80) };
          }
        }
      } else {
        try {
          const sent = await push.send({
            context: { accountId: account, actorId: user },
            title: subject,
            body: message,
            url,
            purpose: `notify.${type}`,
          });
          pushOut = { delivered: sent?.ok === true, skipped: false, outboxId: sent?.outboxId || null };
        } catch (error) {
          pushOut = { delivered: false, skipped: true, reason: String(error?.message || error).slice(0, 80) };
        }
      }
    }

    const delivered = [
      ...(inbox ? ["in_app"] : []),
      ...(pushOut.delivered ? ["push"] : []),
    ];
    return { ok: true, delivered, deduped, inbox, push: pushOut };
  }

  return Object.freeze({ emit, types: Object.keys(NOTIFY_EVENT_TYPES) });
}

/** Wire the fanout to the real Studio operations (same account, same prefs, same outbox). */
export function createStudioNotifyEvents(env, { push } = {}) {
  if (!env?.DB) throw new TypeError("events_database_required");
  if (!push?.send) throw new TypeError("events_push_required");
  return createNotifyEvents({
    db: env.DB,
    push,
    loadPrefs: async (accountId) => {
      const row = await env.DB.prepare("SELECT meta_json FROM accounts WHERE id = ? LIMIT 1").bind(accountId).first();
      let parsed = {};
      try {
        parsed = JSON.parse(String(row?.meta_json || "{}"));
      } catch {
        parsed = {};
      }
      const stored = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.notifications || {} : {};
      return { channels: stored.channels || {}, events: stored.events ?? null };
    },
  });
}
