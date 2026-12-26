/**
 * Dynamic Client Registration (RFC 7591) and Client ID Metadata Documents (CIMD).
 * CIMD negotiates from the methods and grants offered by the document; DCR
 * remains public-client only. PKCE is enforced by the
 * authorization server. Persistence, fetching and host policy are injected.
 */
import { OAuthError } from './oauth-error.js';
import { isPrivateHostname } from './cimd-safe-fetch.js';

const BAD_SCHEMES = new Set(['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ftp', 'ws', 'wss']);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const GRANTS = new Set(['authorization_code', 'refresh_token']);
const bad = (d) => new OAuthError('invalid_client_metadata', d);

export function isLoopbackRedirect(u) {
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

export function validateRedirectUri(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) throw bad('redirect_uris must be non-empty strings');
  let u;
  try { u = new URL(value); } catch { throw bad('redirect_uri is not an absolute URI'); }
  const scheme = u.protocol.slice(0, -1);
  if (u.hash || u.username || u.password) throw bad('redirect_uri must not contain a fragment or credentials');
  if (BAD_SCHEMES.has(scheme)) throw bad('redirect_uri scheme is not allowed');
  if (scheme === 'http' && !isLoopbackRedirect(u)) throw bad('http redirect_uri is only allowed for loopback');
  if (scheme !== 'http' && scheme !== 'https' && !/^[a-z][a-z0-9+.-]*$/.test(scheme)) throw bad('invalid redirect_uri scheme');
  return value;
}

/** Validate and normalize client metadata shared by DCR and CIMD. */
export function normalizeClientMetadata(meta, { supportedScopes = null, isCimd = false, privateKeyJwt = false } = {}) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw bad('metadata must be a JSON object');
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) throw bad('redirect_uris must list 1-10 URIs');
  const redirectUris = [...new Set(uris.map(validateRedirectUri))];
  // DCR declares a single binding method. CIMD's plural field instead
  // describes offered methods; the singular field is a legacy preference.
  const method = meta.token_endpoint_auth_method ?? 'none';
  const offeredMethods = isCimd && meta.token_endpoint_auth_methods_supported !== undefined
    ? meta.token_endpoint_auth_methods_supported : [method];
  if (!Array.isArray(offeredMethods) || !offeredMethods.length || offeredMethods.length > 16
      || offeredMethods.some((m) => typeof m !== 'string' || !m)) {
    throw bad('no supported token endpoint authentication method');
  }
  const authMethods = [...new Set(offeredMethods.filter((m) =>
    m === 'none' || (isCimd && privateKeyJwt && m === 'private_key_jwt')))];
  if (!authMethods.length) throw bad('no supported token endpoint authentication method');
  let jwksUri = null;
  if (authMethods.includes('private_key_jwt')) {
    let url;
    try { url = new URL(meta.jwks_uri); } catch { throw bad('private_key_jwt requires jwks_uri'); }
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash
        || url.hostname.startsWith('[') || isPrivateHostname(url.hostname)
        || meta.token_endpoint_auth_signing_alg !== 'RS256') {
      throw bad('private_key_jwt requires a public HTTPS JWKS and RS256');
    }
    jwksUri = url.toString();
  }
  const authMethod = authMethods.includes(method) ? method : authMethods[0];
  const grants = meta.grant_types ?? ['authorization_code'];
  if (!Array.isArray(grants) || !grants.length || grants.length > 16
      || grants.some((g) => typeof g !== 'string' || !g)
      || !grants.includes('authorization_code') || (!isCimd && grants.some((g) => !GRANTS.has(g)))) {
    throw bad('grant_types must include authorization_code and may add refresh_token');
  }
  const grantTypes = grants.filter((g) => GRANTS.has(g));
  const responses = meta.response_types ?? ['code'];
  if (!Array.isArray(responses) || responses.length !== 1 || responses[0] !== 'code') throw bad('response_types must be ["code"]');
  let scope = null;
  if (meta.scope !== undefined) {
    if (typeof meta.scope !== 'string' || meta.scope.length > 1024) throw bad('scope must be a space-delimited string');
    const parts = [...new Set(meta.scope.split(/\s+/).filter(Boolean))];
    if (supportedScopes && parts.some((s) => !supportedScopes.has(s))) throw bad('scope contains values this server does not support');
    scope = parts.join(' ') || null;
  }
  const rawName = typeof meta.client_name === 'string' ? meta.client_name : '';
  const name = rawName.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) || 'Unnamed client';
  return { name, redirectUris, grantTypes: [...new Set(grantTypes)], scope, authMethod, authMethods, jwksUri };
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = (n = 24) => b64url(crypto.getRandomValues(new Uint8Array(n)));

