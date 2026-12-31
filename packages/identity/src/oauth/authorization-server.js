/**
 * Portable OAuth 2.1 authorization server core: PKCE S256, resource-bound (RFC 8707) codes and
 * tokens, atomic code redemption, refresh rotation with replay revocation, revocation, and
 * metadata that advertises only what is configured. Authentication, consent UI, routing, signing
 * keys and persistence are injected; nothing here knows an application, domain or database.
 *
 * Account authority is never inferred from a user id: the host supplies authorizeAccount(), and it
 * is consulted at approval, at code redemption, at refresh and at token verification.
 * Rows without account_id/resource_id (or family_id for refresh) are historical and are refused.
 */
import { OAuthError, oauthErrorBody } from './oauth-error.js';
import { createClientRegistry, isLoopbackRedirect } from './client-registration.js';
import { CLIENT_ASSERTION_TYPE, readClientAssertion, verifyClientAssertion } from './client-assertion.js';
import { assertOAuthStoreContract } from './oauth-store.js';
import { TOKEN_EXCHANGE_GRANT } from './workload-federation.js';

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const sha256hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const pkceChallenge = async (v) => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(v))));
const split = (s) => [...new Set(String(s || '').split(/\s+/).filter(Boolean))];
const isoNow = () => Math.floor(Date.now() / 1000);

function redirectMatches(registered, presented) {
  if (registered.includes(presented)) return true;
  let p; try { p = new URL(presented); } catch { return false; }
  if (!isLoopbackRedirect(p)) return false;
  return registered.some((r) => { // RFC 8252: loopback port is variable
    try { const u = new URL(r); return isLoopbackRedirect(u) && u.hostname === p.hostname && u.pathname === p.pathname && u.search === p.search; } catch { return false; }
  });
}

const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
/** RFC 6749 2.3.1: Basic credentials are form-urlencoded before base64. Returns null when absent or malformed. */
function parseBasic(header) {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header || '');
  if (!m) return null;
  let raw; try { raw = atob(m[1]); } catch { return null; }
  const i = raw.indexOf(':');
  if (i < 1) return null;
  try { return { id: decodeURIComponent(raw.slice(0, i).replace(/\+/g, '%20')), secret: decodeURIComponent(raw.slice(i + 1).replace(/\+/g, '%20')) }; } catch { return null; }
}

