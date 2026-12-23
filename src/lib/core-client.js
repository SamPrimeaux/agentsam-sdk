import { resolveIamIssuer as resolvePlatformAccountIssuer } from '../../packages/identity/src/contracts/auth-config.js';
// NOTE: './auth.js' and './app-authority.js' are intentionally NOT statically
// imported here. Both evaluate Node-only module state at import time
// (node:http/fs, fileURLToPath(import.meta.url)), and this module is
// statically reachable from the Cloudflare Worker bundle via
// src/acp/runtime-registry.js. resolveAccountAuthority is loaded lazily
// inside resolveCoreAuthority; the issuer resolver is the same pure
// contract function app-authority.js delegates to, imported from its
// worker-safe home.

/**
 * IAM CORE client — SDK is a delivery mechanism; intelligence lives server-side.
 *
 * PLATFORM namespace: IAM_OAUTH_ISSUER (account API). Falls back to platform default
 * via resolvePlatformAccountIssuer — never aliases Local Studio APP HOST.
 */
export function coreBaseUrl(env = process.env) {
  return resolvePlatformAccountIssuer(env);
}

function authOptions(options) {
  if (typeof options === 'string') return { bearer: options };
  return options && typeof options === 'object' ? options : {};
}

export async function resolveCoreAuthority(options = {}) {
  const resolvedOptions = authOptions(options);
  const resolver = resolvedOptions.resolveAuthorityImpl || (await import('./auth.js')).resolveAccountAuthority;
  const authority = await resolver({
    env: resolvedOptions.env || process.env,
    home: resolvedOptions.home,
    explicit: resolvedOptions.explicit || resolvedOptions.token || '',
    fetchImpl: resolvedOptions.fetchImpl,
    issuer: resolvedOptions.issuer,
    signal: resolvedOptions.signal,
    nowMs: resolvedOptions.nowMs,
    skewMs: resolvedOptions.skewMs,
    refreshImpl: resolvedOptions.refreshImpl,
    forceRefresh: resolvedOptions.forceRefresh === true,
  });
  if (authority?.error) throw new Error(authority.error);
  if (!authority?.value) throw new Error('account_auth_required');
  return authority;
}

async function authorizedHeaders(headers, options = {}) {
  if (String(options?.bearer || '').trim()) {
    return { headers: { ...headers, Authorization: `Bearer ${String(options.bearer).trim()}` }, authority: { kind: 'resolved_bearer' } };
  }
  const authority = await resolveCoreAuthority(options);
  return { headers: { ...headers, Authorization: `Bearer ${authority.value}` }, authority };
}

async function authorizedFetch(url, init, options = {}) {
  const baseHeaders = init.headers || {};
  let resolved = await authorizedHeaders(baseHeaders, options);
  // A native session is issued by the installation, never by the hosted IAM API.
  // Route only to the issuing host; preserve explicit provider calls for OAuth.
  if (resolved.authority?.kind === 'agentsam_local_studio_session') {
    const host = resolved.authority.session?.host_origin;
    if (!host) throw new Error('local_studio_session_host_required');
    const original = new URL(url);
    url = new URL(original.pathname + original.search, host).href;
  }
  let response = await (options.fetchImpl || fetch)(url, { ...init, headers: resolved.headers, redirect: 'error' });
  if (response.status === 401 && ['browser_oauth', 'agentsam_browser_oauth'].includes(resolved.authority?.kind) && options.forceRefresh !== true) {
    resolved = await authorizedHeaders(baseHeaders, { ...options, forceRefresh: true });
    response = await (options.fetchImpl || fetch)(url, { ...init, headers: resolved.headers });
  }
  return response;
}

async function responseJson(res) {
  return res.json().catch(() => ({}));
}

export async function postJson(path, body, options = {}) {
  const resolvedOptions = authOptions(options);
  const fetchImpl = resolvedOptions.fetchImpl || fetch;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const res = await authorizedFetch(`${coreBaseUrl(resolvedOptions.env || process.env)}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body ?? {}),
    signal: resolvedOptions.signal,
  }, { ...resolvedOptions, fetchImpl });
  const data = await responseJson(res);
  if (!res.ok) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return data;
}


export async function deleteJson(path, body, options = {}) {
  const resolvedOptions = authOptions(options);
  const fetchImpl = resolvedOptions.fetchImpl || fetch;
  const res = await authorizedFetch(`${coreBaseUrl(resolvedOptions.env || process.env)}${path}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
    signal: resolvedOptions.signal,
  }, { ...resolvedOptions, fetchImpl });
  const data = await responseJson(res);
  if (!res.ok) {
    const error = new Error(String(data?.error || data?.message || `HTTP ${res.status}`));
    error.status = res.status;
    error.endpoint = path;
    throw error;
  }
  return data;
}

export async function getJson(path, options = {}) {
  const resolvedOptions = authOptions(options);
  const fetchImpl = resolvedOptions.fetchImpl || fetch;
  const res = await authorizedFetch(`${coreBaseUrl(resolvedOptions.env || process.env)}${path}`, {
    headers: { Accept: 'application/json' },
    signal: resolvedOptions.signal,
  }, { ...resolvedOptions, fetchImpl });
  const data = await responseJson(res);
  if (!res.ok) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    const error = new Error(String(msg));
    // Previously discarded: status code and which endpoint failed. Both are
    // known here and cost nothing to keep -- callers (whoami, etc.) can now
    // surface "Unauthorized (HTTP 401 from /api/sdk/context)" instead of a
    // bare "Unauthorized" with no way to tell what actually failed.
    error.status = res.status;
    error.endpoint = path;
    error.requestId = res.headers?.get?.('cf-ray') || data?.request_id || null;
    throw error;
  }
  return data;
}

/**
 * Stream NDJSON from POST /api/sdk/scaffold — calls onEvent for each line.
 */
export async function streamScaffold(body, onEvent, options = {}) {
  const resolvedOptions = authOptions(options);
  const fetchImpl = resolvedOptions.fetchImpl || fetch;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/x-ndjson',
  };
  const res = await authorizedFetch(`${coreBaseUrl(resolvedOptions.env || process.env)}/api/sdk/scaffold`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: resolvedOptions.signal,
  }, { ...resolvedOptions, fetchImpl });
  if (!res.ok) {
    const data = await responseJson(res);
    throw new Error(data?.error || `scaffold HTTP ${res.status}`);
  }
  if (!res.body) throw new Error('scaffold stream missing');

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const text = line.trim();
      if (!text) continue;
      try {
        await onEvent(JSON.parse(text));
      } catch {
        /* ignore malformed stream lines */
      }
    }
  }
  const tail = buf.trim();
  if (tail) {
    try {
      await onEvent(JSON.parse(tail));
    } catch {
      /* ignore malformed trailing line */
    }
  }
}
