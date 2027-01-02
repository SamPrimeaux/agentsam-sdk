/** Sign in with ChatGPT (confidential website identity), not hosted headers or inference. */
import { pkceChallenge } from '../../oauth/pkce.js';
export const OPENAI_ISSUER = 'https://auth.openai.com';
export const OPENAI_CALLBACK_PATH = '/api/oauth/openai/callback';
export const OPENAI_SCOPE = 'openid profile email';
const discoveryUrl = OPENAI_ISSUER + '/.well-known/openid-configuration';
export const OPENAI_STATE_PREFIX = 'openai_';

export function openAIWebCredentials(env, prefix = 'AGENTSAM') {
  const clientId = String(env?.[prefix + '_OPENAI_OAUTH_CLIENT_ID'] || '').trim();
  const clientSecret = String(env?.[prefix + '_OPENAI_OAUTH_CLIENT_SECRET'] || '').trim();
  const redirectUri = String(env?.[prefix + '_OPENAI_OAUTH_REDIRECT_URI'] || '').trim();
  if (!/^oaiapp_[A-Za-z0-9_-]+$/.test(clientId) || !clientSecret || !redirectUri) return null;
  try {
    const callback = new URL(redirectUri);
    if (callback.protocol !== 'https:' || callback.pathname !== OPENAI_CALLBACK_PATH ||
        callback.username || callback.password || callback.port || callback.search || callback.hash ||
        callback.href !== redirectUri) return null;
  } catch { return null; }
  return { clientId, clientSecret, redirectUri, provider: 'openai', lane: 'openai_oidc' };
}

async function jsonAt(url, init, fetchImpl) {
  const parsed = new URL(url);
  if (parsed.origin !== OPENAI_ISSUER || parsed.username || parsed.password || parsed.hash) throw new Error('openai_endpoint_invalid');
  const response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('openai_provider_unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('openai_provider_response_invalid');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 262144) throw new Error('openai_provider_response_too_large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function discoverOpenAI(fetchImpl = fetch) {
  const doc = await jsonAt(discoveryUrl, {}, fetchImpl);
  if (doc.issuer !== OPENAI_ISSUER || !doc.id_token_signing_alg_values_supported?.includes('RS256') ||
      !doc.code_challenge_methods_supported?.includes('S256') ||
      !doc.token_endpoint_auth_methods_supported?.includes('client_secret_basic')) throw new Error('openai_discovery_invalid');
  for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    const url = new URL(doc[field]);
    if (url.origin !== OPENAI_ISSUER || url.username || url.password || url.hash || url.search) throw new Error('openai_discovery_invalid');
  }
  return doc;
}

// Domain-separated hashes of the cryptographically random, server-only PKCE verifier.
// No schema columns are needed for the nonce and independent browser binding.
export const openAINonce = verifier => pkceChallenge('openai-nonce:' + verifier);
export const openAIBrowserBinding = verifier => pkceChallenge('openai-browser:' + verifier);
const cookieName = '__Host-agentsam-openai';
export function openAIStateCookie(binding, maxAge = 600) {
  return cookieName + '=' + binding + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge;
}
export function openAIStateMatches(request, binding) {
  return (request.headers.get('cookie') || '').split(';').some(cookie => cookie.trim() === cookieName + '=' + binding);
}
export async function openAIAuthorizationUrl(creds, { state, codeChallenge, nonce }, fetchImpl = fetch) {
  const discovery = await discoverOpenAI(fetchImpl);
  const url = new URL(discovery.authorization_endpoint);
  for (const [key, value] of Object.entries({ client_id: creds.clientId, redirect_uri: creds.redirectUri,
    response_type: 'code', scope: OPENAI_SCOPE, state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256' })) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}
function decode(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('openai_token_invalid');
  return Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}
export async function verifyOpenAIIdToken(creds, token, nonce, discovery, fetchImpl = fetch, now = Math.floor(Date.now()/1000)) {
  if (typeof token !== 'string' || token.length > 32768) throw new Error('openai_token_invalid');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('openai_token_invalid');
  const [header, claims] = parts.slice(0, 2).map(p => JSON.parse(new TextDecoder().decode(decode(p))));
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.crit ||
      claims.iss !== OPENAI_ISSUER || aud.length !== 1 || aud[0] !== creds.clientId ||
      (claims.azp !== undefined && claims.azp !== creds.clientId) || claims.nonce !== nonce ||
      !Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)) ||
      typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new Error('openai_token_claims_invalid');
  const { keys } = await jsonAt(discovery.jwks_uri, {}, fetchImpl);
  const matching = Array.isArray(keys) ? keys.filter(k => k.kid === header.kid && k.kty === 'RSA' &&
    (!k.use || k.use === 'sig') && (!k.alg || k.alg === 'RS256')) : [];
  if (matching.length !== 1) throw new Error('openai_signing_key_invalid');
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', matching[0], algorithm, false, ['verify']);
  if (key.algorithm.modulusLength < 2048 || !await crypto.subtle.verify(algorithm, key, decode(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1]))) throw new Error('openai_token_signature_invalid');
  return claims;
}
export async function normalizeOpenAIClaims(creds, claims) {
  if (claims.email_verified !== true || typeof claims.email !== 'string' ||
      claims.email.length > 254 || !/^[^@\s]+@[^@\s]+$/.test(claims.email)) throw new Error('openai_verified_email_required');
  // Persist the complete issuer/client/subject tuple as a deterministic opaque key.
  // Different registrations never silently become the same provider identity.
  const subject = await pkceChallenge(JSON.stringify([OPENAI_ISSUER, creds.clientId, claims.sub]));
  return { subject, email: claims.email.trim().toLowerCase(), name: typeof claims.name === 'string' ? claims.name.slice(0, 255) : claims.email };
}
export async function exchangeOpenAIIdentity(creds, { code, codeVerifier }, fetchImpl = fetch) {
  const discovery = await discoverOpenAI(fetchImpl);
  const encode = value => new URLSearchParams({ x: value }).toString().slice(2);
  const token = await jsonAt(discovery.token_endpoint, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(encode(creds.clientId) + ':' + encode(creds.clientSecret)),
      'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: creds.redirectUri }),
  }, fetchImpl);
  const claims = await verifyOpenAIIdToken(creds, token.id_token, await openAINonce(codeVerifier), discovery, fetchImpl);
  // Neither the access token nor refresh token leaves this identity-only exchange.
  return normalizeOpenAIClaims(creds, claims);
}
