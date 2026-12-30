import { validateNewPassword } from '../core/password-policy.js';

/**
 * D1-backed password recovery for the hosted IAM-compatible identity store.
 * Only an HMAC of the short-lived code is persisted; the raw code is emailed once.
 */

const DEFAULT_TTL_SECONDS = 15 * 60;
const DEFAULT_MAX_ATTEMPTS = 8;
const MAX_REQUESTS_PER_HOUR = 3;
const REQUEST_WINDOW_SECONDS = 60 * 60;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function randomSixDigitCode() {
  const values = new Uint32Array(1);
  do { crypto.getRandomValues(values); } while (values[0] >= 4294000000);
  return String(values[0] % 1000000).padStart(6, '0');
}

function randomId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, '0')).join('');
}

function safeEqual(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return mismatch === 0;
}

/** Derive a purpose-specific HMAC key from the Worker root secret using HKDF. */
export async function createPasswordResetCodeHasher(rootSecret) {
  const secret = String(rootSecret || '');
  if (!secret) throw new Error('password_reset_hmac_secret_required');
  const material = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'],
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('agentsam.identity.recovery.v1'),
      info: new TextEncoder().encode('password-reset-code-hmac'),
    },
    material,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign'],
  );
  return async ({ email, attemptId, code }) => {
    const payload = `agentsam.identity.password-reset.v1\n${attemptId}\n${email}\n${code}`;
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
    return hex(signature);
  };
}

function changedRows(result) {
  const value = result?.meta?.changes ?? result?.changes ?? result?.meta?.rows_written ?? 0;
  return Number(value) || 0;
}

/**
 * @param {{
 *   db: { prepare: Function, batch: Function },
 *   findEligibleUser: (email: string) => Promise<{ id: string, email: string, name?: string|null }|null>,
 *   hashPassword: (password: string) => Promise<{ saltHex: string, hashHex: string }>,
 *   hashCode: (input: { email: string, attemptId: string, code: string }) => Promise<string>,
 *   sendResetEmail: (args: { email: string, name: string, code: string }) => Promise<void>,
 *   ttlSec?: number,
 *   maxAttempts?: number,
 * }} config
 */
