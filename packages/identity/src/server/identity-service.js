import { AUTH_COOKIE_NAME, SESSION_POLICY } from '../core/constants.js';
import { validateNewPassword } from '../core/password-policy.js';
import { hashPassword, verifyPassword } from '../core/password-crypto.js';
import { jsonResponse } from '../core/http-json.js';
import { resolvePostAuthDestination } from './post-auth.js';
import { IdentityRoutingError } from '../contracts/identity-store.js';
import { newAuthUserId } from '../adapters/cloudflare-d1/ids.js';

/**
 * @typedef {import('../contracts/identity-store.js').IdentityStore} IdentityStore
 */

/**
 * Server-side identity orchestration (Worker / Node). No secrets in client bundle.
 * Hosts must supply `app` + `routeRegistry` — no platform "/" fallback.
 *
 * @param {{
 *   adapter: IdentityStore,
 *   cookieName?: string,
 *   app: { id: string },
 *   routeRegistry: ReturnType<import('../contracts/route-projection.js').createRouteRegistry>,
 * }} config
 */
export function createIdentityService(config) {
  const adapter = config.adapter;
  if (!adapter) throw new Error('identity_service_requires_adapter');
  const cookieName = config.cookieName || AUTH_COOKIE_NAME;
  const app = config.app || null;
  const routeRegistry = config.routeRegistry || null;
  if (!app?.id || !routeRegistry) {
    throw new IdentityRoutingError(
      'AUTH_APP_UNRESOLVED',
      'createIdentityService requires app + routeRegistry (no platform fallback)',
    );
  }
  routeRegistry.assertAuthCapable(app.id);

  function resolvePostLoginPath(nextPath) {
    return resolvePostAuthDestination({
      transaction: { return_to: nextPath, app_id: app.id },
      app,
      routeRegistry,
    });
  }

  function sessionCookieHeader(sessionId, requestUrl, maxAge = SESSION_POLICY.browser.ttlSeconds) {
    const secure = new URL(requestUrl).protocol === 'https:';
    const parts = [
      `${cookieName}=${sessionId}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAge}`,
    ];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  function parseSessionId(cookieHeader) {
    if (!cookieHeader) return null;
    const match = String(cookieHeader).match(new RegExp(`(?:^|;\\s*)${cookieName}=([^;]+)`));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function parseBearerSessionId(authorization) {
    const match = String(authorization || '').match(/^Bearer\s+([^\s]+)$/i);
    return match ? match[1] : null;
  }

  function isActiveUser(user) {
    if (!user) return false;
    if (Object.prototype.hasOwnProperty.call(user, 'status') && user.status !== 'active') return false;
    if (Object.prototype.hasOwnProperty.call(user, 'account_status') && user.account_status !== 'active') return false;
    return true;
  }

  return Object.freeze({
    cookieName,
    app,
    routeRegistry,
    defaultRedirect: resolvePostLoginPath(null),

    async signup({ email, password, displayName, sessionType = 'browser', authContext = {} }) {
      const normalized = String(email || '').trim().toLowerCase();
      if (!normalized || !password) {
        return { ok: false, error: 'email_and_password_required' };
      }
      const validation = validateNewPassword(password);
      if (!validation.ok) return validation;
      const existing = await adapter.findUserByEmail(normalized);
      if (existing) return { ok: false, error: 'email_already_registered' };
      const { saltHex, hashHex } = await hashPassword(password);
      const user = await adapter.createUser({
        email: normalized,
        passwordHash: hashHex,
        salt: saltHex,
        displayName: displayName || normalized.split('@')[0],
      });
      const accountId = user.default_account_id || user.id;
      const session = await adapter.createSession({
        userId: user.id,
        accountId,
        email: user.email,
        displayName: user.display_name,
        provider: 'email',
        type: sessionType,
        authContext,
      });
      return { ok: true, user, accountId, session, sessionId: session.id };
    },

    async loginWithPassword({ email, password, sessionType = 'browser', authContext = {} }) {
      const normalized = String(email || '').trim().toLowerCase();
      const user = await adapter.findUserByEmail(normalized);
      if (!isActiveUser(user) || !user?.password_hash || !user?.salt || user.password_hash === 'oauth') {
        return { ok: false, error: 'Invalid Identity or Access Key' };
      }
      const valid = await verifyPassword(password, user.salt, user.password_hash);
      if (!valid) return { ok: false, error: 'Invalid Identity or Access Key' };
      const accountId = user.default_account_id || user.id;
      const session = await adapter.createSession({
        userId: user.id,
        accountId,
        email: user.email,
        displayName: user.display_name,
        provider: 'email',
        type: sessionType,
        authContext,
      });
      return { ok: true, user, accountId, session, sessionId: session.id };
    },

    async sessionFromRequest(request) {
      // One auth_sessions spine, two transports: desktop/CLI present the
      // session as a bearer token, the browser as a cookie. A stale or
      // non-session bearer (revoked desktop session, aak_*/brk_* API key)
      // must not mask a valid browser cookie, and vice versa — try every
      // presented credential, explicit bearer first, and accept the first
      // that resolves to a live session for an active user. user123 never
      // has to know which transport went stale to stay signed in.
      const presented = [
        parseBearerSessionId(request.headers.get('Authorization')),
        parseSessionId(request.headers.get('Cookie')),
      ].filter((value, index, all) => value && all.indexOf(value) === index);
      for (const sessionId of presented) {
        const session = await adapter.getSession(sessionId);
        if (!session) continue;
        const user = await adapter.findUserById(session.user_id);
        if (!isActiveUser(user)) continue;
        try {
          await adapter.markSessionVerified?.({ session, user, request });
        } catch {
          // First-use telemetry is non-blocking; session authentication remains authoritative.
        }
        return { session, user, sessionId };
      }
      return null;
    },

    async logout(request) {
      // Revoke every presented session, not just the first transport:
      // signing out on desktop must not leave the browser cookie session
      // (or the reverse) silently alive on the same auth_sessions spine.
      const presented = [
        parseBearerSessionId(request.headers.get('Authorization')),
        parseSessionId(request.headers.get('Cookie')),
      ].filter((value, index, all) => value && all.indexOf(value) === index);
      for (const sessionId of presented) {
        await adapter.revokeSession(sessionId, 'logout');
      }
      return { ok: true };
    },

    async provisionOAuthUser({ provider, providerSubject, email, displayName, sessionType, authContext = {} }) {
      let user = await adapter.findUserByProvider(provider, providerSubject);
      if (!user && email) {
        user = await adapter.findUserByEmail(email);
        // An OpenAI-verified address can match an existing account once AgentSam
        // has verified ownership of that address on the local account as well.
        if (provider === 'openai' && user && !(await adapter.hasVerifiedEmail?.(user.id, email))) {
          throw Object.assign(new Error('openai_email_verification_required'), { code: 'openai_email_verification_required' });
        }
        // Workspace-controlled IdPs may never claim an existing account by email.
        if (user && provider.startsWith('sso:')) {
          throw Object.assign(new Error('sso_explicit_link_required'), { code: 'sso_explicit_link_required' });
        }
      }
      if (user && !isActiveUser(user)) {
        const error = new Error('account_not_active');
        error.code = 'account_not_active';
        throw error;
      }
      if (!user) {
        if (provider === 'openai' && !email) {
          throw Object.assign(new Error('openai_email_verification_required'), { code: 'openai_email_verification_required' });
        }
        user = await adapter.createUser({
          ...(provider === 'openai' ? { emailVerified: true } : {}),
          email: email || `${providerSubject}@${provider}.oauth`,
          displayName: displayName || email || providerSubject,
          passwordHash: null,
          salt: null,
        });
      }
      // A returning SSO identity already has an immutable subject binding.
      // New bindings use the adapter's insert-only SSO behavior.
      await adapter.upsertProviderIdentity({
        accountId: user.id,
        provider,
        providerSubject,
        email: user.email,
      });
      const accountId = user.default_account_id || user.id;
      const session = await adapter.createSession({
        userId: user.id,
        accountId,
        email: user.email,
        displayName: displayName || user.display_name,
        provider,
        providerSubject,
        type: sessionType,
        authContext,
      });
      return { ok: true, authUserId: user.id, accountId, sessionId: session.id, session };
    },

    isNativeSessionRequest(request) {
      const marker = String(request?.headers?.get?.('X-AgentSam-Native-Client') || '').toLowerCase();
      return marker === '1' || marker === 'true' || marker === 'native';
    },

    buildNativeLoginSuccessResponse(result, nextPath) {
      const redirect = resolvePostLoginPath(nextPath);
      return jsonResponse({
        ok: true,
        redirect,
        session_id: result.sessionId,
        account_id: result.accountId || result.session?.account_id || null,
        expires_at: result.session?.expires_at ?? null,
        user: result.user
          ? {
              id: result.user.id,
              email: result.user.email,
              displayName: result.user.display_name ?? null,
            }
          : null,
      });
    },

    buildLoginSuccessResponse(request, sessionId, nextPath) {
      const redirect = resolvePostLoginPath(nextPath);
      return jsonResponse(
        { ok: true, redirect },
        200,
        { 'Set-Cookie': sessionCookieHeader(sessionId, request.url) },
      );
    },

    buildLogoutResponse(request) {
      const secure = new URL(request.url).protocol === 'https:';
      const clear = [
        `${cookieName}=`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        'Max-Age=0',
      ];
      if (secure) clear.push('Secure');
      return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clear.join('; ') });
    },

    parseSessionId,
    sessionCookieHeader,
    resolvePostLoginPath,
  });
}

export { newAuthUserId };
