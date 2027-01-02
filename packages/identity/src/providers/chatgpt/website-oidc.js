import * as oidc from 'oauth4webapi';
import { pkceChallenge } from '../../oauth/pkce.js';
import { finishOAuthLogin } from '../../oauth/native-handoff.js';
import {
  authContextFromOAuthTransaction,
  authDeviceCookieHeader,
  resolveAuthClientContext,
} from '../../core/auth-observability.js';

export const OPENAI_SIGN_IN_START = '/api/oauth/openai/start';
export const OPENAI_SIGN_IN_CALLBACK = '/api/oauth/openai/callback';
const ISSUER = 'https://auth.openai.com';
const SCOPES = 'openid email profile';
const STATE_TTL = 600;
const RANDOM_VALUE = /^[A-Za-z0-9_-]{43}$/;

export function openAiWebsiteConfig(env, origin) {
  const { OPENAI_CLIENT_ID: clientId, AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET: clientSecret, OPENAI_REDIRECT_URI: redirectUri } = env;
  if (typeof clientId !== 'string' || !/^oaiapp_[A-Za-z0-9]+$/.test(clientId)
      || typeof clientSecret !== 'string' || !clientSecret.trim()
      || !origin.startsWith('https://') || redirectUri !== origin + OPENAI_SIGN_IN_CALLBACK) return null;
  return { clientId, clientSecret, redirectUri };
}

async function discoverOpenAi() {
  const issuer = new URL(ISSUER);
  const response = await oidc.discoveryRequest(issuer, { signal: AbortSignal.timeout(5000) });
  const server = await oidc.processDiscoveryResponse(issuer, response);
  for (const endpoint of [server.authorization_endpoint, server.token_endpoint, server.jwks_uri]) {
    const url = new URL(endpoint);
    if (url.origin !== ISSUER || url.username || url.password || url.hash) {
      throw new Error('openai_invalid_discovery_endpoint');
    }
  }
  return server;
}

const cookieName = (state) => '__Host-agentsam-openai-' + state;
const stateCookie = (state, binding, maxAge) =>
  cookieName(state) + '=' + binding + '; Path=/; Max-Age=' + maxAge + '; Secure; HttpOnly; SameSite=Lax';

function browserBinding(request, state) {
  const prefix = cookieName(state) + '=';
  const matches = (request.headers.get('Cookie') || '').split(/;\s*/).filter((part) => part.startsWith(prefix));
  return matches.length === 1 ? matches[0].slice(prefix.length) : '';
}

function transactionKey(config, appId, state, binding) {
  return pkceChallenge(JSON.stringify(['openai-website', config.clientId, config.redirectUri, appId, state, binding]));
}

// The fresh, server-only PKCE verifier also supplies independent nonce material.
const nonceFor = (verifier) => pkceChallenge('openai-id-token-nonce:' + verifier);