export function createAuthorizationServer({
  issuer, store, authorizeAccount, endpoints,
  resources = [], oidc = null, now = isoNow,
  registration = {}, ttl = {}, confidentialClients = false, canIntrospect = null, tokenExchange = null,
} = {}) {
  if (typeof issuer !== 'string' || !/^https:\/\/[^?#]+$/.test(issuer)) throw new Error('authorization_server_issuer_required');
  assertOAuthStoreContract(store);
  if (typeof authorizeAccount !== 'function') throw new Error('authorization_server_requires_authorizeAccount');
  for (const k of ['authorization', 'token']) if (!/^https:\/\//.test(endpoints?.[k] || '')) throw new Error(`authorization_server_endpoint_required:${k}`);
  // refreshReuseGrace: a client that never received the rotation response (timeout, deploy, two
  // parallel refreshes) retries with the token it still holds. Inside this window that is a retry,
  // not theft. 0 restores strict rotation.
  const life = { code: 60, access: 3600, refresh: 2592000, refreshReuseGrace: 30, ...ttl };
  const served = new Set(resources);

  async function supportedScopes() {
    const all = new Set();
    for (const audience of served) {
      const r = await store.getResourceByAudience(audience);
      if (r?.is_active) for (const s of await store.listResourceScopes(r.id)) all.add(s.scope);
    }
    return all.size ? all : null;
  }
  // An arbitrary platform fetch is not a DNS-rebinding/SSRF boundary. The
  // deployment must explicitly supply a hardened metadata transport.
  const cimdEnabled = registration.cimd === true && typeof registration.cimdOptions?.fetch === 'function';
  if (registration.cimd === true && !cimdEnabled) throw new Error('authorization_server_cimd_requires_safe_fetch');
  const privateKeyJwt = cimdEnabled && registration.privateKeyJwt === true;
  if (privateKeyJwt && typeof store.consumeClientAssertion !== 'function') throw new Error('authorization_server_requires_assertion_replay_store');
  const registry = createClientRegistry({
    store, now, supportedScopes, privateKeyJwt,
    dcr: { enabled: registration.dcr !== false, clientIdPrefix: registration.clientIdPrefix || 'client_' },
    cimd: { ...(registration.cimdOptions || {}), enabled: cimdEnabled },
  });

  /**
   * Token-endpoint client authentication (RFC 6749 2.3). Public clients ("none") never present a
   * secret. Confidential clients must, by their registered method only; a secret sent by another
   * method is refused. Disabled unless the host opts in with confidentialClients: true (fail closed).
   */
  async function authenticateClient(p, ctx = {}) {
    const basic = parseBasic(ctx.authorization);
    const assertionAttempted = p.client_assertion !== undefined || p.client_assertion_type !== undefined;
    const attempted = !!ctx.authorization || p.client_secret !== undefined || assertionAttempted;
    if (basic && p.client_id && p.client_id !== basic.id) throw new OAuthError('invalid_request', 'client_id does not match the Authorization header', 400);
    if (basic && p.client_secret !== undefined) throw new OAuthError('invalid_request', 'only one client authentication method may be used', 400);
    const reject = () => Object.assign(new OAuthError('invalid_client', 'client authentication failed', 401), { basicChallenge: !!basic });
    if (assertionAttempted && (ctx.authorization || p.client_secret !== undefined || p.client_assertion_type !== CLIENT_ASSERTION_TYPE)) throw reject();
    const parsed = assertionAttempted ? readClientAssertion(p.client_assertion) : null;
    const client = await registry.resolve(basic ? basic.id : p.client_id || parsed?.claims?.sub);
    const method = client.tokenEndpointAuthMethod;
    const methods = client.registrationMethod === 'cimd' && client.authMetadata?.methods
      ? client.authMetadata.methods : [method];
    if (assertionAttempted) {
      if (!privateKeyJwt || !methods.includes('private_key_jwt')) throw reject();
      await verifyClientAssertion({ parsed, client, issuer, now, fetchJwks: registry.fetchClientJwks, consume: store.consumeClientAssertion });
      return { ...client, authenticatedMethod: 'private_key_jwt' };
    }
    if (!attempted && methods.includes('none')) return { ...client, authenticatedMethod: 'none' };
    if (method === 'none' || client.registrationMethod === 'cimd' || !confidentialClients || !client.secretHash) throw reject();
    let presented = null;
    if (method === 'client_secret_basic' && basic) presented = basic.secret;
    else if (method === 'client_secret_post' && !ctx.authorization && typeof p.client_secret === 'string') presented = p.client_secret;
    if (!presented || !safeEqual(await sha256hex(presented), client.secretHash)) throw reject();
    return { ...client, authenticatedMethod: method };
  }

  async function activeResource(audience) {
    if (!audience || !served.has(audience)) throw new OAuthError('invalid_target', 'unknown or unsupported resource');
    const r = await store.getResourceByAudience(audience);
    if (!r || !r.is_active) throw new OAuthError('invalid_target', 'resource is not active');
    return r;
  }

  /** Step 1: validate an authorization request. The host renders consent from the result. */
  async function validateAuthorizationRequest(p = {}) {
    // Errors before the client/redirect are verified must NOT be redirected to p.redirect_uri.
    const client = await registry.resolve(p.client_id);
    if (!p.redirect_uri || !redirectMatches(client.redirectUris, p.redirect_uri)) throw new OAuthError('invalid_request', 'redirect_uri does not match a registered URI');
    const fail = (code, d) => Object.assign(new OAuthError(code, d), { redirectable: true, redirectUri: p.redirect_uri, state: p.state });
    if (p.response_type !== 'code') throw fail('unsupported_response_type', 'response_type must be code');
    if (p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge || '')) throw fail('invalid_request', 'PKCE with S256 is required');
    let resource;
    // Plain OIDC clients send no resource indicator: identity-only scopes get the sign-in audience.
    const asked = split(p.scope);
    const signInOnly = asked.includes('openid') && asked.every((s) => ['openid', 'profile', 'email'].includes(s));
    const audience = p.resource || (signInOnly ? oidc?.identityResources?.[0] : undefined);
    try { resource = await activeResource(audience); } catch (e) { throw fail(e.code, e.description); }
    const offered = await store.listResourceScopes(resource.id);
    const offeredSet = new Set(offered.map((s) => s.scope));
    // Include resource requirements in the displayed consent and registration checks.
    const required = offered.filter((s) => Number(s.required) === 1).map((s) => s.scope);
    const scopes = [...new Set([...split(p.scope), ...required])];
    if (!scopes.length) throw fail('invalid_scope', 'scope is required');
    if (scopes.some((s) => !offeredSet.has(s))) throw fail('invalid_scope', 'scope is not offered by this resource');
    if (client.scope) {
      const registered = new Set(split(client.scope));
      if (scopes.some((s) => !registered.has(s))) throw fail('invalid_scope', 'scope exceeds the client registration');
    }
    return { client, resource, scopes, scopeDetails: offered.filter((s) => scopes.includes(s.scope)), redirectUri: p.redirect_uri, state: p.state, codeChallenge: p.code_challenge, nonce: p.nonce || null };
  }

  /** Step 2: after the host authenticated the actor and obtained consent. */
  async function approveAuthorization({ request, actorId, accountId, authTime = now() } = {}) {
    if (!request?.client || !actorId || !accountId) throw new OAuthError('invalid_request', 'actor, account and validated request are required');
    if (!(await authorizeAccount({ actorId, accountId, clientId: request.client.clientId, resource: request.resource.audience }))) {
      throw Object.assign(new OAuthError('access_denied', 'the actor may not authorize for this account', 403), { redirectable: true, redirectUri: request.redirectUri, state: request.state });
    }
    const t = now();
    const code = random();
    const scopesJson = JSON.stringify(request.scopes);
    await store.insertGrant({ id: `grant_${random(12)}`, client_id: request.client.clientId, user_id: actorId, scopes_json: scopesJson, now: t, account_id: accountId, resource_id: request.resource.id });
    await store.insertCode({
      code_hash: await sha256hex(code), client_id: request.client.clientId, user_id: actorId, redirect_uri: request.redirectUri,
      scopes_json: scopesJson, code_challenge: request.codeChallenge, expires_at: t + life.code, now: t,
      account_id: accountId, resource_id: request.resource.id,
      nonce: request.scopes.includes('openid') ? request.nonce : null, auth_time: request.scopes.includes('openid') ? authTime : null,
    });
    const u = new URL(request.redirectUri);
    u.searchParams.set('code', code);
    if (request.state) u.searchParams.set('state', request.state);
    u.searchParams.set('iss', issuer);
    return u.toString();
  }

  function errorRedirect(e) {
    const u = new URL(e.redirectUri);
    u.searchParams.set('error', e.code);
    if (e.description) u.searchParams.set('error_description', e.description);
    if (e.state) u.searchParams.set('state', e.state);
    u.searchParams.set('iss', issuer);
    return u.toString();
  }

  async function mintTokens({ client, row, scopes, familyId, resource, withRefresh }) {
    const t = now();
    const access = random();
    const refresh = withRefresh ? random() : null;
    const base = {
      client_id: client.clientId, user_id: row.user_id, scopes_json: JSON.stringify(scopes), account_id: row.account_id,
      resource_id: row.resource_id, family_id: familyId, authorization_id: row.authorization_id ?? null, now: t,
    };
    // The refresh token is written first so stores whose access tokens reference their refresh
    // token (to derive family and revocation) can link them. Ids are generated here, not by the store.
    const refreshId = refresh ? `rt_${random(12)}` : null;
    if (refresh) await store.insertRefreshToken({ ...base, id: refreshId, token_hash: await sha256hex(refresh), expires_at: t + life.refresh });
    await store.insertAccessToken({ ...base, id: `at_${random(12)}`, refresh_token_id: refreshId, token_hash: await sha256hex(access), expires_at: t + life.access });
    return {
      access_token: access, token_type: 'Bearer', expires_in: life.access, scope: scopes.join(' '),
      ...(refresh ? { refresh_token: refresh } : {}),
    };
  }
  const bound = (r) => !!(r && r.account_id && r.resource_id && r.user_id);

  async function codeGrant(p, ctx) {
    const client = await authenticateClient(p, ctx);
    if (!client.grantTypes.includes('authorization_code')) throw new OAuthError('unauthorized_client', 'client may not use this grant');
    if (!p.code || !p.code_verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier)) throw new OAuthError('invalid_request', 'code and a valid code_verifier are required');
    // Burn first: a wrong verifier or mismatch must not leave a reusable code behind.
    const row = await store.redeemCode(await sha256hex(p.code), now());
    if (!row) throw new OAuthError('invalid_grant', 'authorization code is invalid, expired or already used');
    if (row.client_id !== client.clientId) throw new OAuthError('invalid_grant', 'code was issued to another client');
    if (!p.redirect_uri || row.redirect_uri !== p.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match the authorization request');
    if (!bound(row)) throw new OAuthError('invalid_grant', 'authorization has no account or resource binding');
    if ((await pkceChallenge(p.code_verifier)) !== row.code_challenge) throw new OAuthError('invalid_grant', 'PKCE verification failed');
    const res = await store.getResourceById(row.resource_id);
    if (!res?.is_active || !served.has(res.audience)) throw new OAuthError('invalid_grant', 'resource is no longer available');
    if (p.resource && p.resource !== res.audience) throw new OAuthError('invalid_target', 'resource does not match the authorization');
    if (!(await authorizeAccount({ actorId: row.user_id, accountId: row.account_id, clientId: client.clientId, resource: res.audience }))) {
      throw new OAuthError('invalid_grant', 'account authority is no longer valid');
    }
    const scopes = JSON.parse(row.scopes_json || '[]');
    let idToken = null;
    if (scopes.includes('openid') && oidc && (oidc.resource === res.audience || oidc.identityResources?.includes(res.audience))) {
      idToken = await oidc.service.issueIdToken({
        issuer, resource: res.audience, subject: row.user_id, accountId: row.account_id, clientId: client.clientId,
        scopes, nonce: row.nonce ?? undefined, authTime: row.auth_time ?? undefined,
      });
    }
    const out = await mintTokens({ client, row, scopes, familyId: `fam_${random(12)}`, resource: res, withRefresh: client.grantTypes.includes('refresh_token') });
    return idToken ? { ...out, id_token: idToken } : out;
  }

  async function refreshGrant(p, ctx) {
    const client = await authenticateClient(p, ctx);
    if (!client.grantTypes.includes('refresh_token')) throw new OAuthError('unauthorized_client', 'client may not use this grant');
    if (!p.refresh_token) throw new OAuthError('invalid_request', 'refresh_token is required');
    const hash = await sha256hex(p.refresh_token);
    const current = await store.getRefreshToken(hash);
    if (!current || current.client_id !== client.clientId) throw new OAuthError('invalid_grant', 'refresh token is invalid');
    if (!bound(current) || !current.family_id) throw new OAuthError('invalid_grant', 'refresh token has no account, resource or family binding');
    if (await store.isFamilyRevoked(current.family_id)) throw new OAuthError('invalid_grant', 'refresh token family revoked');
    // Client mistakes must not burn the token: check what the request asks for BEFORE rotating.
    const originalScopes = JSON.parse(current.scopes_json || '[]');
    const asked = split(p.scope);
    if (asked.some((s) => !originalScopes.includes(s))) throw new OAuthError('invalid_scope', 'scope exceeds the original grant');
    // Everything that can fail runs BEFORE rotating, so a transient fault never burns the token.
    const res = await store.getResourceById(current.resource_id);
    if (p.resource && (!res || p.resource !== res.audience)) throw new OAuthError('invalid_target', 'resource does not match the authorization');
    const ok = res?.is_active && served.has(res.audience)
      && await authorizeAccount({ actorId: current.user_id, accountId: current.account_id, clientId: client.clientId, resource: res.audience });
    if (!ok) { await store.revokeFamily(current.family_id, now()); throw new OAuthError('invalid_grant', 'authorization is no longer valid'); }
    const t = now();
    const rotated = await store.rotateRefreshToken(hash, t);
    let row = rotated;
    if (!rotated) {
      const latest = await store.getRefreshToken(hash);
      const spent = latest?.rotated_at != null;
      const retry = spent && life.refreshReuseGrace > 0 && latest.revoked_at == null
        && Number(latest.expires_at) > t && t - Number(latest.rotated_at) <= life.refreshReuseGrace;
      // Reuse of a superseded token outside the retry window is replay: kill the entire family.
      if (spent && !retry) await store.revokeFamily(current.family_id, now());
      if (!retry) throw new OAuthError('invalid_grant', 'refresh token is invalid, expired or already used');
      row = latest;
    }
    if (await store.isFamilyRevoked(row.family_id)) throw new OAuthError('invalid_grant', 'refresh token family revoked');
    let out;
    try {
      out = await mintTokens({ client, row, scopes: asked.length ? asked : originalScopes, familyId: row.family_id, resource: res, withRefresh: true });
    } catch (error) {
      // Nothing reached the client, so hand the token back. Best effort: keep the original error.
      if (rotated) await store.releaseRefreshToken?.(hash, t)?.catch(() => {});
      throw error;
    }
    if (await store.isFamilyRevoked(row.family_id)) {
      await store.revokeFamily(row.family_id, now());
      throw new OAuthError('invalid_grant', 'refresh token family revoked');
    }
    return out;
  }

  if (tokenExchange !== null && typeof tokenExchange !== 'function') throw new Error('authorization_server_invalid_token_exchange');
  async function token(params = {}, ctx = {}) {
    if (params.grant_type === 'authorization_code') return codeGrant(params, ctx);
    if (params.grant_type === 'refresh_token') return refreshGrant(params, ctx);
    if (params.grant_type === TOKEN_EXCHANGE_GRANT && tokenExchange) return tokenExchange(params, ctx);
    throw new OAuthError('unsupported_grant_type', 'grant_type is not supported by this authorization server');
  }

  /** Adapter for the portable OIDC service and for resource servers. Returns null for anything untrustworthy. */
  async function verifyAccessToken(accessToken, { issuer: iss, resource } = {}) {
    if (iss !== undefined && iss !== issuer) return null;
    if (!accessToken || typeof accessToken !== 'string') return null;
    const row = await store.getAccessToken(await sha256hex(accessToken));
    if (!bound(row) || !row.family_id) return null;
    const res = await store.getResourceById(row.resource_id);
    if (!res?.is_active || !served.has(res.audience) || (resource && res.audience !== resource)) return null;
    if (row.revoked_at != null || Number(row.expires_at) <= now() || await store.isFamilyRevoked(row.family_id)) return null;
    if (!(await authorizeAccount({ actorId: row.user_id, accountId: row.account_id, clientId: row.client_id, resource: res.audience }))) return null;
    return {
      issuer, resource: res.audience, subject: row.user_id, accountId: row.account_id, clientId: row.client_id,
      scopes: JSON.parse(row.scopes_json || '[]'), tokenType: 'access', expiresAt: Number(row.expires_at), revoked: false,
    };
  }

  /** RFC 7009. Unknown tokens succeed silently; another client's token is never revoked. */
  async function revoke(params = {}, ctx = {}) {
    const { token: value } = params;
    if (!value) return;
    const client = await authenticateClient(params, ctx);
    const hash = await sha256hex(value);
    const row = (await store.getRefreshToken(hash)) || (await store.getAccessToken(hash));
    if (!row || row.client_id !== client.clientId || !row.family_id) return;
    await store.revokeFamily(row.family_id, now());
  }

  /**
   * RFC 7662. The caller must be an authenticated confidential client. By default it may only
   * introspect tokens issued to itself; hosts widen this with canIntrospect({ caller, tokenClientId, resource }).
   * Anything unverifiable, foreign or unauthorized is reported as { active: false } with no detail.
   */
  async function introspect(params = {}, ctx = {}) {
    const caller = await authenticateClient(params, ctx);
    if (caller.authenticatedMethod === 'none') throw Object.assign(new OAuthError('invalid_client', 'client authentication failed', 401), { basicChallenge: !!ctx.authorization });
    const inactive = { active: false };
    const value = params.token;
    if (!value || typeof value !== 'string') return inactive;
    const hash = await sha256hex(value);
    const hint = params.token_type_hint;
    const tryAccess = async () => {
      const g = await verifyAccessToken(value);
      if (!g) return null;
      if (!(g.clientId === caller.clientId || (canIntrospect && await canIntrospect({ caller, tokenClientId: g.clientId, resource: g.resource })))) return inactive;
      return { active: true, scope: g.scopes.join(' '), client_id: g.clientId, sub: g.subject, aud: g.resource, iss: issuer, exp: g.expiresAt, token_type: 'Bearer' };
    };
    const tryRefresh = async () => {
      const r = await store.getRefreshToken(hash);
      if (!r || !bound(r) || !r.family_id || r.rotated_at != null || r.revoked_at != null || Number(r.expires_at) <= now() || await store.isFamilyRevoked(r.family_id)) return null;
      const res = await store.getResourceById(r.resource_id);
      if (!res?.is_active || !served.has(res.audience)) return null;
      if (!(r.client_id === caller.clientId || (canIntrospect && await canIntrospect({ caller, tokenClientId: r.client_id, resource: res.audience })))) return inactive;
      return { active: true, scope: JSON.parse(r.scopes_json || '[]').join(' '), client_id: r.client_id, sub: r.user_id, aud: res.audience, iss: issuer, exp: Number(r.expires_at), token_type: 'refresh_token' };
    };
    const order = hint === 'refresh_token' ? [tryRefresh, tryAccess] : [tryAccess, tryRefresh];
    for (const t of order) { const out = await t(); if (out) return out; }
    return inactive;
  }

  async function metadata() {
    const scopes = await supportedScopes();
    const base = {
      issuer, authorization_endpoint: endpoints.authorization, token_endpoint: endpoints.token,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token', ...(tokenExchange ? [TOKEN_EXCHANGE_GRANT] : [])],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', ...(confidentialClients ? ['client_secret_basic', 'client_secret_post'] : []), ...(privateKeyJwt ? ['private_key_jwt'] : [])],
      ...(privateKeyJwt ? { token_endpoint_auth_signing_alg_values_supported: ['RS256'] } : {}),
      ...(confidentialClients && endpoints.introspection ? {
        introspection_endpoint: endpoints.introspection,
        introspection_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      } : {}),
      authorization_response_iss_parameter_supported: true,
      ...(scopes ? { scopes_supported: [...scopes] } : {}),
      ...(registration.dcr !== false && endpoints.registration ? { registration_endpoint: endpoints.registration } : {}),
      ...(cimdEnabled ? { client_id_metadata_document_supported: true } : {}),
      ...(endpoints.revocation ? { revocation_endpoint: endpoints.revocation } : {}),
    };
    if (!oidc) return base;
    const d = oidc.service.discovery();
    return {
      ...base, ...{ userinfo_endpoint: d.userinfo_endpoint, jwks_uri: d.jwks_uri,
        subject_types_supported: d.subject_types_supported, id_token_signing_alg_values_supported: d.id_token_signing_alg_values_supported,
        claims_supported: d.claims_supported },
      scopes_supported: [...new Set([...(base.scopes_supported || []), ...d.scopes_supported])],
    };
  }

  const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store', pragma: 'no-cache' } });
  const wrap = async (fn) => {
    try { return await fn(); } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      const res = json(oauthErrorBody(e), e.status);
      if (e.code === 'invalid_client' && e.basicChallenge) res.headers.set('www-authenticate', 'Basic realm="oauth", charset="UTF-8"');
      return res;
    }
  };
  const form = async (request) => {
    const body = new URLSearchParams(await request.text());
    if (body.getAll('grant_type').includes(TOKEN_EXCHANGE_GRANT)) {
      if (!String(request.headers.get('content-type') || '').toLowerCase().startsWith('application/x-www-form-urlencoded')
          || [...body.keys()].some(key => body.getAll(key).length > 1))
        throw new OAuthError('invalid_request', 'token exchange requires unique form parameters', 400);
    }
    return Object.fromEntries(body);
  };
  const ctxOf = (request) => ({ authorization: request.headers.get('authorization') });

  return Object.freeze({
    issuer, endpoints: Object.freeze({ ...endpoints }),
    metadata, validateAuthorizationRequest, approveAuthorization, errorRedirect, token, verifyAccessToken, revoke,
    registerClient: (body) => registry.register(body),
    resolveClient: (id) => registry.resolve(id),
    handleRegistrationRequest: (request) => wrap(async () => {
      let body; try { body = await request.json(); } catch { throw new OAuthError('invalid_client_metadata', 'body must be JSON'); }
      return json(await registry.register(body), 201);
    }),
    handleTokenRequest: (request) => wrap(async () => json(await token(await form(request), ctxOf(request)))),
    handleRevocationRequest: (request) => wrap(async () => { await revoke(await form(request), ctxOf(request)); return json({}); }),
    introspect,
    handleIntrospectionRequest: (request) => wrap(async () => json(await introspect(await form(request), ctxOf(request)))),
  });
}
