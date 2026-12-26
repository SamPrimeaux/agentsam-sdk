import { IDENTITY_ROUTE_IDS } from '../contracts/route-ids.js';
import {
  IAM_PLATFORM_CALLBACK_PATH,
  IAM_PLATFORM_STATE_PROVIDER,
  resolveIamPlatformCredentials,
} from './credentials.js';
import { pkceChallenge, pkceVerifier, randomOAuthState } from './pkce.js';
import { finishOAuthLogin, parseNativeStart, sessionTypeForTransaction } from './native-handoff.js';
import {
  exchangeIamCode,
  getIamAuthUrl,
  IAM_DEFAULT_OIDC_SCOPE,
} from '../providers/iam/oauth.js';
import { fetchIamProfile } from '../providers/iam/profile.js';
import { normalizeIamIdentity } from '../providers/iam/mapper.js';
import {
  authContextFromOAuthTransaction,
  authDeviceCookieHeader,
  authFlowDurationMs,
  resolveAuthClientContext,
} from '../core/auth-observability.js';

function loginUrl(request, identity, error) {
  const url = new URL(request.url);
  const path = identity.routeRegistry.resolve(identity.app.id, IDENTITY_ROUTE_IDS.LOGIN);
  const target = new URL(path, url.origin);
  target.searchParams.set('error', error);
  return target.toString();
}

// The app manifest declares /api/oauth/:provider/callback; the registered
// redirect URI needs the provider filled in.
function providerCallbackPath(identity) {
  return identity?.routeRegistry.resolvePath(identity.app.id, IDENTITY_ROUTE_IDS.OAUTH_CALLBACK, { provider: 'inneranimalmedia' })
    || IAM_PLATFORM_CALLBACK_PATH;
}

async function logFailure(adapter, request, { saved, authContext, reasonCode, stage = 'oauth_callback' } = {}) {
  const context = authContext || authContextFromOAuthTransaction(saved);
  await adapter.logAuthEvent({
    eventType: 'auth.failed', status: 'failed', provider: 'iam',
    flowId: context.flowId, appId: context.appId, clientId: context.clientId,
    clientType: context.clientType, deviceIdHash: context.deviceIdHash,
    deviceName: context.deviceName, platform: context.platform,
    osVersion: context.osVersion, appVersion: context.appVersion,
    sdkVersion: context.sdkVersion, authMethod: context.authMethod || 'oauth',
    stage, reasonCode, durationMs: authFlowDurationMs(saved?.created_at), request,
  });
}

