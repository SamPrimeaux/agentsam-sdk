import { SESSION_POLICY, shouldRenewDesktopSession } from '../../core/constants.js';
import { NATIVE_HANDOFF_TTL_SECONDS, SESSION_TYPES } from '../../core/session-policy.js';
import { IdentitySchemaError, IDENTITY_STORE_SCHEMA_VERSION } from '../../contracts/identity-store.js';
import { toUnixSeconds } from '../../core/account-security.js';
import { newAccountIdentityId, newAuthUserId, newSessionId, newAuthEventId, nowUnix } from '../cloudflare-d1/ids.js';
import { createAccountSecurityStore } from '../account-security-store.js';
import { getTableColumns, hasColumn, normalizeRevokeReason, timestampForColumn } from '../column-support.js';
import { DEFAULT_COMPANY_ID, DEFAULT_COMPANY_SLUG, normalizeCompanyRow } from '../../contracts/company.js';

async function runStatements(db, statements) {
  if (typeof db.batch === 'function') return db.batch(statements);
  const results = [];
  for (const statement of statements) results.push(await statement.run());
  return results;
}


/**
 * @typedef {object} D1Database
 * @property {(sql: string) => { bind: (...args: unknown[]) => { first: () => Promise<unknown>, run: () => Promise<unknown>, all: () => Promise<{ results?: unknown[] }> } }} prepare
 */

/**
 * IAM compatibility IdentityStore — maps contract semantics onto hosted/IAM-shaped
 * tables (accounts, auth_users, auth_sessions, identity_oauth_states, company, …).
 * This is NOT the portable identity_* customer schema.
 *
 * @param {D1Database} db
 * @param {{ sessionTtlSeconds?: number }} [options]
 */
