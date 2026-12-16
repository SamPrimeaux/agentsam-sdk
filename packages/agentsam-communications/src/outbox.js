/**
 * D1 / SQLite adapter for EXISTING notification_outbox (0010_agentsam_notifications.sql).
 * No new tables. Account ownership is checked on every transition.
 * Processing is immediate; hosts can add an explicit queue worker later.
 */
export function createNotificationOutboxStore(db, { newId = () => 'nox_' + crypto.randomUUID() } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('outbox_database_required');
  const exec = (sql, args = []) => db.prepare(sql).bind(...args);
  return Object.freeze({
    async enqueue({ meta, message }) {
      const id = newId();
      const payload = JSON.stringify({
        provider_id: meta.providerId,
        purpose: meta.purpose,
        reply_to: message.replyTo,
        html: message.html || null,
        cc: message.cc || [],
        bcc: message.bcc || [],
        header_names: Object.keys(message.headers || {}),
        thread_id: meta.threadId || message.threadId || null,
        attachment_metadata: (message.attachments || []).map(({ filename, contentType, disposition, contentId }) => ({
          filename, content_type: contentType || null, disposition: disposition || 'attachment',
          content_id: contentId || null,
        })),
      });
      await exec(
        'INSERT INTO notification_outbox ' +
        '(id, account_id, recipient_account_id, channel, to_address, subject, body_text, ' +
        'payload_json, status, source_id, event_type, created_by) ' +
        "VALUES (?, ?, ?, 'email', ?, ?, ?, ?, 'pending', ?, ?, ?)",
        [id, meta.accountId, meta.recipientAccountId, [...message.to,...(message.cc||[]),...(message.bcc||[])].join(','),
          message.subject, message.text || null, payload, meta.sourceId,
          meta.purpose, meta.createdBy],
      ).run();
      return id;
    },
    async start({ id, accountId, channel = 'email' }) {
      const result = await exec(
        "UPDATE notification_outbox SET status = 'queued', attempts = attempts + 1, " +
        "updated_at = unixepoch() WHERE id = ? AND account_id = ? " +
        "AND channel = ? AND status = 'pending'",
        [id, accountId, channel],
      ).run();
      return Number(result?.meta?.changes || 0) === 1;
    },
    async complete({ id, accountId, ok, providerMessageId = null, errorCode = null, channel = 'email' }) {
      const result = await exec(
        "UPDATE notification_outbox SET status = ?, last_error = ?, " +
        "payload_json = json_set(payload_json,'$.provider_message_id',?), " +
        "updated_at = unixepoch() WHERE id = ? AND account_id = ? " +
        "AND channel = ? AND status = 'queued'",
        [ok ? 'sent' : 'failed', ok ? null : String(errorCode || 'unknown').slice(0, 100),
          providerMessageId, id, accountId, channel],
      ).run();
      if (Number(result?.meta?.changes || 0) !== 1) throw new Error('outbox_state_transition_failed');
    },
    // ---- channel-neutral operations (iMessage and other host-delivered channels) ----
    async enqueueChannel({ channel, accountId, recipientAccountId = null, to, subject = null, body,
      payload = {}, sourceId = null, eventType, createdBy = 'system' }) {
      if (!channel || channel === 'email') throw new TypeError('use_enqueue_for_email');
      const id = newId();
      await exec(
        'INSERT INTO notification_outbox ' +
        '(id, account_id, recipient_account_id, channel, to_address, subject, body_text, ' +
        'payload_json, status, source_id, event_type, created_by) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
        [id, accountId, recipientAccountId, channel, to, subject, body,
          JSON.stringify(payload), sourceId, eventType, createdBy],
      ).run();
      return id;
    },
    // Claim up to `limit` pending rows for delivery. Each row moves pending -> queued
    // with a compare-and-set, so two pumps never deliver the same message.
    async claimPending({ channel, accountId, limit = 10 }) {
      const candidates = await db.prepare(
        "SELECT id, account_id, to_address, subject, body_text, payload_json, event_type, attempts, max_attempts " +
        "FROM notification_outbox WHERE account_id = ? AND channel = ? AND status = 'pending' " +
        'AND attempts < max_attempts ORDER BY created_at ASC, rowid ASC LIMIT ?',
      ).bind(accountId, channel, Math.min(Math.max(1, limit | 0), 50)).all();
      const rows = candidates?.results || [];
      const claimed = [];
      for (const row of rows) {
        if (await this.start({ id: row.id, accountId, channel })) claimed.push({ ...row, attempts: row.attempts + 1 });
      }
      return claimed;
    },
    // Return a claimed row to pending without spending an attempt (a permission
    // problem is not the message's fault).
    async release({ id, accountId, channel, errorCode }) {
      const result = await exec(
        "UPDATE notification_outbox SET status = 'pending', attempts = MAX(attempts - 1, 0), last_error = ?, " +
        "updated_at = unixepoch() WHERE id = ? AND account_id = ? AND channel = ? AND status = 'queued'",
        [String(errorCode || 'blocked').slice(0, 100), id, accountId, channel],
      ).run();
      return Number(result?.meta?.changes || 0) === 1;
    },
    // Delivery failed: retry while attempts remain, then fail for good.
    async fail({ id, accountId, channel, errorCode }) {
      const result = await exec(
        "UPDATE notification_outbox SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END, " +
        'last_error = ?, updated_at = unixepoch() WHERE id = ? AND account_id = ? AND channel = ? ' +
        "AND status = 'queued'",
        [String(errorCode || 'unknown').slice(0, 100), id, accountId, channel],
      ).run();
      return Number(result?.meta?.changes || 0) === 1;
    },
    // ---- approval ask/answer bookkeeping (decision SSOT stays on agentsam_approval_queue) ----
    async findApprovalByToken({ accountId, channel, token }) {
      const row = await exec(
        'SELECT id, account_id, to_address, status, payload_json FROM notification_outbox ' +
        "WHERE account_id = ? AND channel = ? AND event_type = 'approval.request' " +
        "AND json_extract(payload_json, '$.token') = ? LIMIT 1",
        [accountId, channel, token],
      ).first();
      if (!row) return null;
      let payload = {};
      try { payload = JSON.parse(row.payload_json); } catch { /* corrupt payload is treated as empty */ }
      return { ...row, payload };
    },
    // Atomically claim the one allowed decision for an ask. Returns false if
    // someone already answered it.
    async recordDecision({ id, accountId, decision, via }) {
      const result = await exec(
        "UPDATE notification_outbox SET payload_json = json_set(payload_json, '$.decision', ?, '$.decided_via', ?, " +
        "'$.decided_at', unixepoch()), updated_at = unixepoch() WHERE id = ? AND account_id = ? " +
        "AND json_extract(payload_json, '$.decision') IS NULL",
        [decision, via, id, accountId],
      ).run();
      return Number(result?.meta?.changes || 0) === 1;
    },
    async clearDecision({ id, accountId }) {
      await exec(
        "UPDATE notification_outbox SET payload_json = json_remove(payload_json, '$.decision', '$.decided_via', " +
        "'$.decided_at'), updated_at = unixepoch() WHERE id = ? AND account_id = ?",
        [id, accountId],
      ).run();
    },
    async get({ id, accountId }) {
      const row = await exec(
        'SELECT id, account_id, channel, status, attempts, max_attempts, last_error, ' +
        'created_at, updated_at FROM notification_outbox WHERE id = ? AND account_id = ? LIMIT 1',
        [id, accountId],
      ).first();
      return row || null;
    },
  });
}