/** Redirect browser to IAM /api/oauth/identity/authorize (PKCE). */
export async function iamPlatformOAuthStart(request, env, adapter, identity) {
  const url = new URL(request.url);
  const nativeStart = parseNativeStart(url, env);
  const authContext = await resolveAuthClientContext(request, {
    appId: identity?.app?.id || null,
    appVersion: identity?.app?.version || env.AGENTSAM_APP_VERSION || null,
    sdkVersion: env.AGENTSAM_SDK_VERSION || identity.app?.sdkVersion || null,
    clientType: nativeStart.native ? 'desktop' : 'browser',
    authMethod: 'oauth',
  });
  if (nativeStart.error) {
    await logFailure(adapter, request, { authContext, reasonCode: nativeStart.error, stage: 'authorization_start' });
    return Response.json({ ok: false, error: nativeStart.error }, { status: 400 });
  }
  const creds = resolveIamPlatformCredentials(env);
  if (!creds) {
    await logFailure(adapter, request, { authContext, reasonCode: 'iam_oauth_not_configured', stage: 'authorization_start' });
    return Response.json({ ok: false, error: 'iam_oauth_not_configured' }, 503);
  }

  const state = randomOAuthState();
  const codeVerifier = pkceVerifier();
  const codeChallenge = await pkceChallenge(codeVerifier);
  const redirectTo = identity?.resolvePostLoginPath(
    url.searchParams.get('next') || url.searchParams.get('return_to'),
  ) || '/';

  try {
    await adapter.saveOAuthState({
      state,
      provider: IAM_PLATFORM_STATE_PROVIDER,
      codeVerifier,
      redirectTo,
      appId: identity?.app?.id || null,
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
  } catch {
    await logFailure(adapter, request, { authContext, reasonCode: 'oauth_state_persist_failed', stage: 'authorization_start' });
    return Response.redirect(loginUrl(request, identity, 'oauth_start_failed'), 302);
  }

  await adapter.logAuthEvent({
    eventType: 'auth.started', status: 'ok', provider: 'iam',
    ...authContext, stage: 'authorization_start', request,
  });
  const callbackPath = providerCallbackPath(identity);
  const redirectUri = `${url.origin}${callbackPath}`;
  const authUrl = getIamAuthUrl({
    origin: creds.origin,
    clientId: creds.clientId,
    redirectUri,
    state,
    codeChallenge,
    scope: IAM_DEFAULT_OIDC_SCOPE,
  });
  const headers = new Headers({ Location: authUrl, 'Cache-Control': 'no-store' });
  const deviceCookie = authDeviceCookieHeader(authContext, request);
  if (deviceCookie) headers.set('Set-Cookie', deviceCookie);
  return new Response(null, { status: 302, headers });
}

/** Complete IAM provider callback and deliver a browser or native session. */
export async function iamPlatformOAuthCallback(request, env, adapter, identity) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const providerError = url.searchParams.get('error');
  let saved = null;
  if (state) {
    try { saved = await adapter.consumeOAuthState(state); } catch { /* logged below */ }
  }
  const authContext = authContextFromOAuthTransaction(saved);
  if (providerError || !code || !state) {
    await logFailure(adapter, request, {
      saved, authContext,
      reasonCode: providerError ? 'provider_denied' : (!state ? 'callback_state_missing' : 'callback_code_missing'),
      stage: 'provider_callback',
    });
    return Response.redirect(loginUrl(request, identity, 'oauth_failed'), 302);
  }
  if (!saved || saved.provider !== IAM_PLATFORM_STATE_PROVIDER) {
    await logFailure(adapter, request, { saved, authContext, reasonCode: 'oauth_state_invalid', stage: 'state_validation' });
    return Response.redirect(loginUrl(request, identity, 'state_mismatch'), 302);
  }
  const creds = resolveIamPlatformCredentials(env);
  if (!creds) {
    await logFailure(adapter, request, { saved, authContext, reasonCode: 'iam_oauth_not_configured', stage: 'provider_exchange' });
    return Response.redirect(loginUrl(request, identity, 'iam_oauth_not_configured'), 302);
  }

  await adapter.logAuthEvent({
    eventType: 'oauth.callback.received', status: 'ok', provider: 'iam',
    ...authContext, stage: 'provider_callback',
    durationMs: authFlowDurationMs(saved.created_at), request,
  });

  const callbackPath = providerCallbackPath(identity);
  const redirectUri = `${url.origin}${callbackPath}`;
  let token;
  try {
    token = await exchangeIamCode({
      origin: creds.origin,
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      code,
      codeVerifier: saved.code_verifier,
      redirectUri,
    });
  } catch {
    await logFailure(adapter, request, { saved, authContext, reasonCode: 'provider_token_exchange_failed', stage: 'provider_exchange' });
    return Response.redirect(loginUrl(request, identity, 'token_exchange_failed'), 302);
  }
  if (!token?.access_token) {
    await logFailure(adapter, request, { saved, authContext, reasonCode: 'provider_token_missing', stage: 'provider_exchange' });
    return Response.redirect(loginUrl(request, identity, 'token_exchange_failed'), 302);
  }

  let profile;
  try {
    profile = await fetchIamProfile({ origin: creds.origin, accessToken: token.access_token });
  } catch {
    await logFailure(adapter, request, { saved, authContext, reasonCode: 'provider_profile_fetch_failed', stage: 'identity_resolution' });
    return Response.redirect(loginUrl(request, identity, 'userinfo_failed'), 302);
  }
  const normalized = profile ? normalizeIamIdentity(profile) : null;
  if (!normalized?.subject || !normalized?.email) {
    await logFailure(adapter, request, { saved, authContext, reasonCode: 'provider_profile_incomplete', stage: 'identity_resolution' });
    return Response.redirect(loginUrl(request, identity, 'userinfo_failed'), 302);
  }

  let result;
  try {
    result = await identity.provisionOAuthUser({
      provider: 'iam',
      providerSubject: normalized.subject,
      email: normalized.email,
      displayName: normalized.name || normalized.email.split('@')[0] || 'User',
      sessionType: sessionTypeForTransaction(saved),
      authContext,
    });
  } catch (error) {
    await logFailure(adapter, request, {
      saved, authContext,
      reasonCode: error?.code === 'account_not_active' ? 'account_not_active' : 'identity_resolution_failed',
      stage: 'identity_resolution',
    });
    return Response.redirect(loginUrl(request, identity, 'identity_resolution_failed'), 302);
  }

  return finishOAuthLogin({
    request,
    env,
    identity,
    adapter,
    saved,
    result,
    loginPath: identity.routeRegistry.resolve(identity.app.id, IDENTITY_ROUTE_IDS.LOGIN),
  });
}

export { exchangeIamCode, fetchIamProfile, getIamAuthUrl };
