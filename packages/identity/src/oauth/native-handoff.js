/**
 * Native (desktop) OAuth handoff.
 *
 * A desktop app signs in through the system browser, so the provider redirect
 * lands in a browser that cannot hand a Set-Cookie to the app. Instead:
 *
 *   start    GET  /api/oauth/{provider}/start?client=native
 *                   &native_challenge=<S256(verifier)>&native_redirect=<deep link>
 *   callback creates an auth_sessions row (type=desktop), stores a single-use
 *            handoff bound to the PKCE challenge, and 302s to the deep link
 *            with ?handoff=<one-time code> — the session id never rides a URL.
 *   exchange POST /api/oauth/native/exchange { handoff, code_verifier }
 *            → same JSON as native password login (session_id, expires_at, user)
 *
 * Identity only. This never writes provider resource grants (user_oauth_tokens).
 */

import { jsonResponse } from '../core/http-json.js';
import { NATIVE_HANDOFF_TTL_SECONDS, SESSION_TYPES } from '../core/session-policy.js';
import { pkceChallenge, randomOAuthState } from './pkce.js';
import { authContextFromOAuthTransaction, authFlowDurationMs, hashAuthDeviceId } from '../core/auth-observability.js';

const DEFAULT_NATIVE_SCHEMES = ['agentsamstudio'];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export const NATIVE_EXCHANGE_PATH = '/api/oauth/native/exchange';

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function allowedSchemes(env) {
  const configured = String(env?.IDENTITY_NATIVE_REDIRECT_SCHEMES || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return configured.length ? configured : DEFAULT_NATIVE_SCHEMES;
}

/** Deep-link scheme allowlist, or an http loopback redirect. Never a web origin. */
export function isAllowedNativeRedirect(uri, env) {
  let parsed;
  try {
    parsed = new URL(String(uri || ''));
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') {
    const configured = String(env?.IDENTITY_CHROME_EXTENSION_REDIRECT || '');
    return /^https:\/\/[a-p]{32}\.chromiumapp\.org\/oauth$/.test(configured)
      && parsed.href === configured && String(uri) === configured;
  }
  if (parsed.protocol === 'http:') return LOOPBACK_HOSTS.has(parsed.hostname);
  return allowedSchemes(env).includes(parsed.protocol.replace(/:$/, '').toLowerCase());
}

/**
 * Read native params off an OAuth start URL.
 * @returns {{ native: false } | { native: true, error: string } |
 *           { native: true, clientType: 'desktop', nativeChallenge: string, nativeRedirect: string }}
 */
export function parseNativeStart(url, env) {
  const client = String(url.searchParams.get('client') || '').toLowerCase();
  if (client !== 'native' && client !== 'desktop') return { native: false };
  const nativeChallenge = url.searchParams.get('native_challenge') || '';
  const nativeRedirect = url.searchParams.get('native_redirect') || '';
  if (!S256_CHALLENGE.test(nativeChallenge)) return { native: true, error: 'native_challenge_invalid' };
  if (!isAllowedNativeRedirect(nativeRedirect, env)) return { native: true, error: 'native_redirect_not_allowed' };
  return { native: true, clientType: SESSION_TYPES.DESKTOP, nativeChallenge, nativeRedirect };
}

/** Session type an OAuth transaction should mint. */
export function sessionTypeForTransaction(saved) {
  return saved?.client_type === SESSION_TYPES.DESKTOP ? SESSION_TYPES.DESKTOP : SESSION_TYPES.BROWSER;
}

/**
 * Shared callback tail for every OAuth lane. Browser transactions keep the
 * existing cookie + globe redirect; native transactions get the handoff redirect.
 */
export async function finishOAuthLogin({ request, env, identity, adapter, saved, result, loginPath }) {
  const url = new URL(request.url);
  const redirectTo = identity.resolvePostLoginPath(saved?.redirect_to);
  const authContext = authContextFromOAuthTransaction(saved);
  const eventBase = {
    userId: result.authUserId,
    accountId: result.accountId || result.session?.account_id || null,
    provider: result.session?.provider || saved?.provider || null,
    flowId: authContext.flowId,
    sessionId: result.sessionId,
    appId: authContext.appId,
    clientId: authContext.clientId,
    clientType: authContext.clientType,
    deviceIdHash: authContext.deviceIdHash,
    deviceName: authContext.deviceName,
    platform: authContext.platform,
    osVersion: authContext.osVersion,
    appVersion: authContext.appVersion,
    sdkVersion: authContext.sdkVersion,
    authMethod: authContext.authMethod,
    durationMs: authFlowDurationMs(saved?.created_at),
    request,
  };

  if (sessionTypeForTransaction(saved) === SESSION_TYPES.DESKTOP) {
    if (!saved.native_challenge || !isAllowedNativeRedirect(saved.native_redirect, env)) {
      await adapter.revokeSession?.(result.sessionId, 'native_handoff_invalid');
      await adapter.logAuthEvent({
        ...eventBase,
        eventType: 'session.delivery.failed',
        status: 'failed',
        stage: 'session_delivery',
        reasonCode: 'native_handoff_invalid',
      });
      return Response.redirect(`${url.origin}${loginPath}?error=native_handoff_invalid`, 302);
    }
    const handoff = randomOAuthState();
    try {
      await adapter.createNativeHandoff({
        handoffHash: await sha256Hex(handoff),
        sessionId: result.sessionId,
        challenge: saved.native_challenge,
        flowId: authContext.flowId,
        ttlSeconds: NATIVE_HANDOFF_TTL_SECONDS,
      });
    } catch {
      await adapter.revokeSession?.(result.sessionId, 'native_handoff_issue_failed');
      await adapter.logAuthEvent({
        ...eventBase,
        eventType: 'session.delivery.failed',
        status: 'failed',
        stage: 'session_delivery',
        reasonCode: 'native_handoff_issue_failed',
      });
      return Response.redirect(`${url.origin}${loginPath}?error=native_handoff_issue_failed`, 302);
    }
    await adapter.logAuthEvent({
      ...eventBase,
      eventType: 'login',
      status: 'ok',
      stage: 'session_created',
    });
    await adapter.logAuthEvent({
      ...eventBase,
      eventType: 'session.delivery.issued',
      status: 'ok',
      stage: 'session_delivery',
      metadata: { delivery: 'native_handoff' },
    });
    const target = new URL(saved.native_redirect);
    target.searchParams.set('handoff', handoff);
    if (authContext.flowId) target.searchParams.set('flow_id', authContext.flowId);
    return new Response(null, {
      status: 302,
      headers: { Location: target.toString(), 'Cache-Control': 'no-store' },
    });
  }

  const res = identity.buildLoginSuccessResponse(request, result.sessionId, redirectTo);
  await adapter.logAuthEvent({
    ...eventBase,
    eventType: 'login',
    status: 'ok',
    stage: 'session_created',
  });
  await adapter.logAuthEvent({
    ...eventBase,
    eventType: 'session.delivery.issued',
    status: 'ok',
    stage: 'session_delivery',
    metadata: { delivery: 'browser_cookie' },
  });
  const globeUrl = `${url.origin}${loginPath}?globe_exit=1&next=${encodeURIComponent(redirectTo)}`;
  return new Response(null, {
    status: 302,
    headers: { Location: globeUrl, 'Set-Cookie': res.headers.get('Set-Cookie') || '', 'Cache-Control': 'no-store' },
  });
}

/** POST /api/oauth/native/exchange — single-use, PKCE-bound. */
export async function handleNativeExchangeRequest(request, { adapter, identity }) {
  const requestEvent = (eventType, status, stage, reasonCode, session = null, flowId = null, bodyContext = {}) => adapter.logAuthEvent({
    userId: session?.user_id || null,
    accountId: session?.account_id || null,
    eventType,
    status,
    provider: session?.provider || null,
    flowId: flowId || session?.auth_flow_id || bodyContext.flow_id || null,
    sessionId: session?.id || null,
    stage,
    reasonCode,
    appId: session?.app_id || bodyContext.app_id || null,
    clientId: session?.client_id || bodyContext.client_id || 'agentsam-cli',
    clientType: session?.type || 'desktop',
    deviceIdHash: session?.device_id_hash || bodyContext.deviceIdHash || null,
    deviceName: session?.device_name || bodyContext.device_name || null,
    platform: session?.platform || bodyContext.platform || null,
    osVersion: session?.os_version || bodyContext.os_version || null,
    appVersion: session?.app_version || bodyContext.app_version || null,
    sdkVersion: session?.sdk_version || bodyContext.sdk_version || null,
    authMethod: session?.auth_method || bodyContext.auth_method || 'oauth',
    request,
  });

  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405);
  let body;
  try {
    body = await request.json();
  } catch {
    await requestEvent('native_handoff.failed', 'failed', 'native_exchange', 'invalid_json');
    return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
  }
  const bodyContext = {
    flow_id: String(body?.flow_id || '').slice(0, 64) || null,
    app_id: String(body?.app_id || '').slice(0, 128) || null,
    client_id: String(body?.client_id || 'agentsam-cli').slice(0, 128),
    deviceIdHash: await hashAuthDeviceId(body?.device_id),
    device_name: String(body?.device_name || '').slice(0, 96) || null,
    platform: String(body?.platform || '').slice(0, 64) || null,
    os_version: String(body?.os_version || '').slice(0, 64) || null,
    app_version: String(body?.app_version || '').slice(0, 64) || null,
    sdk_version: String(body?.sdk_version || '').slice(0, 64) || null,
    auth_method: String(body?.auth_method || 'oauth').slice(0, 48),
  };
  const handoff = String(body?.handoff || '').trim();
  const verifier = String(body?.code_verifier || body?.codeVerifier || '').trim();
  if (!handoff || !verifier) {
    await requestEvent('native_handoff.failed', 'failed', 'native_exchange', 'handoff_credentials_missing', null, bodyContext.flow_id, bodyContext);
    return jsonResponse({ ok: false, error: 'handoff_and_code_verifier_required' }, 400);
  }

  // Consumed before verifier validation, so a wrong verifier burns the code.
  const row = await adapter.consumeNativeHandoff(await sha256Hex(handoff));
  if (!row) {
    await requestEvent('native_handoff.failed', 'failed', 'native_exchange', 'handoff_invalid_or_expired', null, bodyContext.flow_id, bodyContext);
    return jsonResponse({ ok: false, error: 'handoff_invalid_or_expired' }, 400);
  }
  const session = await adapter.getSession(row.session_id);
  if ((await pkceChallenge(verifier)) !== row.challenge) {
    await adapter.revokeSession?.(row.session_id, 'pkce_verification_failed');
    await requestEvent('native_handoff.failed', 'failed', 'native_exchange', 'pkce_verification_failed', session, row.flow_id, bodyContext);
    return jsonResponse({ ok: false, error: 'pkce_verification_failed' }, 400);
  }

  const activeSession = session || await adapter.getSession(row.session_id);
  const user = activeSession ? await adapter.findUserById(activeSession.user_id) : null;
  if (!activeSession || !user) {
    await requestEvent('native_handoff.failed', 'failed', 'native_exchange', 'session_unavailable', activeSession, row.flow_id, bodyContext);
    return jsonResponse({ ok: false, error: 'session_unavailable' }, 401);
  }
  const response = identity.buildNativeLoginSuccessResponse({ sessionId: activeSession.id, session: activeSession, user }, body?.next);
  await requestEvent('native_handoff.redeemed', 'ok', 'native_exchange', null, activeSession, row.flow_id, bodyContext);
  return response;
}
