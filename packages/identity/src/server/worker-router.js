import { OPENAI_CALLBACK_PATH, OPENAI_STATE_PREFIX, openAIAuthorizationUrl, openAINonce, openAITransactionKey, openAIStateCookie, openAIReadBinding, exchangeOpenAIIdentity } from '../providers/openai/oauth.js';
import { createCloudflareD1Adapter, createIamCompatIdentityAdapter } from '../adapters/iam-compat/index.js';
import { createPortableD1IdentityAdapter } from '../adapters/portable-d1/index.js';
import { createIdentityService } from './identity-service.js';
import { jsonResponse } from '../core/http-json.js';
import { validateNewPassword } from '../core/password-policy.js';
import { hashPassword, verifyPassword } from '../core/password-crypto.js';
import { renderIdentityEmail } from '../recovery/identity-email.js';
import { createAccountLifecycle } from '../lifecycle/account-lifecycle.js';
import { handleLifecycleRequest } from '../lifecycle/lifecycle-routes.js';
import { createPasswordResetService } from '../recovery/password-reset.js';
import { createD1PasswordResetService, createPasswordResetCodeHasher } from '../recovery/d1-password-reset.js';
import { getGoogleAuthUrl, exchangeGoogleCode } from '../providers/google/oauth.js';
import { fetchGoogleProfile } from '../providers/google/profile.js';
import { getGithubAuthUrl, exchangeGithubCode } from '../providers/github/oauth.js';
import { fetchGithubProfile } from '../providers/github/profile.js';
import { getCloudflareAuthUrl, exchangeCloudflareCode } from '../providers/cloudflare/oauth.js';
import { fetchCloudflareProfile } from '../providers/cloudflare/profile.js';
import { IDENTITY_ROUTE_IDS } from '../contracts/route-ids.js';
import { IdentityRoutingError } from '../contracts/identity-store.js';
import { parseSsoPath, ssoCredentials, ssoAuthorizationUrl, exchangeSsoCode, fetchSsoProfile, verifySsoIdToken, ssoNonce, ssoStateCookie, ssoStateMatches, emailMatchesDomain } from '../oauth/sso.js';
import { resolveOAuthCredentialLane, GITHUB_OAUTH_CALLBACK_PATH, GITHUB_OAUTH_STATE_PREFIX } from '../oauth/credentials.js';
import {
  AccountCapabilityError,
  BACKUP_CODE_COUNT,
  backupCodeCandidateHashes,
  generateBackupCodes,
  hashBackupCode,
  publicSession,
  validateProfilePatch,
} from '../core/account-security.js';
import {
  GOOGLE_DESKTOP_LOGIN_EXCHANGE_PATH,
  handleGoogleDesktopExchangeRequest,
  handleGoogleDesktopLoginExchangeRequest,
} from '../oauth/goaude.js';
import { iamPlatformOAuthCallback, iamPlatformOAuthStart } from '../oauth/iam-platform.js';
import { pkceChallenge, pkceVerifier, randomOAuthState } from '../oauth/pkce.js';
import {
  attachAuthDeviceCookie,
  authContextFromOAuthTransaction,
  authDeviceCookieHeader,
  authFlowDurationMs,
  resolveAuthClientContext,
} from '../core/auth-observability.js';
import {
  NATIVE_EXCHANGE_PATH,
  finishOAuthLogin,
  handleNativeExchangeRequest,
  isAllowedNativeRedirect,
  parseNativeStart,
  sessionTypeForTransaction,
} from '../oauth/native-handoff.js';

const IAM_COMPAT_PROFILES = new Set(['iam-compat']);
const PORTABLE_D1_PROFILES = new Set(['portable', 'portable-d1']);

/**
 * The deployment chooses its adapter. There is no implicit default: existing
 * hosted installations must opt in to `iam-compat`; portable deployments use
 * `portable-d1`, or pass `options.adapter` (for example a SQLite adapter).
 */
function resolveIdentityAdapter(env, options = {}) {
  if (options.adapter) return options.adapter;
  const profile = String(options.identityProfile || env?.IDENTITY_ADAPTER_PROFILE || '')
    .trim()
    .toLowerCase();
  if (!profile) {
    throw new IdentityRoutingError(
      'AUTH_ADAPTER_PROFILE_REQUIRED',
      'Select an identity adapter: options.adapter, options.identityProfile, or IDENTITY_ADAPTER_PROFILE (portable-d1 | iam-compat).',
    );
  }
  if (PORTABLE_D1_PROFILES.has(profile)) {
    return createPortableD1IdentityAdapter(env.DB, {
      scopeId: options.scopeId,
      mirrorAccounts: options.mirrorAccounts,
    });
  }
  if (IAM_COMPAT_PROFILES.has(profile)) return createIamCompatIdentityAdapter(env.DB);
  throw new IdentityRoutingError('AUTH_ADAPTER_PROFILE_UNKNOWN', `Unknown identity adapter profile: ${profile}`);
}

function resolveLoginPath(identity) {
  return identity.routeRegistry.resolve(identity.app.id, IDENTITY_ROUTE_IDS.LOGIN) || '/auth/login';
}

function resolveKv(env, options = {}) {
  return options.kv || env?.SESSION_CACHE || env?.KV || null;
}

function createIdentityMailer(env, adapter, options) {
  return async (kind, { email, name, code, details, path }) => {
    const company = (options.requestHost && typeof adapter.getCompanyByHost === 'function'
      ? await adapter.getCompanyByHost(options.requestHost).catch(() => null)
      : null) || await adapter.getDefaultCompany().catch(() => null);
    const from = company?.supportEmail;
    if (!from) throw Object.assign(new Error('email_not_configured'), { code: 'email_not_configured' });
    const origin = options.requestOrigin;
    const message = renderIdentityEmail({
      kind, brand: company?.name, from, to: email, name, code, details,
      ...(path && origin ? { actionUrl: new URL(path, origin).href, trustedOrigin: origin } : {}),
    });
    // An explicit host transport is authoritative. Never fall back to Resend
    // after a Cloudflare failure, which could duplicate sends.
    if (typeof options.sendTransactionalEmail === 'function') {
      const receipt = await options.sendTransactionalEmail(message);
      if (receipt?.ok !== true) throw new Error('transactional_email_delivery_unconfirmed');
      return;
    }
    // Compatibility for independently hosted identity deployments using Resend.
    const apiKey = await resolveTransactionalEmailKey(env, company, options);
    if (!apiKey) throw Object.assign(new Error('email_not_configured'), { code: 'email_not_configured' });
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ ...message, from: `${String(company?.name || 'Your App').replace(/[\r\n<>]/g, ' ')} <${from}>`, to: [email] }),
    });
    if (!res.ok) throw new Error(`transactional_email_failed:${res.status}`);
  };
}

