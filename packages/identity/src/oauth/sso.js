/** Tenant-configured OpenID Connect; no vendor-specific credentials or URLs. */
import { computeDiscoveryUrl, validateDiscoveryDocument } from '@better-auth/sso';
import { createDohResolver, isPrivateHostname, isPublicIpAddress } from './cimd-safe-fetch.js';
export const SSO_PATH_PREFIX = '/api/oauth/sso/';
export const parseSsoPath = (path) => {
  const m = /^\/api\/oauth\/sso\/([A-Za-z0-9_-]{1,64})\/(start|callback)$/.exec(path);
  return m ? { id: m[1], action: m[2] } : null;
};

export function publicHttps(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.hash &&
      !u.port && !isPrivateHostname(u.hostname) && !/^[\d.]+$|^\[/.test(u.hostname);
  } catch { return false; }
}

export function normalizeSsoDomain(value) {
  const domain = String(value || '').trim().toLowerCase();
  if (domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain) ||
      isPrivateHostname(domain)) return null;
  return domain;
}
export function emailMatchesDomain(email, domain) {
  return typeof email === 'string' && /^[^@\s]+@[^@\s]+$/.test(email) &&
    email.split('@')[1].toLowerCase() === domain;
}

/** Reuse the SDK public-DNS checks for all provider traffic, including POST. */
export async function ssoFetchJson(input, init = {}, fetchImpl = fetch) {
  if (!publicHttps(input)) throw new Error('sso_endpoint_invalid');
  const urls = new URL(input);
  const answers = await createDohResolver({ fetchImpl })(urls.hostname);
  if (!answers.length || answers.some(x => !isPublicIpAddress(x))) throw new Error('sso_endpoint_not_public');
  const res = await fetchImpl(urls.toString(), { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error('sso_provider_unavailable');
  // Bound response memory before decoding untrusted JSON.
  const reader = res.body?.getReader();
  if (!reader) throw new Error('sso_response_invalid');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 262144) throw new Error('sso_response_too_large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function discoverSsoIssuer(issuer, fetchImpl = fetch, publicClient = false) {
  if (!publicHttps(issuer) || new URL(issuer).search) throw new Error('sso_issuer_invalid');
  // Use Better Auth's OIDC discovery parser while retaining AgentSam's
  // DNS/public-IP, size, timeout, no-redirect and provider policy checks.
  const doc = await ssoFetchJson(computeDiscoveryUrl(issuer), {}, fetchImpl);
  try { validateDiscoveryDocument(doc, issuer); }
  catch { throw new Error('sso_discovery_unsupported'); }
  if (![doc.authorization_endpoint, doc.token_endpoint, doc.userinfo_endpoint, doc.jwks_uri].every(publicHttps) ||
      !doc.id_token_signing_alg_values_supported?.includes('RS256') ||
      (doc.code_challenge_methods_supported && !doc.code_challenge_methods_supported.includes('S256')) ||
      (publicClient ? !doc.token_endpoint_auth_methods_supported?.includes('none') :
        (doc.token_endpoint_auth_methods_supported && !doc.token_endpoint_auth_methods_supported.includes('client_secret_post') &&
        !doc.token_endpoint_auth_methods_supported.includes('client_secret_basic')))) throw new Error('sso_discovery_unsupported');
  return { issuer, authUrl: doc.authorization_endpoint, tokenUrl: doc.token_endpoint,
    userInfoUrl: doc.userinfo_endpoint, jwksUri: doc.jwks_uri,
    tokenAuthMethod: publicClient ? 'none' : doc.token_endpoint_auth_methods_supported?.includes('client_secret_post') ? 'client_secret_post' : 'client_secret_basic' };
}

export function ssoCredentials(definition, { id, origin }) {
  const { clientId, clientSecret, issuer, jwksUri, authUrl, tokenUrl, userInfoUrl, domain, tokenAuthMethod } = definition || {};
  if (!clientId || (tokenAuthMethod === 'none' ? Boolean(clientSecret) : !clientSecret) || !normalizeSsoDomain(domain) ||
      ![issuer, jwksUri, authUrl, tokenUrl, userInfoUrl].every(publicHttps) ||
      !['client_secret_basic', 'client_secret_post', 'none'].includes(tokenAuthMethod)) return null;
  const redirectUri = origin + SSO_PATH_PREFIX + id + '/callback';
  if (definition.redirectUri && definition.redirectUri !== redirectUri) return null;
  return { lane: 'sso', clientId, clientSecret, redirectUri,
    sso: { issuer, jwksUri, authUrl, tokenUrl, userInfoUrl, domain, tokenAuthMethod, scopes: definition.scopes || [], fetch: definition.fetch } };
}
export function ssoAuthorizationUrl(creds, { state, codeChallenge, nonce }) {
  const url = new URL(creds.sso.authUrl);
  const scopes = [...new Set(['openid', 'email', 'profile', ...creds.sso.scopes])];
  for (const [key, value] of Object.entries({
    client_id: creds.clientId, redirect_uri: creds.redirectUri, response_type: 'code',
    scope: scopes.join(' '), state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256',
  })) url.searchParams.set(key, value);
  return url.toString();
}
export async function ssoNonce(state) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('agentsam-sso-nonce:' + state));
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
}
export function ssoStateCookie(state, maxAge = 600) {
  return '__Host-agentsam-sso=' + state + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge;
}
export function ssoStateMatches(request, state) {
  return (request.headers.get('cookie') || '').split(';').some(c => c.trim() === '__Host-agentsam-sso=' + state);
}
export async function exchangeSsoCode(creds, { code, codeVerifier }, fetchImpl = creds.sso.fetch || fetch) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: creds.redirectUri });
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (creds.sso.tokenAuthMethod === 'client_secret_basic') {
    const enc = value => new URLSearchParams({ x: value }).toString().slice(2);
    headers.Authorization = 'Basic ' + btoa(enc(creds.clientId) + ':' + enc(creds.clientSecret));
  } else { body.set('client_id', creds.clientId); if (creds.sso.tokenAuthMethod === 'client_secret_post') body.set('client_secret', creds.clientSecret); }
  return ssoFetchJson(creds.sso.tokenUrl, { method: 'POST', headers, body }, fetchImpl);
}