export function createClientRegistry({
  store, now = () => Math.floor(Date.now() / 1000), supportedScopes = async () => null, privateKeyJwt = false,
  dcr = { enabled: true, clientIdPrefix: 'client_' },
  cimd = { enabled: false, isHostAllowed: null, maxBytes: 65536, timeoutMs: 5000, minTtl: 60, maxTtl: 86400, defaultTtl: 3600 },
} = {}) {
  if (!store) throw new Error('client_registry_requires_store');
  if (cimd.enabled && typeof cimd.fetch !== 'function') throw new Error('client_registry_cimd_requires_safe_fetch');
  const cimdOpts = { maxBytes: 65536, timeoutMs: 5000, minTtl: 60, maxTtl: 86400, defaultTtl: 3600, ...cimd };
  const scopesOf = async () => { const s = await supportedScopes(); return s ? new Set(s) : null; };
  const row = (r) => ({
    id: r.id, clientId: r.client_id, name: r.name,
    redirectUris: JSON.parse(r.redirect_uris_json || '[]'),
    grantTypes: JSON.parse(r.grant_types_json || '[]'),
    scope: r.registered_scope || null, registrationMethod: r.registration_method,
    tokenEndpointAuthMethod: r.token_endpoint_auth_method || 'none',
    authMetadata: r.cimd_auth_metadata_json ? JSON.parse(r.cimd_auth_metadata_json) : null,
    secretHash: r.client_secret_hash || null, ownerAccountId: r.owner_account_id || null,
  });

  function cimdUrl(clientId) {
    let u;
    try { u = new URL(clientId); } catch { return null; }
    if (u.protocol !== 'https:' || u.port || u.hash || u.username || u.password || u.pathname === '/' || !u.pathname) return null;
    // The identifier must already be in canonical form: URL() would silently resolve dot segments,
    // case and default ports, turning one client_id into a different fetched document.
    if (u.toString() !== clientId) return null;
    if (u.pathname.split('/').some((s) => s === '.' || s === '..')) return null;
    return u;
  }
  // Shared SSRF host policy; IPv6 literals are not accepted as CIMD client hosts.
  const privateHost = (h) => h.startsWith('[') || isPrivateHostname(h);

  // An unreachable host is not a rejected client: 503 tells it to retry instead of reconnecting.
  // Still fails closed; a stale document is never served.
  const unavailable = (d) => new OAuthError('temporarily_unavailable', d, 503);

  async function fetchJson(url) {
    if (privateHost(url.hostname) || (cimdOpts.isHostAllowed && !(await cimdOpts.isHostAllowed(url.hostname)))) {
      throw new OAuthError('invalid_client', 'client metadata host is not allowed', 401);
    }
    let res;
    try {
      res = await cimdOpts.fetch(url.toString(), {
        method: 'GET', redirect: 'error', headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(cimdOpts.timeoutMs),
      });
    } catch { throw unavailable('client metadata document could not be fetched'); }
    if (res.status === 429 || res.status >= 500) throw unavailable('client metadata document could not be fetched');
    if (!res.ok) throw new OAuthError('invalid_client', 'client metadata document could not be fetched', 401);
    if (!/application\/(.+\+)?json/i.test(res.headers.get('content-type') || '')) throw new OAuthError('invalid_client', 'client metadata must be JSON', 401);
    // Bound actual streamed bytes before allocation; Content-Length alone
    // is neither required nor trustworthy. The injected fetch must honor
    // redirect rejection and protect egress at connection time.
    const max = cimdOpts.maxBytes;
    const oversized = () => new OAuthError('invalid_client', 'client metadata document is too large', 401);
    if (!Number.isSafeInteger(max) || max < 1) throw new Error('invalid_cimd_max_bytes');
    if (Number(res.headers.get('content-length')) > max) {
      await res.body?.cancel();
      throw oversized();
    }
    if (!res.body) throw new OAuthError('invalid_client', 'client metadata document is empty', 401);
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '', size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) throw oversized();
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } catch (e) {
      await reader.cancel().catch(() => {});
      if (e instanceof OAuthError) throw e;
      throw unavailable('client metadata document could not be read');
    } finally { reader.releaseLock(); }
    let doc;
    try { doc = JSON.parse(text); } catch { throw new OAuthError('invalid_client', 'client metadata is not valid JSON', 401); }
    return { doc, res };
  }

  async function fetchCimd(url) {
    const { doc, res } = await fetchJson(url);
    if (doc?.client_id !== url.toString()) throw new OAuthError('invalid_client', 'client_id in the document does not match its URL', 401);
    let normalized;
    try { normalized = normalizeClientMetadata(doc, { supportedScopes: await scopesOf(), isCimd: true, privateKeyJwt }); }
    catch (e) { throw new OAuthError('invalid_client', e.description || 'invalid client metadata', 401); }
    const maxAge = /max-age=(\d+)/i.exec(res.headers.get('cache-control') || '')?.[1];
    const ttl = Math.min(cimdOpts.maxTtl, Math.max(cimdOpts.minTtl, maxAge ? Number(maxAge) : cimdOpts.defaultTtl));
    return { normalized, ttl };
  }

  return Object.freeze({
    /** RFC 7591 registration. Returns the RFC 7591 response body. */
    async register(body) {
      if (!dcr.enabled) throw new OAuthError('invalid_request', 'dynamic client registration is not enabled', 400);
      const n = normalizeClientMetadata(body, { supportedScopes: await scopesOf() });
      const t = now();
      const clientId = `${dcr.clientIdPrefix || 'client_'}${randomToken()}`;
      await store.insertClient({
        id: `oac_${randomToken(12)}`, client_id: clientId, name: n.name,
        redirect_uris_json: JSON.stringify(n.redirectUris), grant_types_json: JSON.stringify(n.grantTypes),
        registration_method: 'dcr', registered_scope: n.scope, metadata_expires_at: null, now: t,
      });
      return {
        client_id: clientId, client_id_issued_at: t, client_name: n.name, redirect_uris: n.redirectUris,
        grant_types: n.grantTypes, response_types: ['code'], token_endpoint_auth_method: 'none',
        ...(n.scope ? { scope: n.scope } : {}),
      };
    },

    async fetchClientJwks(client) {
      if (!privateKeyJwt || client.registrationMethod !== 'cimd' || !client.authMetadata?.jwksUri) {
        throw new OAuthError('invalid_client', 'client authentication failed', 401);
      }
      const { doc } = await fetchJson(new URL(client.authMetadata.jwksUri));
      return doc;
    },

    /** Resolve a client_id (static, DCR or CIMD). Unknown or unverifiable clients fail closed. */
    async resolve(clientId) {
      if (typeof clientId !== 'string' || !clientId || clientId.length > 2048) throw new OAuthError('invalid_client', 'unknown client', 401);
      const existing = await store.getClient(clientId);
      if (existing && existing.registration_method !== 'cimd') return row(existing);
      const url = cimdUrl(clientId);
      if (!url || !cimd.enabled) {
        if (existing) throw new OAuthError('invalid_client', 'client metadata documents are not enabled', 401);
        throw new OAuthError('invalid_client', 'unknown client', 401);
      }
      const t = now();
      if (existing && Number(existing.metadata_expires_at) > t && (!privateKeyJwt || existing.cimd_auth_metadata_json)) return row(existing);
      // Expired or first sight: refetch. A failed refetch never serves the stale document.
      const { normalized: n, ttl } = await fetchCimd(url);
      const rec = {
        client_id: clientId, name: n.name, redirect_uris_json: JSON.stringify(n.redirectUris),
        grant_types_json: JSON.stringify(n.grantTypes), registered_scope: n.scope, metadata_expires_at: t + ttl, now: t,
        token_endpoint_auth_method: n.authMethod,
        cimd_auth_metadata_json: JSON.stringify({ methods: n.authMethods, jwksUri: n.jwksUri }),
      };
      if (existing) await store.refreshCimdClient(rec);
      else await store.insertClient({ ...rec, id: `oac_${randomToken(12)}`, registration_method: 'cimd' });
      return row({ ...rec, id: existing?.id || '', registration_method: 'cimd' });
    },
  });
}