function buildPasswordResetService(env, adapter, options = {}) {
  if (options.passwordReset) return options.passwordReset;
  if (!adapter) return null;

  const findEligibleUser = async (email) => {
    const user = await adapter.findUserByEmail(email);
    if (!user) return null;
    if (Object.prototype.hasOwnProperty.call(user, 'status') && user.status !== 'active') return null;
    if (Object.prototype.hasOwnProperty.call(user, 'account_status') && user.account_status !== 'active') return null;
    return {
      id: user.id,
      accountId: user.default_account_id || user.id,
      email: user.email,
      name: user.display_name || user.name || null,
      password_hash: user.password_hash,
    };
  };

  const sendIdentityEmail = createIdentityMailer(env, adapter, options);
  const sendResetEmail = (input) => sendIdentityEmail('password_reset', input);
  const sendResetCompletedEmail = typeof options.sendTransactionalEmail === 'function'
    ? (input) => sendIdentityEmail('password_reset_completed', input) : undefined;

  // The hosted IAM-compatible store already has durable recovery-attempt rows.
  // Use the same production D1 binding and derive a purpose-specific HMAC key
  // from the Worker vault root; no extra KV namespace or second database is needed.
  const recoverySecret = env?.IDENTITY_RECOVERY_HMAC_SECRET || env?.VAULT_MASTER_KEY;
  if (adapter.backend === 'iam-compat' && env?.DB?.batch && recoverySecret) {
    let hasherPromise;
    const hashCode = async (input) => {
      hasherPromise ||= createPasswordResetCodeHasher(recoverySecret);
      return (await hasherPromise)(input);
    };
    return createD1PasswordResetService({
      db: env.DB,
      findEligibleUser,
      hashPassword,
      hashCode,
      sendResetEmail,
      sendResetCompletedEmail,
    });
  }

  const kv = resolveKv(env, options);
  if (!kv) return null;
  return createPasswordResetService({
    kv,
    findEligibleUser,
    hashPassword,
    updatePassword: async (userId, hashHex, saltHex) => {
      await adapter.updateUserPassword(userId, hashHex, saltHex);
    },
    sendResetEmail,
    sendResetCompletedEmail,
  });
}



/**
 * Transactional email credential. The host injects `resolveCredential` (vault-backed,
 * e.g. @inneranimalmedia/agentsam-vault createCredentialResolver) and the company row
 * names WHICH account's vault holds the key via meta.credentials.transactional_email.
 * The env var remains a last-resort compatibility lane, never the product path.
 */
async function resolveTransactionalEmailKey(env, company, options) {
  const ref = company?.meta?.credentials?.transactional_email || null;
  const provider = String(ref?.provider || 'resend').toLowerCase();
  if (typeof options.resolveCredential === 'function') {
    const resolved = await options.resolveCredential({
      provider,
      capability: 'email.transactional',
      accountId: ref?.vault_account_id || null,
      company,
    }).catch((err) => {
      console.error('[identity] credential_resolve_failed', String(err?.message || err).slice(0, 160));
      return null;
    });
    if (resolved?.value) return resolved.value;
  }
  return provider === 'resend' && env?.RESEND_API_KEY ? env.RESEND_API_KEY : null;
}

function accountError(err) {
  if (err instanceof AccountCapabilityError || err?.name === 'AccountCapabilityError') {
    return jsonResponse({ ok: false, error: err.code }, 501);
  }
  throw err;
}

function hasLocalPassword(user) {
  return Boolean(user?.password_hash && user?.salt && user.password_hash !== 'oauth');
}

/**
 * Worker fetch handler for identity API + auth page routing.
 * @param {Request} request
 * @param {{ DB: import('../adapters/cloudflare-d1/index.js').D1Database, ASSETS?: { fetch: (req: Request) => Promise<Response> }, [key: string]: unknown }} env
 * @param {{ identity?: ReturnType<typeof createIdentityService>, brandName?: string, companySlug?: string }} [options]
 *   companySlug — host-app portal branding key into D1 `company.slug` (never product-hardcoded here).
 */