function decodePart(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('sso_token_invalid');
  return Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}
export async function verifySsoIdToken(creds, token, nonce, fetchImpl = creds.sso.fetch || fetch, now = Math.floor(Date.now()/1000)) {
  if (typeof token !== 'string' || token.length > 32768) throw new Error('sso_token_invalid');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('sso_token_invalid');
  const [header, claims] = parts.slice(0, 2).map(p => JSON.parse(new TextDecoder().decode(decodePart(p))));
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit ||
      claims.iss !== creds.sso.issuer || aud.length !== 1 || aud[0] !== creds.clientId ||
      (claims.azp !== undefined && claims.azp !== creds.clientId) || claims.nonce !== nonce ||
      !Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)) ||
      typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new Error('sso_token_claims_invalid');
  const { keys } = await ssoFetchJson(creds.sso.jwksUri, {}, fetchImpl);
  const matching = Array.isArray(keys) ? keys.filter(k => k.kid === header.kid && k.kty === 'RSA' &&
    (!k.use || k.use === 'sig') && (!k.alg || k.alg === 'RS256')) : [];
  if (matching.length !== 1) throw new Error('sso_signing_key_invalid');
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', matching[0], algorithm, false, ['verify']);
  if (key.algorithm.modulusLength < 2048 || !await crypto.subtle.verify(algorithm, key, decodePart(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1]))) throw new Error('sso_token_signature_invalid');
  return claims;
}

export async function fetchSsoProfile(creds, accessToken, fetchImpl = creds.sso.fetch || fetch) {
  return ssoFetchJson(creds.sso.userInfoUrl, { headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }, fetchImpl);
}