function redirect(location) {
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

export async function handleOpenAiWebsiteSignIn({ request, env, identity, adapter, loginPath }) {
  const url = new URL(request.url);
  const config = openAiWebsiteConfig(env, url.origin);
  const start = url.pathname === OPENAI_SIGN_IN_START;
  const states = url.searchParams.getAll('state');
  const state = states.length === 1 && RANDOM_VALUE.test(states[0]) ? states[0] : null;
  const loginError = (reason, next) => {
    const login = new URL(loginPath, url.origin);
    login.searchParams.set('error', reason);
    if (next) login.searchParams.set('next', next);
    const response = redirect(login.href);
    if (!start && state) response.headers.append('Set-Cookie', stateCookie(state, '', 0));
    return response;
  };
  if (!config) return loginError('openai_unavailable');

  if (start) {
    try {
      const server = await discoverOpenAi();
      const state = oidc.generateRandomState();
      const binding = oidc.generateRandomState();
      const codeVerifier = oidc.generateRandomCodeVerifier();
      const [codeChallenge, nonce, storedState, authContext] = await Promise.all([
        oidc.calculatePKCECodeChallenge(codeVerifier),
        nonceFor(codeVerifier),
        transactionKey(config, identity.app.id, state, binding),
        resolveAuthClientContext(request, { appId: identity.app.id, clientType: 'browser', authMethod: 'oauth' }),
      ]);
      const authorize = new URL(server.authorization_endpoint);
      for (const [key, value] of Object.entries({
        client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
        scope: SCOPES, state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256',
      })) authorize.searchParams.set(key, value);
      await adapter.createOAuthTransaction({
        ...authContext,
        appId: identity.app.id,
        state: storedState,
        provider: 'openai',
        codeVerifier,
        returnTo: identity.resolvePostLoginPath(url.searchParams.get('next')),
        ttlSeconds: STATE_TTL,
      });
      const response = redirect(authorize.href);
      response.headers.append('Set-Cookie', stateCookie(state, binding, STATE_TTL));
      const deviceCookie = authDeviceCookieHeader(authContext, request);
      if (deviceCookie) response.headers.append('Set-Cookie', deviceCookie);
      return response;
    } catch {
      return loginError('openai_unavailable');
    }
  }

  const binding = state ? browserBinding(request, state) : '';
  if (!RANDOM_VALUE.test(binding)) return loginError('openai_invalid_callback');
  let saved;
  try {
    saved = await adapter.consumeOAuthTransaction(await transactionKey(config, identity.app.id, state, binding));
  } catch {
    return loginError('openai_invalid_callback');
  }
  if (saved?.provider !== 'openai' || saved.app_id !== identity.app.id || !saved.code_verifier) {
    return loginError('openai_invalid_callback');
  }

  const fail = (reason) => loginError(reason, saved.redirect_to);
  const params = url.searchParams;
  const errors = params.getAll('error');
  const codes = params.getAll('code');
  const issuers = params.getAll('iss');
  if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== ISSUER)
      || ['id_token', 'access_token', 'token', 'response'].some((key) => params.has(key))) {
    return fail('openai_invalid_callback');
  }
  if (errors.length === 1 && errors[0] === 'access_denied' && codes.length === 0) {
    return fail('openai_cancelled');
  }
  if (errors.length || codes.length !== 1 || !codes[0]) return fail('openai_invalid_callback');

  let claims;
  try {
    const server = await discoverOpenAi();
    const client = { client_id: config.clientId, id_token_signed_response_alg: 'RS256', [oidc.clockTolerance]: 5 };
    const callback = oidc.validateAuthResponse(server, client, params, state);
    const tokenResponse = await oidc.authorizationCodeGrantRequest(
      server, client, oidc.ClientSecretBasic(config.clientSecret), callback, config.redirectUri,
      saved.code_verifier, { signal: AbortSignal.timeout(8000), additionalParameters: { client_id: config.clientId } },
    );
    const tokens = await oidc.processAuthorizationCodeResponse(server, client, tokenResponse, {
      expectedNonce: await nonceFor(saved.code_verifier), requireIdToken: true,
    });
    await oidc.validateApplicationLevelSignature(server, tokenResponse, { signal: AbortSignal.timeout(5000) });
    claims = oidc.getValidatedIdTokenClaims(tokens);
    if (!claims.sub.trim() || (claims.azp !== undefined && claims.azp !== config.clientId)
        || (claims.sid !== undefined && (typeof claims.sid !== 'string' || !claims.sid.trim()))) {
      return fail('openai_invalid_callback');
    }
  } catch {
    return fail('openai_invalid_callback');
  }

  const email = typeof claims.email === 'string' && claims.email_verified === true ? claims.email.trim().toLowerCase() : '';
  const authContext = authContextFromOAuthTransaction(saved);
  let result;
  try {
    result = await identity.provisionOAuthUser({
      provider: 'openai',
      providerSubject: JSON.stringify([claims.iss, config.clientId, claims.sub]),
      email: /^[^\s@]+@[^\s@]+$/.test(email) ? email : null,
      displayName: typeof claims.name === 'string' ? claims.name : null,
      sessionType: 'browser',
      authContext,
    });
  } catch (error) {
    return fail(error?.code === 'openai_email_verification_required' ? error.code : 'openai_account_failed');
  }
  const response = await finishOAuthLogin({ request, env, identity, adapter, saved, result, loginPath });
  response.headers.append('Set-Cookie', stateCookie(state, '', 0));
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