export async function handleIdentityWorkerRequest(request, env, options = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const adapter = resolveIdentityAdapter(env, options);
  if (!options.identity && (!options.app?.id || !options.routeRegistry)) {
    throw new IdentityRoutingError(
      'AUTH_APP_UNRESOLVED',
      'handleIdentityWorkerRequest requires options.app + options.routeRegistry',
    );
  }
  const identity = options.identity || createIdentityService({
    adapter,
    app: options.app,
    routeRegistry: options.routeRegistry,
    cookieName: options.cookieName,
  });
  const loginPath = () => identity.routeRegistry.resolve(identity.app.id, IDENTITY_ROUTE_IDS.LOGIN);
  const signupPath = () => identity.routeRegistry.resolve(identity.app.id, IDENTITY_ROUTE_IDS.SIGNUP)
    || loginPath();
  const resetPath = () => identity.routeRegistry.resolve(identity.app.id, IDENTITY_ROUTE_IDS.RESET)
    || loginPath();
  const passwordReset = buildPasswordResetService(env, adapter, { ...options, requestHost: url.hostname });
  const mailer = createIdentityMailer(env, adapter, { ...options, requestHost: url.hostname, requestOrigin: url.origin });
  const lifecycleDeps = {
    db: adapter?.backend === 'iam-compat' ? env?.DB : null,
    secret: env?.IDENTITY_RECOVERY_HMAC_SECRET || env?.VAULT_MASTER_KEY,
    sendEmail: ({ kind, ...input }) => mailer(kind, input),
    onProgress: options.onLifecycleProgress,
  };
  const lifecycleResponse = await handleLifecycleRequest(request, { identity, loginPath: loginPath(), ...lifecycleDeps });
  if (lifecycleResponse) return lifecycleResponse;

  // ── API: email auth ─────────────────────────────────────────────────────
  if (path === '/api/auth/login' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const clientType = identity.isNativeSessionRequest(request) ? 'desktop' : 'browser';
    const authContext = await resolveAuthClientContext(request, {
      appId: identity.app?.id || null,
      appVersion: identity.app?.version || identity.app?.manifest_version || env.AGENTSAM_APP_VERSION || env.CF_VERSION_METADATA?.id || null,
      sdkVersion: env.AGENTSAM_SDK_VERSION || identity.app?.sdkVersion || null,
      clientType,
      authMethod: 'password',
    });
    await adapter.logAuthEvent({
      eventType: 'auth.started', status: 'ok', provider: 'email',
      ...authContext, stage: 'credential_verification', request,
    });
    const result = await identity.loginWithPassword({
      email: body.email,
      password: body.password,
      sessionType: clientType,
      authContext,
    });
    if (!result.ok) {
      await adapter.logAuthEvent({
        eventType: 'login', status: 'failed', provider: 'email',
        ...authContext, stage: 'credential_verification', reasonCode: 'invalid_credentials', request,
      });
      return jsonResponse({ ok: false, error: result.error }, 401);
    }
    const session = result.session;
    const eventBase = {
      userId: result.user.id, accountId: result.accountId, provider: 'email',
      sessionId: result.sessionId, ...authContext, request,
    };
    await adapter.logAuthEvent({ ...eventBase, eventType: 'login', status: 'ok', stage: 'session_created' });
    const response = identity.isNativeSessionRequest(request)
      ? identity.buildNativeLoginSuccessResponse(result, body.next)
      : attachAuthDeviceCookie(identity.buildLoginSuccessResponse(request, result.sessionId, body.next), authContext, request);
    await adapter.logAuthEvent({
      ...eventBase, eventType: 'session.delivery.issued', status: 'ok', stage: 'session_delivery',
      metadata: { delivery: clientType === 'desktop' ? 'native_bearer' : 'browser_cookie' },
    });
    return response;
  }

  if (path === '/api/auth/signup' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const clientType = identity.isNativeSessionRequest(request) ? 'desktop' : 'browser';
    const authContext = await resolveAuthClientContext(request, {
      appId: identity.app?.id || null,
      appVersion: identity.app?.version || identity.app?.manifest_version || env.AGENTSAM_APP_VERSION || env.CF_VERSION_METADATA?.id || null,
      sdkVersion: env.AGENTSAM_SDK_VERSION || identity.app?.sdkVersion || null,
      clientType,
      authMethod: 'password',
    });
    await adapter.logAuthEvent({
      eventType: 'auth.started', status: 'ok', provider: 'email',
      ...authContext, stage: 'account_creation', request,
    });
    const result = await identity.signup({
      email: body.email,
      password: body.password,
      displayName: body.name || body.displayName,
      sessionType: clientType,
      authContext,
    });
    if (!result.ok) {
      await adapter.logAuthEvent({
        eventType: 'signup', status: 'failed', provider: 'email',
        ...authContext, stage: 'account_creation',
        reasonCode: result.error === 'email_already_registered' ? 'email_already_registered' : 'signup_invalid_input',
        request,
      });
      return jsonResponse({ ok: false, error: result.error, ...(result.message ? { message: result.message } : {}) }, 400);
    }
    const eventBase = {
      userId: result.user.id, accountId: result.accountId, provider: 'email',
      sessionId: result.sessionId, ...authContext, request,
    };
    await adapter.logAuthEvent({ ...eventBase, eventType: 'signup', status: 'ok', stage: 'session_created' });
    // Best effort: signup already committed, and /auth/verify-email can resend.
    if (lifecycleDeps.db?.batch && lifecycleDeps.secret) {
      try {
        await createAccountLifecycle(lifecycleDeps).requestEmailVerification(result.user.id);
        await options.onLifecycleProgress?.(result.user.id);
      } catch { console.error('[identity] signup_verification_failed'); }
    }
    const response = identity.isNativeSessionRequest(request)
      ? identity.buildNativeLoginSuccessResponse(result, body.next)
      : attachAuthDeviceCookie(identity.buildLoginSuccessResponse(request, result.sessionId, body.next), authContext, request);
    await adapter.logAuthEvent({
      ...eventBase, eventType: 'session.delivery.issued', status: 'ok', stage: 'session_delivery',
      metadata: { delivery: clientType === 'desktop' ? 'native_bearer' : 'browser_cookie' },
    });
    return response;
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const sessionCtx = await identity.sessionFromRequest(request).catch(() => null);
    await identity.logout(request);
    await adapter.logAuthEvent({
      userId: sessionCtx?.user?.id,
      accountId: sessionCtx?.session?.account_id || sessionCtx?.user?.default_account_id || null,
      sessionId: sessionCtx?.session?.id || null,
      flowId: sessionCtx?.session?.auth_flow_id || null,
      appId: sessionCtx?.session?.app_id || null,
      clientId: sessionCtx?.session?.client_id || null,
      clientType: sessionCtx?.session?.type || null,
      deviceIdHash: sessionCtx?.session?.device_id_hash || null,
      deviceName: sessionCtx?.session?.device_name || null,
      platform: sessionCtx?.session?.platform || null,
      osVersion: sessionCtx?.session?.os_version || null,
      appVersion: sessionCtx?.session?.app_version || null,
      sdkVersion: sessionCtx?.session?.sdk_version || null,
      authMethod: sessionCtx?.session?.auth_method || null,
      eventType: 'logout', status: 'ok', stage: 'session_revocation', request,
    });
    return identity.buildLogoutResponse(request);
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const ctx = await identity.sessionFromRequest(request);
    if (!ctx) return jsonResponse({ ok: false, error: 'session_required' }, 401);
    return jsonResponse({
      ok: true,
      authenticated: true,
      // Same session truth on every surface: web, desktop and CLI read the
      // auth_sessions row's type/expiry/account from here instead of each
      // guessing. Desktop sessions renew server-side inside the renewal
      // window, so expires_at is the current (possibly just-renewed) value;
      // a 401 is the only signal that means "sign in again".
      expires_at: ctx.session?.expires_at ?? null,
      session: {
        type: ctx.session?.type || 'browser',
        account_id: ctx.session?.account_id || ctx.user.default_account_id || ctx.user.id,
        expires_at: ctx.session?.expires_at ?? null,
        renews_automatically: ctx.session?.type === 'desktop',
      },
      user: {
        id: ctx.user.id,
        // The authenticated login principal can be an IAM alias. Account-scoped
        // consumers must use the selected session account, then the principal's
        // canonical default account, never assume user.id is accounts.id.
        accountId: ctx.session?.account_id || ctx.user.default_account_id || ctx.user.id,
        email: ctx.user.email,
        displayName: ctx.user.display_name,
        hasPassword: Boolean(
          ctx.user.password_hash
          && ctx.user.salt
          && ctx.user.password_hash !== 'oauth'
        ),
      },
    });
  }

  if (path === '/api/auth/password' && method === 'POST') {
    const ctx = await identity.sessionFromRequest(request);
    if (!ctx) return jsonResponse({ ok: false, error: 'session_required' }, 401);

    const body = await request.json().catch(() => ({}));
    const password = body.password ?? body.new_password ?? body.newPassword ?? '';
    const confirmPassword = body.confirm_password ?? body.confirmPassword ?? body.confirm ?? password;

    if (!password) {
      return jsonResponse({ ok: false, error: 'password_required' }, 400);
    }
    if (password !== confirmPassword) {
      return jsonResponse({ ok: false, error: 'passwords_do_not_match' }, 400);
    }
    const validation = validateNewPassword(password);
    if (!validation.ok) return jsonResponse(validation, 400);

    const hasPassword = Boolean(
      ctx.user.password_hash
      && ctx.user.salt
      && ctx.user.password_hash !== 'oauth'
    );
    if (hasPassword) {
      const currentPassword = String(body.current_password ?? body.currentPassword ?? '');
      if (!currentPassword) {
        return jsonResponse({ ok: false, error: 'current_password_required' }, 400);
      }
      const currentValid = await verifyPassword(
        currentPassword,
        ctx.user.salt,
        ctx.user.password_hash,
      );
      if (!currentValid) {
        return jsonResponse({ ok: false, error: 'current_password_invalid' }, 403);
      }
    }

    const { saltHex, hashHex } = await hashPassword(password);
    await adapter.updateUserPassword(ctx.user.id, hashHex, saltHex);
    if (typeof adapter.logAuthEvent === 'function') {
      await adapter.logAuthEvent({
        userId: ctx.user.id,
        eventType: hasPassword ? 'password_change' : 'password_enroll',
        status: 'ok',
        provider: 'email',
        request,
      });
    }
    return jsonResponse({ ok: true, hasPassword: true });
  }

  if (path === '/api/company' && method === 'GET') {
    // Portable: ?slug= → options.companySlug → env override → host match in company.meta.hosts → default
    const slug = String(
      url.searchParams.get('slug')
        || options.companySlug
        || env.IDENTITY_COMPANY_SLUG
        || '',
    ).trim() || undefined;
    let company = null;
    if (slug) {
      company = await adapter.getCompanyBySlug(slug);
    }
    if (!company && typeof adapter.getCompanyByHost === 'function') {
      company = await adapter.getCompanyByHost(url.hostname || request.headers.get('host'));
    }
    if (!company) company = await adapter.getDefaultCompany();
    if (!company) return jsonResponse({ ok: false, error: 'company_not_found' }, 404);
    return jsonResponse({ ok: true, company });
  }

  if (path === '/api/company' && method === 'PATCH') {
    const ctx = await identity.sessionFromRequest(request);
    if (!ctx) return jsonResponse({ ok: false, error: 'session_required' }, 401);
    // Company branding is installation-wide: only its owner may change it.
    const canManage = typeof options.authorizeCompanyWrite === 'function'
      ? await options.authorizeCompanyWrite(ctx)
      : typeof adapter.canManageCompany === 'function'
        ? await adapter.canManageCompany(ctx.user.id)
        : false;
    if (!canManage) return jsonResponse({ ok: false, error: 'company_write_forbidden' }, 403);
    const body = await request.json().catch(() => ({}));
    const company = await adapter.upsertCompany({
      name: body.name,
      legalName: body.legalName,
      logoUrl: body.logoUrl,
      faviconUrl: body.faviconUrl,
      primaryColor: body.primaryColor,
      authBgColor: body.authBgColor,
      supportEmail: body.supportEmail,
      websiteUrl: body.websiteUrl,
      tagline: body.tagline,
      meta: body.meta,
    });
    return jsonResponse({ ok: true, company });
  }

  if (path === '/api/auth/backup-code' && method === 'POST') {
    if (typeof adapter.consumeBackupCode !== 'function') {
      return jsonResponse({ ok: false, error: 'backup_code_not_supported' }, 501);
    }
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '');
    if (!email || !code.trim()) {
      return jsonResponse({ ok: false, error: 'email_and_code_required' }, 400);
    }
    const clientType = identity.isNativeSessionRequest?.(request) ? 'desktop' : 'browser';
    const authContext = await resolveAuthClientContext(request, {
      appId: identity.app?.id || null,
      appVersion: identity.app?.version || identity.app?.manifest_version || env.AGENTSAM_APP_VERSION || env.CF_VERSION_METADATA?.id || null,
      sdkVersion: env.AGENTSAM_SDK_VERSION || identity.app?.sdkVersion || null,
      clientType,
      authMethod: 'backup_code',
    });
    try {
      const user = await adapter.findUserByEmail(email);
      const userActive = user && String(user.status || 'active') === 'active';
      const accountActive = user && (!Object.prototype.hasOwnProperty.call(user, 'account_status')
        || String(user.account_status) === 'active');
      const consumed = userActive && accountActive
        ? await adapter.consumeBackupCode(user.id, await backupCodeCandidateHashes(code))
        : false;
      if (!consumed) {
        await adapter.logAuthEvent?.({
          userId: user?.id, accountId: user?.default_account_id || user?.id,
          eventType: 'auth.failed', status: 'failed', provider: 'backup_code',
          ...authContext, stage: 'credential_verification', reasonCode: 'invalid_backup_code', request,
        });
        return jsonResponse({ ok: false, error: 'invalid_backup_code' }, 401);
      }
      const accountId = user.default_account_id || user.id;
      const session = await adapter.createSession({
        userId: user.id,
        accountId,
        email: user.email,
        displayName: user.display_name,
        provider: 'backup_code',
        type: clientType,
        authContext,
      });
      const eventBase = {
        userId: user.id, accountId, sessionId: session.id,
        provider: 'backup_code', ...authContext, request,
      };
      await adapter.logAuthEvent?.({ ...eventBase, eventType: 'login', status: 'ok', stage: 'session_created' });
      const result = { ok: true, user, accountId, session, sessionId: session.id };
      const response = clientType === 'desktop'
        ? identity.buildNativeLoginSuccessResponse(result, body.next)
        : attachAuthDeviceCookie(identity.buildLoginSuccessResponse(request, session.id, body.next), authContext, request);
      await adapter.logAuthEvent?.({
        ...eventBase, eventType: 'session.delivery.issued', status: 'ok', stage: 'session_delivery',
        metadata: { delivery: clientType === 'desktop' ? 'native_bearer' : 'browser_cookie' },
      });
      return response;
    } catch (err) {
      return accountError(err);
    }
  }

  // ── API: self-service account (profile, sessions, backup codes) ─────────
  if (path === '/api/account' || path.startsWith('/api/account/')) {
    const ctx = await identity.sessionFromRequest(request);
    if (!ctx) return jsonResponse({ ok: false, error: 'session_required' }, 401);
    if (!adapter.accountSecurity) {
      return jsonResponse({ ok: false, error: 'account_api_not_supported' }, 501);
    }
    const userId = ctx.user.id;
    // Keep account profile reads and writes on the same account context
    // exposed by /api/auth/me. The login principal may be an alias, and a
    // session can select an account other than the principal's default.
    const accountId = ctx.session?.account_id || ctx.user.default_account_id || userId;
    const currentSessionId = ctx.sessionId || ctx.session?.id || null;
    try {
      if (path === '/api/account' && method === 'GET') {
        const [profile, backupCodes, sessions] = await Promise.all([
          adapter.getAccountProfile(userId, accountId),
          adapter.getBackupCodeStatus(userId),
          adapter.listUserSessions(userId),
        ]);
        return jsonResponse({
          ok: true,
          account: {
            profile,
            security: {
              hasPassword: hasLocalPassword(ctx.user),
              backupCodes,
              activeSessions: sessions.length,
            },
            capabilities: {
              canManageCompany: await adapter.canManageCompany(userId),
              passwordReset: Boolean(passwordReset),
            },
          },
        });
      }

      if (path === '/api/account/profile' && method === 'PATCH') {
        const body = await request.json().catch(() => ({}));
        const checked = validateProfilePatch(body);
        if (!checked.ok) return jsonResponse({ ok: false, error: checked.error, field: checked.field }, 400);
        const profile = await adapter.updateAccountProfile(userId, checked.patch, accountId);
        await adapter.logAuthEvent?.({ userId, accountId, eventType: 'profile_update', status: 'ok', request });
        return jsonResponse({ ok: true, profile });
      }

      if (path === '/api/account/email' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const email = String(body.email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
          return jsonResponse({ ok: false, error: 'email_invalid' }, 400);
        }
        if (email === String(ctx.user.email || '').toLowerCase()) {
          return jsonResponse({ ok: false, error: 'email_unchanged' }, 400);
        }
        if (!hasLocalPassword(ctx.user)) {
          return jsonResponse({ ok: false, error: 'password_required' }, 409);
        }
        const currentPassword = String(body.current_password ?? body.currentPassword ?? '');
        if (!currentPassword) return jsonResponse({ ok: false, error: 'current_password_required' }, 400);
        const validPassword = await verifyPassword(currentPassword, ctx.user.salt, ctx.user.password_hash);
        if (!validPassword) return jsonResponse({ ok: false, error: 'current_password_invalid' }, 403);
        const result = await adapter.changeAccountEmail(userId, email, accountId);
        if (!result?.ok) return jsonResponse({ ok: false, error: result?.error || 'email_change_failed' }, 409);
        await adapter.logAuthEvent?.({ userId, accountId, eventType: 'account_email_change', status: 'ok', request });
        return jsonResponse({ ok: true, profile: result.profile });
      }

      if (path === '/api/account/sessions' && method === 'GET') {
        const rows = await adapter.listUserSessions(userId);
        return jsonResponse({ ok: true, sessions: rows.map((row) => publicSession(row, currentSessionId)) });
      }

      if (path === '/api/account/sessions/revoke-others' && method === 'POST') {
        if (!currentSessionId) return jsonResponse({ ok: false, error: 'current_session_unknown' }, 400);
        const candidates = await adapter.listUserSessions(userId);
        const result = await adapter.revokeOtherUserSessions(userId, currentSessionId);
        for (const revoked of candidates.filter((row) => row.id !== currentSessionId)) {
          await adapter.logAuthEvent?.({
            userId, accountId: revoked.account_id || accountId,
            sessionId: revoked.id, flowId: revoked.auth_flow_id,
            appId: revoked.app_id, clientId: revoked.client_id,
            clientType: revoked.type, deviceName: revoked.device_name,
            platform: revoked.platform, osVersion: revoked.os_version,
            appVersion: revoked.app_version, sdkVersion: revoked.sdk_version,
            authMethod: revoked.auth_method,
            eventType: 'session.revoked', status: 'ok', stage: 'session_revocation',
            reasonCode: 'other_sessions_revoked', request,
          });
        }
        return jsonResponse({ ok: true, revoked: result.revoked });
      }

      const sessionMatch = path.match(/^\/api\/account\/sessions\/([^/]+)$/);
      if (sessionMatch && method === 'DELETE') {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        if (sessionId === currentSessionId) {
          return jsonResponse({ ok: false, error: 'use_logout_for_current_session' }, 400);
        }
        const targetSession = await adapter.getSession(sessionId);
        const result = await adapter.revokeUserSession(userId, sessionId);
        if (!result.ok) return jsonResponse({ ok: false, error: 'session_not_found' }, 404);
        await adapter.logAuthEvent?.({
          userId, accountId: targetSession?.account_id || accountId,
          sessionId, flowId: targetSession?.auth_flow_id,
          appId: targetSession?.app_id, clientId: targetSession?.client_id,
          clientType: targetSession?.type, deviceName: targetSession?.device_name,
          platform: targetSession?.platform, osVersion: targetSession?.os_version,
          appVersion: targetSession?.app_version, sdkVersion: targetSession?.sdk_version,
          authMethod: targetSession?.auth_method,
          eventType: 'session.revoked', status: 'ok', stage: 'session_revocation',
          reasonCode: 'user_revoked', request,
        });
        return jsonResponse({ ok: true });
      }

      if (path === '/api/account/backup-codes' && method === 'GET') {
        return jsonResponse({ ok: true, backupCodes: await adapter.getBackupCodeStatus(userId) });
      }

      if (path === '/api/account/backup-codes' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        // Regenerating invalidates every prior code; require proof of the password
        // when the account has one (a stolen session alone must not mint recovery).
        if (hasLocalPassword(ctx.user)) {
          const current = String(body.current_password ?? body.currentPassword ?? '');
          if (!current) return jsonResponse({ ok: false, error: 'current_password_required' }, 400);
          const valid = await verifyPassword(current, ctx.user.salt, ctx.user.password_hash);
          if (!valid) return jsonResponse({ ok: false, error: 'current_password_invalid' }, 403);
        }
        const codes = generateBackupCodes(BACKUP_CODE_COUNT);
        const hashes = await Promise.all(codes.map(hashBackupCode));
        const status = await adapter.replaceBackupCodes(userId, hashes);
        await adapter.logAuthEvent?.({ userId, eventType: 'backup_codes_generated', status: 'ok', request });
        return jsonResponse({ ok: true, codes, backupCodes: status });
      }

      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    } catch (err) {
      return accountError(err);
    }
  }

  if (path === '/api/auth/password-reset/request' && method === 'POST') {
    if (!passwordReset) {
      return jsonResponse({ error: 'Service unavailable' }, 503);
    }
    const body = await request.json().catch(() => ({}));
    try {
      const result = await passwordReset.requestReset({ email: body.email });
      return jsonResponse(result);
    } catch (e) {
      if (e?.code === 'email_not_configured' || e?.message === 'email_not_configured') {
        return jsonResponse({ error: 'Email not configured' }, 503);
      }
      console.error('[password-reset/request]', e?.message ?? e);
      return jsonResponse({ error: 'Service unavailable' }, 503);
    }
  }

  if (path === '/api/auth/password-reset/confirm' && method === 'POST') {
    if (!passwordReset) {
      return jsonResponse({ error: 'Service unavailable' }, 503);
    }
    const body = await request.json().catch(() => ({}));
    const result = await passwordReset.confirmReset({
      email: body.email,
      code: body.code,
      password: body.password,
      confirmPassword: body.confirm_password ?? body.confirmPassword ?? body.confirm,
    });
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status || 400);
    }
    return jsonResponse({ ok: true, redirect: `${loginPath()}?reset=success` });
  }

  // ── OAuth ────────────────────────────────────────────────────────────────
  // Default: IAM_CLIENT_* (minted). Developer BYOK GOOGLE_*/GITHUB_*/CLOUDFLARE_*
  // take the matching /api/oauth/{provider}/start button when set.
  // CLI Google Cloud PKCE uses GOOGLE_DESKTOP_CLIENT_ID → /desktop-exchange.
  // AgentSam Desktop identity uses only GOOGLE_AGENT_DESKTOP_CLIENT_ID → /desktop-login-exchange.
  // Canonical platform id = inneranimalmedia (legacy /api/oauth/iam/* still accepted).
  if (path === '/api/oauth/google/desktop-exchange') {
    return handleGoogleDesktopExchangeRequest(request, env);
  }
  if (path === GOOGLE_DESKTOP_LOGIN_EXCHANGE_PATH || path === '/api/oauth/google/agent-desktop-login-exchange') {
    // Keep the old route as a compatibility alias, but always require the dedicated AgentSam Desktop client.
    return handleGoogleDesktopLoginExchangeRequest(request, env, { adapter, identity });
  }
  if (path === NATIVE_EXCHANGE_PATH) {
    return handleNativeExchangeRequest(request, { adapter, identity });
  }
  if (path === '/api/oauth/inneranimalmedia/callback' || path === '/api/oauth/iam/callback') {
    if (method === 'GET') {
      return iamPlatformOAuthCallback(request, env, adapter, identity);
    }
  }
  if (path === '/api/oauth/inneranimalmedia/start' || path === '/api/oauth/iam/start') {
    if (method === 'GET') {
      const lane = resolveOAuthCredentialLane(env, 'inneranimalmedia');
      if (!lane) return jsonResponse({ ok: false, error: 'inneranimalmedia_oauth_not_configured' }, 503);
      return iamPlatformOAuthStart(request, env, adapter, identity);
    }
  }

  if (path === '/api/oauth/openai/availability' && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'openai');
    return jsonResponse({ ok: true, available: Boolean(lane && lane.redirectUri === url.origin + OPENAI_CALLBACK_PATH), clientId: lane?.clientId || null });
  }
  if (path === '/api/oauth/openai/link' && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'openai');
    if (!lane || lane.redirectUri !== url.origin + OPENAI_CALLBACK_PATH) return jsonResponse({ ok: false, error: 'openai_oauth_not_configured' }, 503);
    const current = await identity.sessionFromRequest(request);
    if (!current || current.sessionId !== identity.parseSessionId(request.headers.get('Cookie'))) return Response.redirect(url.origin + resolveLoginPath(identity), 302);
    return new Response('<!doctype html><meta charset="utf-8"><title>Link ChatGPT</title><h1>Link ChatGPT to your signed-in account</h1><p>This adds a sign-in method, not access to your ChatGPT plan.</p><form method="post" action="/api/oauth/openai/start"><button type="submit" data-oai-siwc-button>Continue with ChatGPT</button></form>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'" } });
  }
  if (path === '/api/oauth/openai/start' && (method === 'GET' || method === 'POST')) {
    const lane = resolveOAuthCredentialLane(env, 'openai');
    if (!lane || lane.redirectUri !== url.origin + OPENAI_CALLBACK_PATH) return jsonResponse({ ok: false, error: 'openai_oauth_not_configured' }, 503);
    return oauthStart(request, env, identity, adapter, 'openai', lane);
  }
  if (path === OPENAI_CALLBACK_PATH && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'openai');
    if (!lane || lane.redirectUri !== url.origin + OPENAI_CALLBACK_PATH) return jsonResponse({ ok: false, error: 'openai_oauth_not_configured' }, 503);
    return oauthCallback(request, env, identity, adapter, 'openai', lane);
  }

  if (path === '/api/oauth/google/start' && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'google');
    if (!lane) return jsonResponse({ ok: false, error: 'google_oauth_not_configured' }, 503);
    if (lane.lane === 'iam_platform') return iamPlatformOAuthStart(request, env, adapter, identity);
    return oauthStart(request, env, identity, adapter, 'google', lane);
  }
  if (path === '/api/oauth/github/start' && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'github');
    if (!lane) return jsonResponse({ ok: false, error: 'github_oauth_not_configured' }, 503);
    if (lane.lane === 'iam_platform') return iamPlatformOAuthStart(request, env, adapter, identity);
    return oauthStart(request, env, identity, adapter, 'github', lane);
  }
  if (path === '/api/oauth/cloudflare/start' && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'cloudflare');
    if (!lane) return jsonResponse({ ok: false, error: 'cloudflare_oauth_not_configured' }, 503);
    return oauthStart(request, env, identity, adapter, 'cloudflare', lane);
  }

  if (path === '/api/oauth/google/callback' && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'google');
    if (!lane) {
      return Response.redirect(`${url.origin}${loginPath()}?error=oauth_not_configured`, 302);
    }
    if (lane.lane === 'iam_platform') {
      return iamPlatformOAuthCallback(request, env, adapter, identity);
    }
    return oauthCallback(request, env, identity, adapter, 'google', lane);
  }
  if ((path === '/api/oauth/github/callback' || path === GITHUB_OAUTH_CALLBACK_PATH) && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'github');
    if (!lane) {
      return Response.redirect(`${url.origin}${loginPath()}?error=oauth_not_configured`, 302);
    }
    if (lane.lane === 'iam_platform') {
      return iamPlatformOAuthCallback(request, env, adapter, identity);
    }
    const dedicated = lane.lane === 'byok_github_oauth';
    if (dedicated !== (path === GITHUB_OAUTH_CALLBACK_PATH) ||
        (dedicated && lane.redirectUri !== url.origin + path)) {
      return Response.redirect(url.origin + loginPath() + '?error=oauth_callback_mismatch', 302);
    }
    return oauthCallback(request, env, identity, adapter, 'github', lane);
  }
  if (path === '/api/oauth/cloudflare/callback' && method === 'GET') {
    const lane = resolveOAuthCredentialLane(env, 'cloudflare');
    if (!lane) {
      return Response.redirect(`${url.origin}${loginPath()}?error=oauth_not_configured`, 302);
    }
    return oauthCallback(request, env, identity, adapter, 'cloudflare', lane);
  }

  // ── Single sign-on: providers come from the host, never from code ────────
  if (path === '/api/oauth/sso/providers' && method === 'GET') {
    const providers = options.sso ? await options.sso.list().catch(() => []) : [];
    return jsonResponse({ ok: true, providers });
  }
  const sso = method === 'GET' ? parseSsoPath(path) : null;
  if (sso) {
    let definition = null;
    try { definition = await options.sso?.load(sso.id); } catch { /* reported as not configured */ }
    const creds = ssoCredentials(definition, { id: sso.id, origin: url.origin });
    if (!creds) return Response.redirect(`${url.origin}${loginPath()}?error=oauth_not_configured`, 302);
    const provider = `sso:${sso.id}`;
    return sso.action === 'start'
      ? oauthStart(request, env, identity, adapter, provider, creds)
      : oauthCallback(request, env, identity, adapter, provider, creds);
  }

  // Auth HTML shells — identity pages only (Worker ASSETS binding, not R2).
  const authPages = new Set([
    loginPath(),
    signupPath(),
    resetPath(),
  ]);

  if (method === 'GET' && authPages.has(path)) {
    if (env.ASSETS?.fetch) {
      const assetPath = options.portalAssetPaths?.[path] || path;
      const assetUrl = new URL(assetPath, url.origin);
      const response = await env.ASSETS.fetch(new Request(assetUrl, request));
      const openAiLane = resolveOAuthCredentialLane(env, 'openai');
      const openAiConfig = openAiLane?.redirectUri === url.origin + OPENAI_CALLBACK_PATH ? openAiLane : null;
      if (openAiConfig && (path === loginPath() || path === signupPath())
          && response.ok && response.headers.get('Content-Type')?.includes('text/html')
          && typeof HTMLRewriter === 'function') {
        const page = new HTMLRewriter().on('a[data-oai-siwc-button]', {
          element(link) {
            link.removeAttribute('hidden');
            link.setAttribute('data-oai-siwc-button-client', openAiConfig.clientId);
          },
        }).transform(response);
        page.headers.set('Cache-Control', 'no-store');
        page.headers.delete('ETag');
        return page;
      }
      return response;
    }
    return jsonResponse({ error: 'assets_binding_required', path }, 500);
  }

  // Product SPA mounts (/agentsam, /admin, /cad, …) are owned by the host app
  // registry — identity does not invent or gate those routes here.

  if (env.ASSETS?.fetch) {
    return env.ASSETS.fetch(request);
  }

  return jsonResponse({ error: 'not_found', path }, 404);
}