async function hashValue(value) {
  const v = String(value || '').trim();
  if (!v) return null;
  const bytes = new TextEncoder().encode(v);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createIamCompatIdentityAdapter(db, options = {}) {
  if (!db?.prepare) {
    throw new Error('iam_compat_identity_adapter_requires_db_binding');
  }
  const sessionTtlSeconds = options.sessionTtlSeconds ?? SESSION_POLICY.browser.ttlSeconds;

  return Object.freeze({
    schemaVersion: IDENTITY_STORE_SCHEMA_VERSION,
    sessionTtlSeconds,
    backend: 'iam-compat',

    /**
     * Append-only authentication and session lifecycle ledger.
     * Raw IPs, user agents, and device IDs are never persisted; identifiers are
     * hashed at the boundary and all auth outcomes use the stable ok|failed set.
     */
    async logAuthEvent({
      userId, accountId, eventType, status = 'ok', provider,
      flowId, sessionId, stage, reasonCode, appId, clientId, clientType,
      deviceIdHash, deviceName, platform, osVersion, appVersion, sdkVersion,
      authMethod, durationMs, requestId, session, capabilities, activity,
      client, metadata, request,
    }) {
      try {
        const ip = request?.headers?.get?.('cf-connecting-ip') || request?.headers?.get?.('x-forwarded-for') || '';
        const ua = request?.headers?.get?.('user-agent') || '';
        const [ipHash, uaHash] = await Promise.all([hashValue(ip), hashValue(ua)]);
        let resolvedAccountId = accountId || null;
        if (!resolvedAccountId && userId) {
          if (await hasColumn(db, 'auth_users', 'default_account_id')) {
            const owner = await db.prepare(
              `SELECT COALESCE(NULLIF(default_account_id, ''), id) AS account_id FROM auth_users WHERE id = ? LIMIT 1`,
            ).bind(userId).first();
            resolvedAccountId = owner?.account_id || null;
          }
          resolvedAccountId ||= userId;
        }
        const outcome = status === 'ok' ? 'ok' : 'failed';
        const eventColumns = await getTableColumns(db, 'auth_event_log');
        const createdAtInfo = eventColumns.get('created_at');
        const observability = {
          account_id: resolvedAccountId, flow_id: flowId || null, session_id: sessionId || null,
          stage: stage || null, reason_code: reasonCode || null, app_id: appId || null,
          client_id: clientId || null, client_type: clientType || null,
          device_id_hash: deviceIdHash || null, device_name: deviceName || null,
          platform: platform || null, os_version: osVersion || null,
          app_version: appVersion || null, sdk_version: sdkVersion || null,
          auth_method: authMethod || null,
          duration_ms: Number.isFinite(Number(durationMs)) ? Math.max(0, Math.floor(Number(durationMs))) : null,
          request_id: requestId || request?.headers?.get?.('cf-ray') || request?.headers?.get?.('x-request-id') || null,
        };
        const envelope = {
          ...(metadata && typeof metadata === 'object' ? metadata : {}),
          ...(session ? { session } : {}), ...(capabilities ? { capabilities } : {}),
          ...(activity ? { activity } : {}), ...(client ? { client } : {}),
          observability,
        };
        const entries = [
          ['id', newAuthEventId()], ['user_id', userId || null], ['event_type', eventType],
          ['status', outcome], ['provider', provider || null], ['metadata_json', JSON.stringify(envelope)],
          ['ip_hash', ipHash], ['user_agent_hash', uaHash],
          ...(createdAtInfo ? [['created_at', timestampForColumn(createdAtInfo, nowUnix())]] : []),
        ];
        const optionalEntries = [
          ['account_id', observability.account_id], ['flow_id', observability.flow_id],
          ['session_id', observability.session_id], ['stage', observability.stage],
          ['reason_code', observability.reason_code], ['app_id', observability.app_id],
          ['client_id', observability.client_id], ['client_type', observability.client_type],
          ['device_id_hash', observability.device_id_hash], ['device_name', observability.device_name],
          ['platform', observability.platform], ['os_version', observability.os_version],
          ['app_version', observability.app_version], ['sdk_version', observability.sdk_version],
          ['auth_method', observability.auth_method], ['duration_ms', observability.duration_ms],
          ['request_id', observability.request_id],
        ];
        for (const [column, value] of optionalEntries) {
          if (eventColumns.has(column)) entries.push([column, value]);
        }
        const columns = entries.map(([column]) => column);
        await db.prepare(
          `INSERT INTO auth_event_log (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ).bind(...entries.map(([, value]) => value)).run();
      } catch (error) {
        // Authentication must remain available, but audit failures must be visible.
        console.error('auth_event_log_write_failed', {
          event_type: eventType || null, stage: stage || null,
          code: error?.code || error?.name || 'unknown',
        });
      }
    },

    /**
     * Account/session activity snapshot for auth receipts (not event outcome).
     * @param {string} userId
     */
    async countAuthActivity(userId) {
      if (!userId) {
        return { loginCount: 0, activeSessionCount: 0, lastLoginAt: null };
      }
      try {
        const logins = await db.prepare(
          `SELECT COUNT(*) AS c, MAX(created_at) AS last_at
           FROM auth_event_log
           WHERE user_id = ? AND event_type = 'login' AND status = 'ok'`,
        ).bind(userId).first();
        const sessions = await db.prepare(
          `SELECT COUNT(*) AS c FROM auth_sessions
           WHERE user_id = ? AND revoked_at IS NULL
             AND CASE
               WHEN substr(CAST(expires_at AS TEXT), 5, 1) = '-' THEN unixepoch(expires_at)
               ELSE CAST(expires_at AS REAL)
             END > ?`,
        ).bind(userId, nowUnix()).first();
        return {
          loginCount: Number(logins?.c || 0),
          activeSessionCount: Number(sessions?.c || 0),
          lastLoginAt: toUnixSeconds(logins?.last_at),
        };
      } catch {
        return { loginCount: 0, activeSessionCount: 0, lastLoginAt: null };
      }
    },

    async findUserByEmail(email) {
      const hasDefaultAccountId = await hasColumn(db, 'auth_users', 'default_account_id');
      const accountIdField = hasDefaultAccountId ? 'u.default_account_id' : 'NULL AS default_account_id';
      const accountJoin = hasDefaultAccountId ? 'COALESCE(u.default_account_id, u.id)' : 'u.id';
      const row = await db.prepare(
        `SELECT u.id, u.email, u.display_name, u.password_hash, u.salt, u.status, ${accountIdField},
                a.status AS account_status, u.created_at, u.updated_at
         FROM auth_users u LEFT JOIN accounts a ON a.id = ${accountJoin}
         WHERE u.email = ? COLLATE NOCASE LIMIT 1`,
      ).bind(String(email || '').trim().toLowerCase()).first();
      return row || null;
    },

    async findUserById(userId) {
      const hasDefaultAccountId = await hasColumn(db, 'auth_users', 'default_account_id');
      const accountIdField = hasDefaultAccountId ? 'u.default_account_id' : 'NULL AS default_account_id';
      const accountJoin = hasDefaultAccountId ? 'COALESCE(u.default_account_id, u.id)' : 'u.id';
      const row = await db.prepare(
        `SELECT u.id, u.email, u.display_name, u.password_hash, u.salt, u.status, ${accountIdField},
                a.status AS account_status, u.created_at, u.updated_at
         FROM auth_users u LEFT JOIN accounts a ON a.id = ${accountJoin}
         WHERE u.id = ? LIMIT 1`,
      ).bind(userId).first();
      return row || null;
    },

    async hasVerifiedEmail(userId, email) {
      const row = await db.prepare(
        'SELECT is_verified FROM auth_users WHERE id = ? AND email = ? COLLATE NOCASE',
      ).bind(userId, email).first();
      return row?.is_verified === 1;
    },

    async createUser({ email, passwordHash, salt, displayName, emailVerified = false, openAIProfile }) {
      const id = newAuthUserId();
      const ts = nowUnix();
      const normalizedEmail = String(email || '').trim().toLowerCase();
      const cleanDisplayName = String(displayName || '').trim() || normalizedEmail.split('@')[0] || 'AgentSam user';
      const hasPassword = Boolean(passwordHash && salt);
      if (Boolean(passwordHash) !== Boolean(salt)) {
        throw new IdentitySchemaError(
          'IDENTITY_PASSWORD_CREDENTIAL_INCOMPLETE',
          'Password hash and salt must be supplied together',
        );
      }
      // The hosted schema requires password_hash and salt to be NOT NULL. OAuth-only
      // users use the established sentinel; the auth router recognizes it as passwordless.
      const storedPasswordHash = hasPassword ? String(passwordHash) : 'oauth';
      const storedSalt = hasPassword ? String(salt) : 'oauth';
      // Hosted D1 requires the login principal before the account insert. The
      // canonical account and its initial owner membership must be created in
      // the same transaction, before any session can be issued.
      if (typeof db.batch !== 'function') {
        throw new IdentitySchemaError('IDENTITY_ATOMIC_PROVISIONING_REQUIRED', 'Hosted account provisioning requires an atomic database batch');
      }
      await db.batch([
        db.prepare(
          `INSERT INTO auth_users (id, email, display_name, password_hash, salt, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
        ).bind(id, normalizedEmail, cleanDisplayName, storedPasswordHash, storedSalt, ts, ts),
        db.prepare(
          `INSERT INTO accounts (id, email, display_name, status, created_at, updated_at)
           VALUES (?, ?, ?, 'active', ?, ?)`,
        ).bind(id, normalizedEmail, cleanDisplayName, ts, ts),
        db.prepare(
          `INSERT INTO account_memberships (account_id, user_id, role, status, created_at, updated_at)
           VALUES (?, ?, 'owner', 'active', ?, ?)`,
        ).bind(id, id, ts, ts),
        db.prepare(`UPDATE auth_users SET default_account_id = ? WHERE id = ?`).bind(id, id),
        ...(openAIProfile ? [
          db.prepare(`UPDATE auth_users SET is_verified = 1, verified_at = ?, name = ? WHERE id = ?`).bind(ts, cleanDisplayName, id),
          db.prepare(`UPDATE accounts SET user_id = ? WHERE id = ?`).bind(id, id),
          db.prepare(`INSERT INTO auth_user_emails (id, email, auth_user_id, kind, is_verified, is_login_enabled) VALUES (?, ?, ?, 'primary', 1, 1)`).bind('aue_' + crypto.randomUUID().replace(/-/g, ''), normalizedEmail, id),
          db.prepare(`INSERT INTO account_identities (id, account_id, provider, provider_subject, email, created_at, updated_at) VALUES (?, ?, 'openai', ?, ?, ?, ?)`).bind(newAccountIdentityId(), id, openAIProfile.subject, normalizedEmail, ts, ts),
        ] : emailVerified ? [db.prepare("UPDATE auth_users SET is_verified = 1, verified_at = ? WHERE id = ?").bind(ts, id)] : []),
      ]);
      return this.findUserById(id);
    },

    async updateUserPassword(userId, passwordHash, salt) {
      const ts = nowUnix();
      await runStatements(db, [
        db.prepare(
          `UPDATE auth_users SET password_hash = ?, salt = ?, updated_at = ? WHERE id = ?`,
        ).bind(passwordHash, salt, ts, userId),
        db.prepare(
          `UPDATE accounts SET updated_at = ? WHERE id = ?`,
        ).bind(ts, userId),
      ]);
    },

    async findOpenAIPersonalAccount(userId) {
      const result = await db.prepare(`SELECT a.id FROM accounts a JOIN account_memberships m ON m.account_id = a.id JOIN auth_users u ON u.id = m.user_id WHERE u.id = ? AND COALESCE(a.user_id, a.id) = u.id AND a.type = 'human' AND a.status = 'active' AND u.status = 'active' AND m.status = 'active' AND m.role = 'owner' LIMIT 2`).bind(userId).all();
      return result.results?.length === 1 ? result.results[0].id : null;
    },

    async findOpenAIEmailConflict(email) {
      return Boolean(await db.prepare(`SELECT 1 AS present FROM auth_users WHERE email = ? COLLATE NOCASE UNION ALL SELECT 1 FROM auth_user_emails WHERE email = ? COLLATE NOCASE UNION ALL SELECT 1 FROM accounts WHERE email = ? COLLATE NOCASE LIMIT 1`).bind(email, email, email).first());
    },

    async findUserByProvider(provider, providerSubject) {
      if (provider === 'openai') {
        return await db.prepare(`SELECT u.id, u.email, u.display_name, u.status, a.status AS account_status, a.id AS openai_account_id FROM account_identities ai JOIN accounts a ON a.id = ai.account_id JOIN account_memberships m ON m.account_id = a.id AND m.role = 'owner' AND m.status = 'active' JOIN auth_users u ON u.id = m.user_id AND u.id = COALESCE(a.user_id, a.id) WHERE ai.provider = 'openai' AND ai.provider_subject = ? AND a.type = 'human' LIMIT 1`).bind(providerSubject).first() || null;
      }
      const hasDefaultAccountId = await hasColumn(db, 'auth_users', 'default_account_id');
      const accountIdField = hasDefaultAccountId ? 'u.default_account_id' : 'NULL AS default_account_id';
      const accountJoin = (provider === 'openai' || provider.startsWith('sso:')) ? 'u.id' : hasDefaultAccountId ? 'COALESCE(u.default_account_id, u.id)' : 'u.id';
      const row = await db.prepare(
        `SELECT u.id, u.email, u.display_name, u.password_hash, u.salt, u.status, ${accountIdField},
                a.status AS account_status, u.created_at, u.updated_at
         FROM account_identities ai
         JOIN accounts a ON a.id = ai.account_id
         JOIN auth_users u ON ${accountJoin} = a.id
         WHERE ai.provider = ? AND ai.provider_subject = ?
         -- Provider identities belong to an account, while several login
         -- principals may share that account. Prefer the principal whose
         -- verified provider email matches the identity record; otherwise use
         -- the canonical account owner, never an arbitrary alias row.
         ORDER BY
           CASE
             WHEN ai.email IS NOT NULL AND lower(trim(u.email)) = lower(trim(ai.email)) THEN 0
             WHEN u.id = a.id THEN 1
             ELSE 2
           END,
           u.id ASC
         LIMIT 1`,
      ).bind(provider, providerSubject).first();
      return row || null;
    },

    async upsertProviderIdentity({ accountId, provider, providerSubject, email }) {
      // Ensure SSOT account row exists (OAuth may create identity before password user).
      const ts = nowUnix();
      const account = await db.prepare(
        `SELECT id FROM accounts WHERE id = ? LIMIT 1`,
      ).bind(accountId).first();
      if (provider === 'openai') {
        const owner = await db.prepare(`SELECT a.id FROM accounts a JOIN account_memberships m ON m.account_id = a.id JOIN auth_users u ON u.id = m.user_id WHERE a.id = ? AND u.id = COALESCE(a.user_id, a.id) AND a.type = 'human' AND a.status = 'active' AND u.status = 'active' AND m.status = 'active' AND m.role = 'owner' LIMIT 1`).bind(accountId).first();
        if (!owner?.id) throw new Error('openai_account_not_active_owner');
      }
      if (!account?.id) {
        const authUser = await this.findUserById(accountId);
        if (!authUser) throw new Error('account_ssot_missing');
        await db.prepare(
          `INSERT INTO accounts (id, email, display_name, status, created_at, updated_at)
           VALUES (?, ?, ?, 'active', ?, ?)`,
        ).bind(
          accountId,
          authUser.email,
          authUser.display_name || String(authUser.email || '').split('@')[0] || 'AgentSam user',
          authUser.created_at || ts,
          ts,
        ).run();
      }

      const existing = await db.prepare(
        `SELECT id, account_id FROM account_identities WHERE provider = ? AND provider_subject = ? LIMIT 1`,
      ).bind(provider, providerSubject).first();
      if (existing?.id) {
        if (provider.startsWith('sso:') || provider === 'openai') {
          if (existing.account_id !== accountId) {
            throw new Error(provider === 'openai' ? 'openai_identity_conflict' : 'sso_identity_conflict');
          }
          return existing.id;
        }
        await db.prepare(
          `UPDATE account_identities SET account_id = ?, email = ?, updated_at = ? WHERE id = ?`,
        ).bind(accountId, email || null, ts, existing.id).run();
        return existing.id;
      }
      const id = newAccountIdentityId();
      await db.prepare(
        `INSERT INTO account_identities (id, account_id, provider, provider_subject, email, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, accountId, provider, providerSubject, email || null, ts, ts).run();
      return id;
    },

    async createSession({
      userId, accountId, email, provider, providerSubject, displayName, type, authContext = {},
    }) {
      const id = newSessionId();
      const ts = nowUnix();
      const desktop = type === SESSION_TYPES.DESKTOP || authContext.clientType === SESSION_TYPES.DESKTOP;
      const sessionType = desktop ? SESSION_TYPES.DESKTOP : SESSION_TYPES.BROWSER;
      const expiresAt = ts + (desktop ? SESSION_POLICY.desktop.ttlSeconds : sessionTtlSeconds);
      let resolvedAccountId = accountId || null;
      if (!resolvedAccountId && await hasColumn(db, 'auth_users', 'default_account_id')) {
        try {
          const owner = await db.prepare(
            `SELECT COALESCE(NULLIF(default_account_id, ''), id) AS account_id FROM auth_users WHERE id = ? LIMIT 1`,
          ).bind(userId).first();
          resolvedAccountId = owner?.account_id || null;
        } catch { /* retain the user fallback for older IAM schemas */ }
      }
      resolvedAccountId ||= userId || null;

      const sessionColumns = await getTableColumns(db, 'auth_sessions');
      const createdAtInfo = sessionColumns.get('created_at');
      const entries = [
        ['id', id], ['user_id', userId], ['email', email || null],
        ['provider', provider || 'email'], ['provider_subject', providerSubject || null],
        ['display_name', displayName || null], ['expires_at', expiresAt],
        ...(createdAtInfo ? [['created_at', timestampForColumn(createdAtInfo, ts)]] : []),
        ['last_active_at', ts], ['type', sessionType],
        ['account_id', resolvedAccountId], ['auth_flow_id', authContext.flowId || null],
        ['app_id', authContext.appId || null], ['client_id', authContext.clientId || null],
        ['device_id_hash', authContext.deviceIdHash || null], ['device_name', authContext.deviceName || null],
        ['platform', authContext.platform || null], ['os_version', authContext.osVersion || null],
        ['app_version', authContext.appVersion || null], ['sdk_version', authContext.sdkVersion || null],
        ['auth_method', authContext.authMethod || 'password'],
      ];
      const columns = [];
      const values = [];
      for (const [column, value] of entries) {
        if (['id', 'user_id', 'expires_at', 'created_at'].includes(column) || sessionColumns.has(column)) {
          columns.push(column);
          values.push(value);
        }
      }
      await db.prepare(
        `INSERT INTO auth_sessions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ).bind(...values).run();
      try {
        const activityAccountId = resolvedAccountId || userId;
        if (activityAccountId && await hasColumn(db, 'accounts', 'last_active_at')) {
          await db.prepare(`UPDATE accounts SET last_active_at = ? WHERE id = ?`).bind(ts, activityAccountId).run();
        }
      } catch { /* account activity is secondary to session creation */ }
      return {
        id, type: sessionType, user_id: userId, account_id: resolvedAccountId,
        email, provider: provider || 'email', provider_subject: providerSubject || null,
        display_name: displayName || null, auth_flow_id: authContext.flowId || null,
        app_id: authContext.appId || null, client_id: authContext.clientId || null,
        device_id_hash: authContext.deviceIdHash || null, device_name: authContext.deviceName || null,
        platform: authContext.platform || null, os_version: authContext.osVersion || null,
        app_version: authContext.appVersion || null, sdk_version: authContext.sdkVersion || null,
        auth_method: authContext.authMethod || 'password', expires_at: expiresAt,
        created_at: ts, last_active_at: ts, verified_at: null,
      };
    },

    async getSession(sessionId) {
      const optionalColumns = [
        'account_id', 'auth_flow_id', 'app_id', 'client_id', 'device_id_hash', 'device_name',
        'platform', 'os_version', 'app_version', 'sdk_version', 'auth_method', 'verified_at',
      ];
      // The current hosted schema supports this explicit projection. Probe
      // optional columns only if a legacy database rejects that projection;
      // never catch a transport, authorization, or mandatory-column failure.
      const baseColumns = [
        'id', 'user_id', 'email', 'provider', 'provider_subject', 'display_name',
        'expires_at', 'revoked_at', 'created_at', 'last_active_at', 'type',
      ];
      const read = columns => db.prepare(
        `SELECT ${columns.join(', ')} FROM auth_sessions WHERE id = ? LIMIT 1`,
      ).bind(sessionId).first();
      let row;
      try {
        row = await read([...baseColumns, ...optionalColumns]);
      } catch (error) {
        const message = String(error?.message || error);
        const missing = /no such column:\s*(?:auth_sessions\.)?([a-z_][a-z0-9_]*)/i.exec(message)?.[1];
        if (!missing || !optionalColumns.includes(missing)) throw error;
        const presentColumns = await getTableColumns(db, 'auth_sessions');
        row = await read([...baseColumns, ...optionalColumns.filter(column => presentColumns.has(column))]);
      }
      if (!row) return null;
      if (row.revoked_at) return null;
      const now = nowUnix();
      const storedExpiry = row.expires_at;
      const expiresAt = toUnixSeconds(storedExpiry);
      if (expiresAt === null || expiresAt <= now) return null;
      // Hosted auth_sessions stores ISO text on older rows and epoch text on newer rows.
      // Normalize before policy checks so ISO dates cannot bypass expiry or renewal logic.
      row.expires_at = expiresAt;
      if (shouldRenewDesktopSession(row, now)) {
        const renewedExpiresAt = now + SESSION_POLICY.desktop.ttlSeconds;
        await db.prepare(
          `UPDATE auth_sessions
           SET expires_at = ?, last_active_at = ?
           WHERE id = ? AND revoked_at IS NULL AND expires_at = ?`,
        ).bind(renewedExpiresAt, now, sessionId, storedExpiry).run();
        row.expires_at = renewedExpiresAt;
        row.last_active_at = now;
      }
      return row;
    },

    async markSessionVerified({ session, user, request }) {
      try {
        if (!session?.id) return false;
        const ts = nowUnix();
        if (!await hasColumn(db, 'auth_sessions', 'verified_at')) return false;
        const claimed = await db.prepare(
          `UPDATE auth_sessions SET verified_at = ?
           WHERE id = ? AND verified_at IS NULL AND revoked_at IS NULL
           RETURNING id`,
        ).bind(ts, session.id).first();
        if (!claimed?.id) return false;
        await this.logAuthEvent({
          userId: user?.id || session.user_id,
          accountId: session.account_id || user?.default_account_id || null,
          eventType: 'session.verified',
          status: 'ok',
          provider: session.provider,
          flowId: session.auth_flow_id,
          sessionId: session.id,
          stage: 'session_verification',
          appId: session.app_id,
          clientId: session.client_id,
          clientType: session.type,
          deviceIdHash: session.device_id_hash,
          deviceName: session.device_name,
          platform: session.platform,
          osVersion: session.os_version,
          appVersion: session.app_version,
          sdkVersion: session.sdk_version,
          authMethod: session.auth_method,
          request,
        });
        return true;
      } catch (error) {
        console.error('auth_session_verification_audit_failed', { code: error?.code || error?.name || 'unknown' });
        return false;
      }
    },

    async revokeSession(sessionId, reason = 'logout') {
      const ts = nowUnix();
      const normalized = normalizeRevokeReason(reason);
      if (await hasColumn(db, 'auth_sessions', 'revoke_reason')) {
        await db.prepare(
          `UPDATE auth_sessions SET revoked_at = ?, last_active_at = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL`,
        ).bind(ts, ts, normalized, sessionId).run();
      } else {
        await db.prepare(
          `UPDATE auth_sessions SET revoked_at = ?, last_active_at = ? WHERE id = ? AND revoked_at IS NULL`,
        ).bind(ts, ts, sessionId).run();
      }
      return { ok: true, reason: normalized };
    },

    async createOAuthTransaction({ state, provider, codeVerifier, returnTo, redirectTo, appId, ttlSeconds = 600, clientType, nativeChallenge, nativeRedirect, flowId, clientId, deviceIdHash, deviceName, platform, osVersion, appVersion, sdkVersion, authMethod }) {
      if (!appId) {
        throw new IdentitySchemaError(
          'OAUTH_TRANSACTION_APP_ID_REQUIRED',
          'OAuth transactions must include app_id',
        );
      }
      const ts = nowUnix();
      const expiresAt = ts + ttlSeconds;
      try {
        const columns = ['state', 'provider', 'code_verifier', 'redirect_to', 'app_id', 'expires_at', 'created_at'];
        const values = [state, provider, codeVerifier, returnTo ?? redirectTo ?? null, appId, expiresAt, ts];
        const optionalEntries = [
          ['client_type', clientType ?? null],
          ['native_challenge', nativeChallenge ?? null], ['native_redirect', nativeRedirect ?? null],
          ['flow_id', flowId ?? null], ['client_id', clientId ?? null],
          ['device_id_hash', deviceIdHash ?? null], ['device_name', deviceName ?? null],
          ['platform', platform ?? null], ['os_version', osVersion ?? null],
          ['app_version', appVersion ?? null], ['sdk_version', sdkVersion ?? null],
          ['auth_method', authMethod ?? 'oauth'],
        ];
        if (clientType === SESSION_TYPES.DESKTOP) {
          const nativeColumnsReady = await hasColumn(db, 'identity_oauth_states', 'native_challenge')
            && await hasColumn(db, 'identity_oauth_states', 'native_redirect');
          if (!nativeColumnsReady) {
            throw new IdentitySchemaError(
              'IDENTITY_SCHEMA_MIGRATION_REQUIRED',
              'Native OAuth requires identity_oauth_states native challenge columns — apply migration 0017',
            );
          }
        }
        const stateColumns = await getTableColumns(db, 'identity_oauth_states');
        for (const [column, value] of optionalEntries) {
          if (stateColumns.has(column)) {
            columns.push(column);
            values.push(value);
          }
        }
        await db.prepare(
          `INSERT INTO identity_oauth_states (${columns.join(', ')})
           VALUES (${columns.map(() => '?').join(', ')})`,
        ).bind(...values).run();
      } catch (err) {
        throw new IdentitySchemaError(
          'IDENTITY_SCHEMA_MIGRATION_REQUIRED',
          'identity_oauth_states.app_id required — apply migration 0015 (no silent pre-app_id fallback)',
          { cause: String(err?.message || err) },
        );
      }
    },

    /** @deprecated Use createOAuthTransaction */
    async saveOAuthState(input) {
      return this.createOAuthTransaction(input);
    },

    async consumeOAuthTransaction(state, expected = null) {
      let row;
      try {
        // Claim state once. SELECT followed by DELETE allowed two concurrent callbacks
        // to exchange the same authorization code and mint duplicate sessions.
        row = await db.prepare(
          `DELETE FROM identity_oauth_states WHERE state = ?${expected ? ' AND provider = ? AND app_id = ?' : ''} RETURNING *`,
        ).bind(...(expected ? [state, expected.provider, expected.appId] : [state])).first();
      } catch (err) {
        throw new IdentitySchemaError(
          'IDENTITY_SCHEMA_MIGRATION_REQUIRED',
          'identity_oauth_states.app_id column missing — apply migration 0015',
          { cause: String(err?.message || err) },
        );
      }
      if (!row) return null;
      const expiresAt = toUnixSeconds(row.expires_at);
      if (expiresAt === null || expiresAt <= nowUnix()) return null;
      if (!row.app_id) {
        throw new IdentitySchemaError(
          'IDENTITY_SCHEMA_MIGRATION_REQUIRED',
          'OAuth transaction missing app_id — refuse silent pre-app_id semantics',
        );
      }
      return {
        state: row.state,
        provider: row.provider,
        code_verifier: row.code_verifier,
        redirect_to: row.redirect_to,
        return_to: row.redirect_to,
        app_id: row.app_id,
        client_type: row.client_type ?? null,
        native_challenge: row.native_challenge ?? null,
        native_redirect: row.native_redirect ?? null,
        flow_id: row.flow_id ?? null,
        client_id: row.client_id ?? null,
        device_id_hash: row.device_id_hash ?? null,
        device_name: row.device_name ?? null,
        platform: row.platform ?? null,
        os_version: row.os_version ?? null,
        app_version: row.app_version ?? null,
        sdk_version: row.sdk_version ?? null,
        auth_method: row.auth_method ?? 'oauth',
        expires_at: expiresAt,
        created_at: row.created_at,
      };
    },

    /** @deprecated Use consumeOAuthTransaction */
    async consumeOAuthState(state, expected) {
      return this.consumeOAuthTransaction(state, expected);
    },

    /** Single-use desktop session pickup (migration 0017). Only the code's sha256 is stored. */
    async createNativeHandoff({ handoffHash, sessionId, challenge, flowId, ttlSeconds = NATIVE_HANDOFF_TTL_SECONDS }) {
      const ts = nowUnix();
      const columns = ['handoff_hash', 'session_id', 'challenge', 'expires_at', 'created_at'];
      const values = [handoffHash, sessionId, challenge, ts + ttlSeconds, ts];
      if (await hasColumn(db, 'identity_native_handoffs', 'flow_id')) {
        columns.push('flow_id');
        values.push(flowId || null);
      }
      await db.prepare(
        `INSERT INTO identity_native_handoffs (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ).bind(...values).run();
    },

    /** Atomically claim an unexpired, unconsumed handoff; null if none. */
    async consumeNativeHandoff(handoffHash) {
      const ts = nowUnix();
      const flowColumn = await hasColumn(db, 'identity_native_handoffs', 'flow_id') ? ', flow_id' : '';
      const row = await db.prepare(
        `UPDATE identity_native_handoffs SET consumed_at = ?
         WHERE handoff_hash = ? AND consumed_at IS NULL AND expires_at > ?
         RETURNING session_id, challenge${flowColumn}`,
      ).bind(ts, handoffHash, ts).first();
      return row || null;
    },

    async getCompanyBySlug(slug = DEFAULT_COMPANY_SLUG) {
      const row = await db.prepare(
        `SELECT id, slug, name, legal_name, logo_url, favicon_url, primary_color, auth_bg_color,
                support_email, website_url, tagline, meta_json, created_at, updated_at
         FROM company WHERE slug = ? LIMIT 1`,
      ).bind(slug).first();
      return normalizeCompanyRow(row);
    },

    /**
     * Resolve portal branding by request host against company.meta.hosts (or website_url host).
     * Product-agnostic — each tenant lists their own hosts in D1.
     * @param {string | null | undefined} hostname
     */
    async getCompanyByHost(hostname) {
      const host = String(hostname || '')
        .trim()
        .toLowerCase()
        .split(':')[0];
      if (!host) return null;
      const { results } = await db.prepare(
        `SELECT id, slug, name, legal_name, logo_url, favicon_url, primary_color, auth_bg_color,
                support_email, website_url, tagline, meta_json, created_at, updated_at
         FROM company`,
      ).all();
      for (const row of results || []) {
        const company = normalizeCompanyRow(row);
        if (!company) continue;
        const hosts = Array.isArray(company.meta?.hosts)
          ? company.meta.hosts.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean)
          : [];
        if (hosts.includes(host)) return company;
        try {
          if (company.websiteUrl) {
            const siteHost = new URL(company.websiteUrl).hostname.toLowerCase();
            if (siteHost && siteHost === host) return company;
          }
        } catch {
          // ignore invalid website_url
        }
      }
      return null;
    },

    async getDefaultCompany() {
      const bySlug = await this.getCompanyBySlug(DEFAULT_COMPANY_SLUG);
      if (bySlug) return bySlug;
      const row = await db.prepare(
        `SELECT id, slug, name, legal_name, logo_url, favicon_url, primary_color, auth_bg_color,
                support_email, website_url, tagline, meta_json, created_at, updated_at
         FROM company WHERE id = ? LIMIT 1`,
      ).bind(DEFAULT_COMPANY_ID).first();
      return normalizeCompanyRow(row);
    },

    async upsertCompany(input) {
      const ts = nowUnix();
      const id = input.id || DEFAULT_COMPANY_ID;
      const slug = input.slug || DEFAULT_COMPANY_SLUG;
      const existing = await db.prepare(`SELECT id FROM company WHERE id = ? OR slug = ? LIMIT 1`)
        .bind(id, slug).first();
      const metaJson = input.meta ? JSON.stringify(input.meta) : (input.metaJson ?? null);
      if (existing?.id) {
        await db.prepare(
          `UPDATE company SET
            slug = ?, name = ?, legal_name = ?, logo_url = ?, favicon_url = ?,
            primary_color = ?, auth_bg_color = ?, support_email = ?, website_url = ?,
            tagline = ?, meta_json = ?, updated_at = ?
           WHERE id = ?`,
        ).bind(
          slug,
          input.name,
          input.legalName ?? null,
          input.logoUrl ?? null,
          input.faviconUrl ?? null,
          input.primaryColor ?? null,
          input.authBgColor ?? null,
          input.supportEmail ?? null,
          input.websiteUrl ?? null,
          input.tagline ?? null,
          metaJson,
          ts,
          existing.id,
        ).run();
        return this.getCompanyBySlug(slug);
      }
      await db.prepare(
        `INSERT INTO company
         (id, slug, name, legal_name, logo_url, favicon_url, primary_color, auth_bg_color,
          support_email, website_url, tagline, meta_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        slug,
        input.name,
        input.legalName ?? null,
        input.logoUrl ?? null,
        input.faviconUrl ?? null,
        input.primaryColor ?? null,
        input.authBgColor ?? null,
        input.supportEmail ?? null,
        input.websiteUrl ?? null,
        input.tagline ?? null,
        metaJson,
        ts,
        ts,
      ).run();
      return this.getCompanyBySlug(slug);
    },

    /**
     * Provider connection / config-ref. Fixture or hosted DB must provide
     * identity_provider_connections (credential_ref only — never raw secrets).
     */
    async upsertProviderConnection({
      userId, provider, credentialRef, grantedScopes = [], expiresAt = null, refreshable = false,
    }) {
      const cleanRef = String(credentialRef || '').trim();
      const cleanProvider = String(provider || '').trim().toLowerCase();
      if (!cleanRef) {
        throw new IdentitySchemaError(
          'PROVIDER_CREDENTIAL_REF_REQUIRED',
          'Provider connections store credential_ref only — never raw secrets',
        );
      }
      if (!userId || !cleanProvider) {
        throw new IdentitySchemaError(
          'PROVIDER_CONNECTION_IDENTITY_REQUIRED',
          'Provider connections require an account and provider identifier',
        );
      }
      const existing = await db.prepare(
        `SELECT id FROM identity_provider_connections WHERE user_id = ? AND provider = ? LIMIT 1`,
      ).bind(userId, cleanProvider).first();
      const ts = nowUnix();
      const scopes = Array.isArray(grantedScopes)
        ? grantedScopes.map((scope) => String(scope || '').trim()).filter(Boolean)
        : [];
      const scopesJson = JSON.stringify([...new Set(scopes)]);
      const expiry = toUnixSeconds(expiresAt);
      if (existing?.id) {
        await db.prepare(
          `UPDATE identity_provider_connections
           SET granted_scopes_json = ?, credential_ref = ?, expires_at = ?, refreshable = ?, updated_at = ?
           WHERE id = ?`,
        ).bind(scopesJson, cleanRef, expiry, refreshable ? 1 : 0, ts, existing.id).run();
        return existing.id;
      }
      const id = `ipc_${crypto.randomUUID().replace(/-/g, '')}`;
      await db.prepare(
        `INSERT INTO identity_provider_connections
         (id, user_id, provider, granted_scopes_json, credential_ref, expires_at, refreshable, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, userId, cleanProvider, scopesJson, cleanRef, expiry, refreshable ? 1 : 0, ts, ts).run();
      return id;
    },

    async getProviderConnection(userId, provider) {
      const row = await db.prepare(
        `SELECT id, user_id, provider, granted_scopes_json, credential_ref, expires_at, refreshable, created_at, updated_at
         FROM identity_provider_connections WHERE user_id = ? AND provider = ? LIMIT 1`,
      ).bind(userId, provider).first();
      if (!row) return null;
      let grantedScopes = [];
      try { grantedScopes = JSON.parse(row.granted_scopes_json || '[]'); } catch { grantedScopes = []; }
      return {
        id: row.id,
        user_id: row.user_id,
        provider: row.provider,
        granted_scopes: grantedScopes,
        credential_ref: row.credential_ref,
        expires_at: toUnixSeconds(row.expires_at),
        refreshable: Boolean(row.refreshable),
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    },

    // Self-service account security over hosted IAM tables. Company branding
    // authority is the platform superadmin flag — never "any signed-in user".
    ...createAccountSecurityStore(db, {
      layout: 'iam-compat',
      async canManageCompany(userId) {
        const row = await db.prepare(
          `SELECT is_superadmin, role FROM auth_users WHERE id = ? LIMIT 1`,
        ).bind(userId).first();
        return Number(row?.is_superadmin || 0) === 1 || ['owner', 'superadmin'].includes(String(row?.role || ''));
      },
    }),
  });
}

/** @deprecated Prefer createIamCompatIdentityAdapter — stable alias for existing call sites. */
export const createCloudflareD1Adapter = createIamCompatIdentityAdapter;
