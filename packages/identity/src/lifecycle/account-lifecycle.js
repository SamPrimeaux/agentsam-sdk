/**
 * Email verification, account invitations and onboarding state.
 * Authority is the rows themselves (auth_users, account_memberships, agentsam_device_keys);
 * one-time secrets live HMAC-hashed in identity_recovery_attempts, separated by purpose.
 */
const VERIFY = 'email_verify';
const INVITE = 'account_invite';
const VERIFY_TTL = 15 * 60;
const INVITE_TTL = 7 * 24 * 60 * 60;
const MAX_ATTEMPTS = 8;

const now = () => Math.floor(Date.now() / 1000);
const clean = (value) => String(value ?? '').trim();
const normalizeEmail = (value) => clean(value).toLowerCase();
const id = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
const changes = (result) => Number(result?.meta?.changes ?? result?.changes ?? 0);
const no = (error, status = 400) => ({ ok: false, error, status });

function sixDigits() {
  const value = new Uint32Array(1);
  do { crypto.getRandomValues(value); } while (value[0] >= 4294000000);
  return String(value[0] % 1000000).padStart(6, '0');
}

export function createAccountLifecycle({ db, secret, sendEmail, onProgress }) {
  if (!db?.batch || !secret || typeof sendEmail !== 'function') throw new Error('account_lifecycle_not_configured');

  async function hash(...parts) {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signed = await crypto.subtle.sign('HMAC', key, encoder.encode(['agentsam.lifecycle.v1', ...parts].join('\n')));
    return Array.from(new Uint8Array(signed), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  const user = (userId) => db.prepare(
    `SELECT id, email, display_name, is_verified, default_account_id, meta_json FROM auth_users WHERE id = ? AND status = 'active'`,
  ).bind(userId).first();

  const recent = async (column, value, purpose) => Number((await db.prepare(
    `SELECT COUNT(*) AS count FROM identity_recovery_attempts WHERE ${column} = ? AND purpose = ? AND created_at > ?`,
  ).bind(value, purpose, now() - 3600).first())?.count || 0);

  // Progress is a wake-up hint only; it must never fail a committed change.
  const progress = async (userId) => {
    try { await onProgress?.(userId); } catch { console.error('[identity] lifecycle_progress_failed'); }
  };
  const notify = async (message) => {
    try { await sendEmail(message); } catch { console.error('[identity] lifecycle_notification_failed', message.kind); }
  };

  const insert = (rowId, userId, email, purpose, codeHash, ttl, metadata) => db.prepare(
    `INSERT INTO identity_recovery_attempts
     (id, user_id, email, channel, purpose, code_hash, status, attempt_count, expires_at, metadata_json, created_at, updated_at)
     VALUES (?, ?, ?, 'email', ?, ?, 'pending', 0, ?, ?, ?, ?)`,
  ).bind(rowId, userId, email, purpose, codeHash, now() + ttl, JSON.stringify(metadata), now(), now());

  const settle = (rowId, status) => db.prepare(
    `UPDATE identity_recovery_attempts SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
  ).bind(status, now(), rowId).run();

  return Object.freeze({
    async requestEmailVerification(userId) {
      const row = await user(userId);
      if (!row) return no('user_not_found', 404);
      if (row.is_verified === 1) return { ok: true, verified: true };
      const email = normalizeEmail(row.email);
      if (await recent('user_id', userId, VERIFY) >= 3) return no('too_many_requests', 429);
      const attemptId = id('verify');
      const code = sixDigits();
      await db.batch([
        db.prepare(`UPDATE identity_recovery_attempts SET status = 'superseded', updated_at = ?
                    WHERE lower(email) = ? AND purpose = ? AND status = 'pending'`).bind(now(), email, VERIFY),
        insert(attemptId, userId, email, VERIFY, await hash(VERIFY, attemptId, email, code), VERIFY_TTL, {}),
      ]);
      try {
        await sendEmail({ kind: 'signup_verification', email, name: row.display_name, code });
      } catch (error) {
        await settle(attemptId, 'delivery_failed');
        throw error;
      }
      return { ok: true, sent: true };
    },

    async confirmEmail(userId, input) {
      const row = await user(userId);
      if (!row) return no('user_not_found', 404);
      const email = normalizeEmail(row.email);
      const attempt = await db.prepare(
        `SELECT id, code_hash, attempt_count, expires_at FROM identity_recovery_attempts
         WHERE user_id = ? AND email = ? AND purpose = ? AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
      ).bind(userId, email, VERIFY).first();
      if (!attempt || attempt.expires_at <= now()) return no('code_expired_or_invalid');
      // Count the guess before comparing so parallel requests cannot exceed the limit.
      const counted = await db.prepare(
        `UPDATE identity_recovery_attempts SET attempt_count = attempt_count + 1, updated_at = ?
         WHERE id = ? AND status = 'pending' AND attempt_count < ?`,
      ).bind(now(), attempt.id, MAX_ATTEMPTS).run();
      if (changes(counted) !== 1) return no('too_many_attempts', 429);
      if (await hash(VERIFY, attempt.id, email, clean(input).replace(/\s/g, '')) !== attempt.code_hash) return no('invalid_code');
      const results = await db.batch([
        db.prepare(`UPDATE identity_recovery_attempts SET status = 'consumed', updated_at = ?
                    WHERE id = ? AND status = 'pending'`).bind(now(), attempt.id),
        db.prepare(`UPDATE auth_users SET is_verified = 1, verified_at = ? WHERE id = ? AND lower(email) = ?
                    AND EXISTS (SELECT 1 FROM identity_recovery_attempts WHERE id = ? AND status = 'consumed')`)
          .bind(now(), userId, email, attempt.id),
      ]);
      if (changes(results[0]) !== 1 || changes(results[1]) !== 1) return no('code_expired_or_invalid');
      await notify({ kind: 'email_verification_completed', email, name: row.display_name, path: '/', details: { email, reference: attempt.id } });
      await progress(userId);
      return { ok: true, verified: true };
    },

    async createInvitation({ actorId, accountId, email: rawEmail, role: rawRole = 'member', teamId = null }) {
      const email = normalizeEmail(rawEmail);
      const role = clean(rawRole) || 'member';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return no('email_invalid');
      const actor = await db.prepare(
        `SELECT m.role, a.display_name FROM account_memberships m JOIN accounts a ON a.id = m.account_id
         WHERE m.account_id = ? AND m.user_id = ? AND m.status = 'active'`,
      ).bind(accountId, actorId).first();
      const grantable = actor?.role === 'owner' ? ['admin', 'member', 'viewer'] : actor?.role === 'admin' ? ['member', 'viewer'] : [];
      if (!grantable.length) return no('forbidden', 403);
      if (!grantable.includes(role)) return no('role_not_grantable', 403);
      let team = null;
      if (teamId) {
        team = await db.prepare(`SELECT id, name FROM teams WHERE id = ? AND account_id = ?`).bind(teamId, accountId).first();
        if (!team) return no('team_not_found', 404);
      }
      const purpose = `${INVITE}:${accountId}`;
      if (await recent('purpose', purpose, purpose) >= 20) return no('too_many_requests', 429);
      const inviteId = id('invite');
      const token = `${inviteId}.${id('t')}${id('t')}`;
      await db.batch([
        db.prepare(`UPDATE identity_recovery_attempts SET status = 'superseded', updated_at = ?
                    WHERE lower(email) = ? AND purpose = ? AND status = 'pending'`)
          .bind(now(), email, purpose),
        insert(inviteId, null, email, purpose, await hash(INVITE, inviteId, email, token), INVITE_TTL,
          { account_id: accountId, role, team_id: team?.id || null, invited_by: actorId }),
      ]);
      try {
        await sendEmail({
          kind: 'account_invitation', email, path: `/auth/invite?token=${encodeURIComponent(token)}`,
          details: { accountName: actor.display_name, teamName: team?.name, role, email, expiresAt: new Date((now() + INVITE_TTL) * 1000).toISOString() },
        });
      } catch (error) {
        await settle(inviteId, 'delivery_failed');
        throw error;
      }
      return { ok: true, invitationId: inviteId };
    },

    async acceptInvitation({ userId, token }) {
      const row = await user(userId);
      if (!row) return no('user_not_found', 404);
      const email = normalizeEmail(row.email);
      const inviteId = clean(token).split('.')[0];
      const invite = await db.prepare(
        `SELECT id, email, code_hash, expires_at, metadata_json FROM identity_recovery_attempts
         WHERE id = ? AND purpose LIKE ? AND status = 'pending'`,
      ).bind(inviteId, `${INVITE}:%`).first();
      if (!invite || invite.expires_at <= now()) return no('invitation_expired_or_invalid');
      if (invite.email !== email) return no('invitation_for_another_email', 403);
      if (await hash(INVITE, invite.id, email, clean(token)) !== invite.code_hash) return no('invitation_expired_or_invalid');
      const meta = JSON.parse(invite.metadata_json);
      // The inviter must still hold the authority that issued the invitation.
      const inviter = await db.prepare(
        `SELECT role FROM account_memberships WHERE account_id = ? AND user_id = ? AND status = 'active'`,
      ).bind(meta.account_id, meta.invited_by).first();
      if (!(inviter?.role === 'owner' || (inviter?.role === 'admin' && meta.role !== 'admin'))) return no('invitation_revoked', 403);

      const claim = id('claim');
      const claimed = `EXISTS (SELECT 1 FROM identity_recovery_attempts WHERE id = ? AND status = 'consumed' AND json_extract(metadata_json, '$.claim') = ?)`;
      const binds = [invite.id, claim];
      const statements = [
        db.prepare(`UPDATE identity_recovery_attempts SET status = 'consumed', user_id = ?, metadata_json = json_set(metadata_json, '$.claim', ?), updated_at = ?
                    WHERE id = ? AND status = 'pending'`).bind(userId, claim, now(), invite.id),
        // An already active membership keeps its role.
        db.prepare(`INSERT INTO account_memberships (account_id, user_id, role, status, created_at, updated_at)
                    SELECT ?, ?, ?, 'active', ?, ? WHERE ${claimed}
                    ON CONFLICT(account_id, user_id) DO UPDATE SET
                      role = excluded.role, status = 'active', updated_at = excluded.updated_at
                    WHERE account_memberships.status <> 'active'`)
          .bind(meta.account_id, userId, meta.role, now(), now(), ...binds),
      ];
      if (meta.team_id) {
        statements.push(db.prepare(
          `INSERT INTO team_members (id, team_id, account_id, user_id, role, invited_by, status)
           SELECT ?, ?, ?, ?, ?, ?, 'active' WHERE ${claimed}
           ON CONFLICT(team_id, user_id) DO UPDATE SET status = 'active'`,
        ).bind(id('tm'), meta.team_id, meta.account_id, userId, meta.role, meta.invited_by, ...binds));
      }
      // Holding the mailed token proves control of this address.
      statements.push(db.prepare(`UPDATE auth_users SET is_verified = 1, verified_at = COALESCE(verified_at, ?)
                                  WHERE id = ? AND ${claimed}`).bind(now(), userId, ...binds));
      const results = await db.batch(statements);
      if (changes(results[0]) !== 1) return no('invitation_expired_or_invalid');
      const account = await db.prepare(`SELECT display_name FROM accounts WHERE id = ?`).bind(meta.account_id).first();
      await notify({ kind: 'membership_accepted', email, name: row.display_name, path: '/', details: { accountName: account?.display_name, role: meta.role, reference: invite.id } });
      await progress(userId);
      return { ok: true, accountId: meta.account_id };
    },

    /** Explicit, identity-specific consent; never inherit another member's preference. */
    async setOnboardingReminders(userId, enabled) {
      if (typeof enabled !== 'boolean') return no('reminders_boolean_required');
      const result = await db.prepare(
        `UPDATE auth_users SET meta_json = json_set(
          CASE WHEN json_valid(meta_json) THEN
            CASE WHEN json_type(meta_json) = 'object' THEN meta_json ELSE '{}' END
          ELSE '{}' END, '$.onboarding_reminders', json(?))
          WHERE id = ? AND status = 'active'`,
      ).bind(JSON.stringify(enabled), userId).run();
      if (changes(result) !== 1) return no('user_not_found', 404);
      await progress(userId);
      return { ok: true, remindersOptIn: enabled };
    },

    /** Resume point computed from authoritative rows, so setup is never repeated. */
    async onboardingState(userId) {
      const row = await user(userId);
      if (!row) return no('user_not_found', 404);
      const membership = await db.prepare(
        `SELECT m.account_id FROM account_memberships m JOIN accounts a ON a.id = m.account_id
         WHERE m.user_id = ? AND m.status = 'active'
         ORDER BY CASE WHEN m.account_id = ? THEN 0 ELSE 1 END, m.account_id LIMIT 1`,
      ).bind(userId, row.default_account_id || '').first();
      const accountId = membership?.account_id || null;
      let remindersOptIn = false;
      try { remindersOptIn = JSON.parse(row.meta_json || '{}')?.onboarding_reminders === true; } catch { /* opt-in absent */ }
      let deviceConnected = false;
      try {
        deviceConnected = Boolean(await db.prepare(
          `SELECT 1 AS ok FROM agentsam_device_keys k
           JOIN agentsam_plugin_installations i ON i.id = k.installation_id AND i.account_id = k.account_id
           JOIN terminal_connections c ON c.instance_id = i.terminal_instance_id AND c.account_id = i.account_id
           WHERE k.account_id = ? AND k.status = 'active' AND i.installation_kind = 'device'
             AND c.is_active = 1 AND c.health_status = 'healthy' AND c.health_checked_at > ?
           LIMIT 1`,
        ).bind(accountId, now() - 300).first());
      } catch { /* installations without device enrollment */ }
      const steps = [
        { id: 'verify_email', required: true, done: row.is_verified === 1 },
        { id: 'account_membership', required: true, done: Boolean(membership) },
        { id: 'connect_device', required: false, done: deviceConnected },
      ];
      const next = steps.find((step) => step.required && !step.done);
      return { ok: true, accountId, complete: !next, next: next?.id || null, steps, remindersOptIn };
    },
  });
}