async function oauthStart(request, env, identity, adapter, provider, creds) {
  const url = new URL(request.url);
  const nativeStart = parseNativeStart(url, env);
  const authContext = await resolveAuthClientContext(request, {
    appId: identity.app?.id || null,
    appVersion: identity.app?.version || identity.app?.manifest_version || env.AGENTSAM_APP_VERSION || env.CF_VERSION_METADATA?.id || null,
    sdkVersion: env.AGENTSAM_SDK_VERSION || identity.app?.sdkVersion || null,
    clientType: nativeStart.native ? 'desktop' : 'browser',
    authMethod: 'oauth',
  });
  const dedicatedGithub = provider === 'github' && creds.lane === 'byok_github_oauth';
  if (dedicatedGithub && creds.redirectUri !== url.origin + GITHUB_OAUTH_CALLBACK_PATH) {
    return jsonResponse({ ok: false, error: 'github_oauth_redirect_uri_mismatch' }, 503);
  }
  if (!creds.clientId) {
    await adapter.logAuthEvent({
      eventType: 'auth.failed', status: 'failed', provider,
      ...authContext, stage: 'authorization_start', reasonCode: 'provider_not_configured', request,
    });
    return jsonResponse({ ok: false, error: `${provider}_oauth_not_configured` }, 503);
  }
  if (nativeStart.error) {
    await adapter.logAuthEvent({
      eventType: 'auth.failed', status: 'failed', provider,
      ...authContext, stage: 'authorization_start', reasonCode: nativeStart.error, request,
    });
    return jsonResponse({ ok: false, error: nativeStart.error }, 400);
  }
  const openai = provider === 'openai';
  let linkSession = null;
  if (openai && request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin || nativeStart.native) return jsonResponse({ ok: false, error: 'openai_link_origin_invalid' }, 403);
    linkSession = await identity.sessionFromRequest(request);
    if (!linkSession || linkSession.sessionId !== identity.parseSessionId(request.headers.get('Cookie'))) return jsonResponse({ ok: false, error: 'session_required' }, 401);
  }
  try {
    const state = (openai ? OPENAI_STATE_PREFIX + (linkSession ? 'link_' : '') : dedicatedGithub ? GITHUB_OAUTH_STATE_PREFIX : '') + randomOAuthState();
    const codeVerifier = pkceVerifier();
    const browserBinding = openai ? pkceVerifier() : null;
    const codeChallenge = await pkceChallenge(codeVerifier);
    const redirectTo = identity.resolvePostLoginPath(
      url.searchParams.get('next') || url.searchParams.get('return_to'),
    );
    await adapter.saveOAuthState({
      state: openai ? await openAITransactionKey(creds, identity.app.id, state, browserBinding, linkSession?.sessionId) : state,
      ...(openai ? { ttlSeconds: 600 } : {}),
      provider,
      codeVerifier,
      redirectTo,
      appId: identity.app?.id || null,
      clientType: authContext.clientType,
      flowId: authContext.flowId,
      clientId: authContext.clientId,
      deviceIdHash: authContext.deviceIdHash,
      deviceName: authContext.deviceName,
      platform: authContext.platform,
      osVersion: authContext.osVersion,
      appVersion: authContext.appVersion,
      sdkVersion: authContext.sdkVersion,
      authMethod: authContext.authMethod,
      ...(nativeStart.native ? {
        nativeChallenge: nativeStart.nativeChallenge,
        nativeRedirect: nativeStart.nativeRedirect,
      } : {}),
    });

    const redirectUri = dedicatedGithub || creds.sso || provider === 'openai' ? creds.redirectUri : `${url.origin}/api/oauth/${provider}/callback`;
    let authUrl;
    if (openai) {
      authUrl = await openAIAuthorizationUrl(creds, { state, codeChallenge, nonce: await openAINonce(codeVerifier) });
    } else if (creds.sso) {
      authUrl = ssoAuthorizationUrl(creds, { state, codeChallenge, nonce: await ssoNonce(state) });
    } else if (provider === 'google') {
      authUrl = getGoogleAuthUrl({ clientId: creds.clientId, redirectUri, state, codeChallenge });
    } else if (provider === 'cloudflare') {
      authUrl = getCloudflareAuthUrl({ clientId: creds.clientId, redirectUri, state, codeChallenge });
    } else {
      authUrl = getGithubAuthUrl({ clientId: creds.clientId, redirectUri, state, codeChallenge,
        ...(dedicatedGithub ? { scope: 'read:user user:email' } : {}) });
    }
    await adapter.logAuthEvent({
      eventType: 'auth.started', status: 'ok', provider,
      ...authContext, stage: 'authorization_start', request,
    });
    const headers = new Headers({ Location: authUrl, 'Cache-Control': 'no-store' });
    const deviceCookie = authDeviceCookieHeader(authContext, request);
    if (deviceCookie) headers.set('Set-Cookie', deviceCookie);
    if (creds.sso) headers.append('Set-Cookie', ssoStateCookie(state));
    if (openai) headers.append('Set-Cookie', openAIStateCookie(browserBinding, 600, state));
    return new Response(null, { status: 302, headers });
  } catch {
    await adapter.logAuthEvent({
      eventType: 'auth.failed', status: 'failed', provider,
      ...authContext, stage: 'authorization_start', reasonCode: 'oauth_state_or_redirect_failed', request,
    });
    return Response.redirect(`${url.origin}${resolveLoginPath(identity)}?error=oauth_start_failed`, 302);
  }
}