export function createD1PasswordResetService(config) {
  const db = config.db;
  const ttlSec = config.ttlSec ?? DEFAULT_TTL_SECONDS;
  const maxAttempts = config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!db?.prepare || typeof db.batch !== 'function') {
    throw new Error('d1_password_reset_requires_d1_batch');
  }
  if (typeof config.hashCode !== 'function') throw new Error('password_reset_code_hasher_required');

  return Object.freeze({
    async requestReset({ email }) {
      const normalized = normalizeEmail(email);
      if (!normalized || !normalized.includes('@')) return { ok: true };

      const user = await config.findEligibleUser(normalized);
      // Do not disclose whether an account exists.
      if (!user?.id) return { ok: true };

      const now = Math.floor(Date.now() / 1000);
      const recent = await db.prepare(
        `SELECT COUNT(*) AS count FROM identity_recovery_attempts
         WHERE lower(email) = ? AND channel = 'email' AND purpose = 'password_reset'
           AND created_at > ?`,
      ).bind(normalized, now - REQUEST_WINDOW_SECONDS).first();
      if (Number(recent?.count || 0) >= MAX_REQUESTS_PER_HOUR) return { ok: true };

      const attemptId = randomId('recovery');
      const code = randomSixDigitCode();
      const codeHash = await config.hashCode({ email: normalized, attemptId, code });
      const expiresAt = now + ttlSec;
      await db.batch([
        db.prepare(
          `UPDATE identity_recovery_attempts
           SET status = 'superseded', updated_at = ?
           WHERE lower(email) = ? AND channel = 'email' AND purpose = 'password_reset' AND status = 'pending'`,
        ).bind(now, normalized),
        db.prepare(
          `INSERT INTO identity_recovery_attempts
           (id, user_id, email, channel, purpose, code_hash, status, attempt_count, expires_at, metadata_json, created_at, updated_at)
           VALUES (?, ?, ?, 'email', 'password_reset', ?, 'pending', 0, ?, '{}', ?, ?)`,
        ).bind(attemptId, user.id, normalized, codeHash, expiresAt, now, now),
      ]);

      try {
        await config.sendResetEmail({ email: user.email || normalized, name: user.name || 'there', code });
      } catch (error) {
        await db.prepare(
          `UPDATE identity_recovery_attempts SET status = 'delivery_failed', updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        ).bind(Math.floor(Date.now() / 1000), attemptId).run();
        throw error;
      }
      return { ok: true };
    },

    async confirmReset({ email, code, password, confirmPassword }) {
      const normalized = normalizeEmail(email);
      const normalizedCode = String(code || '').replace(/\s/g, '');
      const nextPassword = password ?? '';
      const confirmation = confirmPassword ?? password ?? '';
      if (!normalized || !/^\d{6}$/.test(normalizedCode) || !nextPassword) {
        return { ok: false, error: 'Email, code, and password required', status: 400 };
      }
      if (nextPassword !== confirmation) {
        return { ok: false, error: 'Passwords do not match', status: 400 };
      }
      const validation = validateNewPassword(nextPassword);
      if (!validation.ok) return { ok: false, error: validation.message, code: validation.error, status: 400 };

      const now = Math.floor(Date.now() / 1000);
      const attempt = await db.prepare(
        `SELECT id, user_id, code_hash, attempt_count, expires_at
         FROM identity_recovery_attempts
         WHERE lower(email) = ? AND channel = 'email' AND purpose = 'password_reset' AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
      ).bind(normalized).first();
      if (!attempt) {
        return { ok: false, error: 'Code expired or invalid. Request a new code.', status: 400 };
      }
      if (!Number.isFinite(Number(attempt.expires_at)) || Number(attempt.expires_at) <= now) {
        await db.prepare(
          `UPDATE identity_recovery_attempts SET status = 'expired', updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        ).bind(now, attempt.id).run();
        return { ok: false, error: 'Code expired. Request a new code.', status: 400 };
      }
      if (Number(attempt.attempt_count || 0) >= maxAttempts) {
        await db.prepare(
          `UPDATE identity_recovery_attempts SET status = 'locked', updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        ).bind(now, attempt.id).run();
        return { ok: false, error: 'Too many attempts. Request a new code.', status: 429 };
      }

      const candidateHash = await config.hashCode({
        email: normalized,
        attemptId: attempt.id,
        code: normalizedCode,
      });
      if (!safeEqual(candidateHash, attempt.code_hash)) {
        const nextAttempt = Number(attempt.attempt_count || 0) + 1;
        await db.prepare(
          `UPDATE identity_recovery_attempts
           SET attempt_count = attempt_count + 1,
               status = CASE WHEN attempt_count + 1 >= ? THEN 'locked' ELSE 'pending' END,
               updated_at = ?
           WHERE id = ? AND status = 'pending' AND attempt_count < ? AND expires_at > ?`,
        ).bind(maxAttempts, now, attempt.id, maxAttempts, now).run();
        return nextAttempt >= maxAttempts
          ? { ok: false, error: 'Too many attempts. Request a new code.', status: 429 }
          : { ok: false, error: 'Invalid code', status: 400 };
      }

      const user = await config.findEligibleUser(normalized);
      if (!user?.id || user.id !== attempt.user_id) {
        await db.prepare(
          `UPDATE identity_recovery_attempts SET status = 'superseded', updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        ).bind(now, attempt.id).run();
        return { ok: false, error: 'Account not eligible for password reset', status: 400 };
      }

      const { saltHex, hashHex } = await config.hashPassword(nextPassword);
      const claim = JSON.stringify({ claim_nonce: randomId('claim') });
      // D1 batch is a transaction. The nonce binds the password/session updates to
      // the single successful pending->consumed claim, preventing concurrent reuse.
      const results = await db.batch([
        db.prepare(
          `UPDATE identity_recovery_attempts
           SET status = 'consumed', metadata_json = ?, updated_at = ?
           WHERE id = ? AND status = 'pending' AND expires_at > ?
             AND attempt_count < ? AND code_hash = ?`,
        ).bind(claim, now, attempt.id, now, maxAttempts, candidateHash),
        db.prepare(
          `UPDATE auth_users SET password_hash = ?, salt = ?, updated_at = ?
           WHERE id = ? AND status = 'active'
             AND EXISTS (SELECT 1 FROM identity_recovery_attempts
                         WHERE id = ? AND status = 'consumed' AND metadata_json = ?)`,
        ).bind(hashHex, saltHex, now, user.id, attempt.id, claim),
        db.prepare(
          `UPDATE accounts SET updated_at = ? WHERE id = ? AND status = 'active'
           AND EXISTS (SELECT 1 FROM identity_recovery_attempts
                       WHERE id = ? AND status = 'consumed' AND metadata_json = ?)`,
        ).bind(now, user.accountId || user.id, attempt.id, claim),
        db.prepare(
          `UPDATE auth_sessions SET revoked_at = ?, last_active_at = ?, revoke_reason = 'password_reset'
           WHERE user_id = ? AND revoked_at IS NULL
             AND EXISTS (SELECT 1 FROM identity_recovery_attempts
                         WHERE id = ? AND status = 'consumed' AND metadata_json = ?)`,
        ).bind(now, now, user.id, attempt.id, claim),
      ]);
      if (changedRows(results?.[0]) !== 1 || changedRows(results?.[1]) !== 1 || changedRows(results?.[2]) !== 1) {
        return { ok: false, error: 'Code expired or invalid. Request a new code.', status: 400 };
      }
      // An already-committed password reset cannot be rolled back by a notification failure.
      if (typeof config.sendResetCompletedEmail === 'function') {
        try { await config.sendResetCompletedEmail({ email: user.email || normalized, name: user.name }); }
        catch { console.error('[identity] password_reset_notification_failed'); }
      }
      return { ok: true };
    },
  });
}