async function oauthCallback(request, env, identity, adapter, provider, creds) {
  const url = new URL(request.url);
  const login = resolveLoginPath(identity);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const providerError = url.searchParams.get('error');
  const dedicatedGithub = provider === 'github' && creds.lane === 'byok_github_oauth';
  const openai = provider === 'openai';
  const isLink = openai && state?.startsWith(OPENAI_STATE_PREFIX + 'link_');
  const stateMatchesLane = openai ? url.searchParams.getAll('state').length === 1 && /^openai_(?:link_)?[a-f0-9]{48}$/.test(state || '') :
    (!state?.startsWith(OPENAI_STATE_PREFIX) && (provider !== 'github' || !state || state.startsWith(GITHUB_OAUTH_STATE_PREFIX) === dedicatedGithub));
  let saved = null;
  let linkSession = null;
  const binding = openai && stateMatchesLane ? openAIReadBinding(request, state) : '';
  if (isLink && binding) {
    linkSession = await identity.sessionFromRequest(request);
    if (!linkSession || linkSession.sessionId !== identity.parseSessionId(request.headers.get('Cookie'))) linkSession = null;
  }
  if (state && stateMatchesLane && (!openai || (binding && (!isLink || linkSession)))) {
    try {
      const storageKey = openai ? await openAITransactionKey(creds, identity.app.id, state, binding, linkSession?.sessionId) : state;
      saved = await adapter.consumeOAuthState(storageKey, openai ? { provider, appId: identity.app.id } : undefined);
    } catch { /* recorded as invalid state below */ }
  }
  const finish = response => {
    if (!openai || !stateMatchesLane) return response;
    const headers = new Headers(response.headers);
    headers.append('Set-Cookie', openAIStateCookie('', 0, state));
    headers.set('Cache-Control', 'no-store');
    headers.set('Referrer-Policy', 'no-referrer');
    return new Response(response.body, { status: response.status, headers });
  };
  const authContext = authContextFromOAuthTransaction(saved);
  const fail = async (reasonCode, stage) => {
    await adapter.logAuthEvent({
      eventType: 'auth.failed', status: 'failed', provider,
      ...authContext, stage, reasonCode,
      durationMs: authFlowDurationMs(saved?.created_at), request,
    });
    // A failed native transaction should wake its waiting loopback listener
    // rather than leave the CLI timing out. Only use a consumed, matching state
    // and the original validated native redirect; never callback query input.
    if (saved?.provider === provider && saved.client_type === 'desktop' &&
        isAllowedNativeRedirect(saved.native_redirect, env)) {
      const target = new URL(saved.native_redirect);
      target.searchParams.delete('handoff');
      target.searchParams.set('error', reasonCode);
      return finish(Response.redirect(target.toString(), 302));
    }
    const target = new URL(login, url.origin);
    target.searchParams.set('error', reasonCode);
    if (openai && saved?.redirect_to) target.searchParams.set('next', saved.redirect_to);
    return finish(Response.redirect(target.href, 302));
  };

  if (openai) {
    const params = url.searchParams;
    const issuers = params.getAll('iss');
    if (!saved || params.getAll('state').length !== 1 || issuers.length > 1 ||
        (issuers.length === 1 && issuers[0] !== 'https://auth.openai.com') ||
        ['id_token', 'access_token', 'token', 'response'].some(key => params.has(key))) return fail('openai_invalid_callback', 'state_validation');
    if (params.getAll('error').length === 1 && providerError === 'access_denied' && !params.has('code')) return fail('openai_cancelled', 'provider_callback');
    if (providerError || params.getAll('error').length || params.getAll('code').length !== 1 || !code) return fail('openai_invalid_callback', 'provider_callback');
  }
  if (providerError || !code || !state) {
    return fail(providerError ? 'provider_denied' : (!state ? 'callback_state_missing' : 'callback_code_missing'), 'provider_callback');
  }
  if (!saved || saved.provider !== provider || (creds.sso && !ssoStateMatches(request, state)) ||
      (openai && saved.app_id !== identity.app?.id)) {
    return fail('oauth_state_invalid', 'state_validation');
  }
  if (!creds?.clientId) return fail('provider_not_configured', 'provider_exchange');

  await adapter.logAuthEvent({
    eventType: 'oauth.callback.received', status: 'ok', provider,
    ...authContext, stage: 'provider_callback',
    durationMs: authFlowDurationMs(saved.created_at), request,
  });
  const redirectUri = dedicatedGithub || creds.sso || provider === 'openai' ? creds.redirectUri : `${url.origin}/api/oauth/${provider}/callback`;
  let token;
  let profile;
  try {
    if (openai) {
      profile = await exchangeOpenAIIdentity(creds, { code, codeVerifier: saved.code_verifier });
    } else if (creds.sso) {
      token = await exchangeSsoCode(creds, { code, codeVerifier: saved.code_verifier });
      if (!token?.access_token) return fail('provider_token_missing', 'provider_exchange');
      const claims = await verifySsoIdToken(creds, token.id_token, await ssoNonce(state));
      profile = await fetchSsoProfile(creds, token.access_token);
      if (profile?.sub !== claims.sub) return fail('provider_subject_mismatch', 'identity_resolution');
    } else if (provider === 'google') {
      token = await exchangeGoogleCode({ code, codeVerifier: saved.code_verifier, clientId: creds.clientId, clientSecret: creds.clientSecret, redirectUri });
      if (!token?.access_token) return fail('provider_token_missing', 'provider_exchange');
      profile = await fetchGoogleProfile(token.access_token);
    } else if (provider === 'cloudflare') {
      token = await exchangeCloudflareCode({ code, codeVerifier: saved.code_verifier, clientId: creds.clientId, clientSecret: creds.clientSecret, redirectUri });
      if (!token?.access_token) return fail('provider_token_missing', 'provider_exchange');
      profile = await fetchCloudflareProfile(token.access_token);
    } else {
      token = await exchangeGithubCode({ code, codeVerifier: saved.code_verifier, clientId: creds.clientId, clientSecret: creds.clientSecret, redirectUri });
      if (!token?.access_token) return fail('provider_token_missing', 'provider_exchange');
      profile = await fetchGithubProfile(token.access_token);
    }
  } catch (error) {
    return fail(openai ? (error?.message === 'openai_verified_email_required' ? 'openai_email_verification_required' : 'openai_invalid_callback') : 'provider_token_exchange_failed', 'provider_exchange');
  }
  if (!profile) return fail('provider_profile_unavailable', 'identity_resolution');

  let normalized;
  if (openai) {
    normalized = profile;
  } else if (creds.sso) {
    // OIDC subject is authoritative. A verified email must belong to the proven domain.
    if (typeof profile.sub !== 'string' || profile.email_verified !== true || !emailMatchesDomain(profile.email, creds.sso.domain)) {
      return fail('provider_profile_incomplete', 'identity_resolution');
    }
    normalized = { subject: String(profile.sub), email: profile.email, name: profile.name || profile.email };
  } else if (provider === 'google') {
    normalized = { subject: profile.sub, email: profile.email, name: profile.name };
  } else if (provider === 'cloudflare') {
    const subject = profile.sub || profile.email;
    if (!subject) return fail('provider_profile_incomplete', 'identity_resolution');
    normalized = { subject: String(subject), email: profile.email, name: profile.name || profile.email };
  } else {
    // Identity provisioning may link an existing account by email. Require
    // GitHub's verified email and immutable numeric account ID, never a login name.
    if (!profile.id || !profile.email_verified) return fail('provider_profile_incomplete', 'identity_resolution');
    normalized = { subject: String(profile.id), email: profile.email, name: profile.name || profile.login };
  }
  if (!normalized.subject || (!openai && !normalized.email)) return fail('provider_profile_incomplete', 'identity_resolution');

  let result;
  try {
    result = await identity.provisionOAuthUser({
      provider,
      providerSubject: normalized.subject,
      linkUserId: linkSession?.user.id,
      email: normalized.email,
      displayName: normalized.name,
      sessionType: sessionTypeForTransaction(saved),
      authContext,
    });
  } catch (error) {
    console.error('[identity] oauth_provision_failed', provider, String(error?.message || error).slice(0, 160));
    return fail(['account_not_active', 'sso_explicit_link_required', 'openai_explicit_link_required', 'openai_email_verification_required', 'openai_identity_conflict'].includes(error?.code) ? error.code : 'identity_resolution_failed', 'identity_resolution');
  }

  // Google already proved this address. Only passwordless accounts are marked, so a
  // password set by someone else on an unproven address never becomes trusted.
  if (provider === 'google' && adapter.backend === 'iam-compat' && env?.DB?.prepare
      && (profile.email_verified === true || profile.verified_email === true)) {
    try {
      await env.DB.prepare(
        `UPDATE auth_users SET is_verified = 1, verified_at = ?
         WHERE lower(email) = ? AND password_hash = 'oauth' AND is_verified = 0`,
      ).bind(Math.floor(Date.now() / 1000), String(normalized.email).toLowerCase()).run();
    } catch { console.error('[identity] oauth_email_verification_failed'); }
  }

  return finish(await finishOAuthLogin({ request, env, identity, adapter, saved, result, loginPath: login }));
}

export { createIdentityService, createCloudflareD1Adapter, createIamCompatIdentityAdapter, createPortableD1IdentityAdapter };
