/**
 * Standard MCP authorization discovery (MCP authorization spec; RFC 9728 protected
 * resource metadata, RFC 8414 authorization server metadata). Used for servers a
 * user adds by URL, so no code change or deploy is needed to add an MCP.
 * Everything here is network data: https only, public hosts only, no redirects,
 * bounded size and time.
 */
import { isPrivateHostname } from '@inneranimalmedia/agentsam-identity/oauth/cimd-safe-fetch';

const MAX_JSON = 48_000;
// Shared SSRF host policy (identity package); discovery additionally refuses
// IP-literal hosts outright, as before.
const isPrivateHost = (hostname) => hostname.startsWith('[') || isPrivateHostname(hostname);

function fail(code) { const error = new Error(code); error.code = code; throw error; }

// Cloudflare's official API MCP advertises more than 400 scopes. Keep discovery bounded.
const MAX_SCOPES = 512;
const SCOPE_PATTERN = /^[\x21\x23-\x5b\x5d-\x7e]{1,64}$/;
function parseScopes(value) {
  return Array.isArray(value)
    ? [...new Set(value.filter(scope => typeof scope === 'string' && SCOPE_PATTERN.test(scope)))].slice(0, MAX_SCOPES)
    : [];
}

/** Parse an https URL on a public hostname. Returns a URL or throws mcp_url_invalid. */
export function publicHttpsUrl(value, { allowSearch = false } = {}) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { fail('mcp_url_invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash
    || (!allowSearch && url.search) || isPrivateHost(url.hostname)) fail('mcp_url_invalid');
  return url;
}

async function getJson(url, fetcher) {
  const response = await fetcher(url, {
    method: 'GET', redirect: 'manual', headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if ((response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect') fail('mcp_discovery_redirect');
  if (!response.ok) return null;
  if (Number(response.headers.get('content-length') || 0) > MAX_JSON) fail('mcp_discovery_too_large');
  const body = await response.text();
  if (body.length > MAX_JSON) fail('mcp_discovery_too_large');
  try { const parsed = JSON.parse(body); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null; }
  catch { return null; }
}

/** RFC 9728 §3.1 / RFC 8414 §3.1: well-known path inserted between host and path. */
export function wellKnownUrl(target, suffix) {
  const url = new URL(target);
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  return `${url.origin}/.well-known/${suffix}${path}`;
}

/**
 * Resolve the protected-resource metadata for an MCP endpoint. Tries the
 * path-inserted location first, then the origin root, and requires the metadata's
 * `resource` to be the endpoint itself or an origin-level/ancestor resource of it.
 */
export async function discoverProtectedResource(endpointUrl, fetcher = fetch, { metadataUrl } = {}) {
  const endpoint = publicHttpsUrl(endpointUrl);
  const explicit = metadataUrl ? publicHttpsUrl(metadataUrl).href : null;
  if (explicit && new URL(explicit).origin !== endpoint.origin) fail('mcp_resource_metadata_url_untrusted');
  const candidates = [explicit, wellKnownUrl(endpoint.href, 'oauth-protected-resource'),
    `${endpoint.origin}/.well-known/oauth-protected-resource`].filter(Boolean);
  for (const candidate of [...new Set(candidates)]) {
    const meta = await getJson(candidate, fetcher);
    if (!meta || typeof meta.resource !== 'string') continue;
    let resource;
    try { resource = publicHttpsUrl(meta.resource); } catch { continue; }
    const base = resource.pathname.replace(/\/$/, '');
    if (resource.origin !== endpoint.origin
      || !(endpoint.pathname === resource.pathname || endpoint.pathname.startsWith(base + '/') || base === '')) continue;
    const servers = Array.isArray(meta.authorization_servers)
      ? meta.authorization_servers.filter(value => typeof value === 'string') : [];
    if (servers.length === 0) continue;
    const scopes = parseScopes(meta.scopes_supported);
    return {
      resource: meta.resource,
      authorizationServers: servers,
      scopes,
      defaultScopes: parseScopes(meta.default_scopes).filter(scope => scopes.includes(scope)),
    };
  }
  return null;
}

/** RFC 8414 (with OpenID Connect discovery fallback) authorization-server metadata. */
export async function discoverAuthorizationServer(issuer, fetcher = fetch, { metadataUrl } = {}) {
  const base = publicHttpsUrl(issuer);
  const explicit = metadataUrl ? publicHttpsUrl(metadataUrl).href : null;
  const candidates = [explicit,
    wellKnownUrl(base.href, 'oauth-authorization-server'),
    wellKnownUrl(base.href, 'openid-configuration'),
    `${base.href.replace(/\/$/, '')}/.well-known/openid-configuration`,
  ].filter(Boolean);
  for (const candidate of [...new Set(candidates)]) {
    const meta = await getJson(candidate, fetcher);
    if (!meta) continue;
    if (meta.issuer !== issuer) fail('plugin_oauth_issuer_untrusted');
    if (!Array.isArray(meta.code_challenge_methods_supported) || !meta.code_challenge_methods_supported.includes('S256')) {
      fail('plugin_oauth_metadata_invalid');
    }
    if (Array.isArray(meta.grant_types_supported) && !meta.grant_types_supported.includes('authorization_code')) {
      fail('plugin_oauth_metadata_invalid');
    }
    const endpoint = key => {
      try { return publicHttpsUrl(meta[key], { allowSearch: true }).toString(); }
      catch { return null; }
    };
    const authorization = endpoint('authorization_endpoint');
    const token = endpoint('token_endpoint');
    const registration = endpoint('registration_endpoint');
    const userinfo = meta.userinfo_endpoint ? endpoint('userinfo_endpoint') : null;
    if (meta.userinfo_endpoint && !userinfo) fail('plugin_oauth_metadata_invalid');
    if (!authorization || !token) fail('plugin_oauth_metadata_invalid');
    if (!registration) fail('plugin_oauth_registration_unsupported');
    return {
      issuer, authorization, token, registration, userinfo,
      tokenEndpointAuthMethodsSupported: Array.isArray(meta.token_endpoint_auth_methods_supported)
        ? meta.token_endpoint_auth_methods_supported.map(String) : ['client_secret_basic'],
      scopes: parseScopes(meta.scopes_supported),
      defaultScopes: parseScopes(meta.default_scopes),
    };
  }
  fail('plugin_oauth_metadata_unavailable');
}

/** Full standard discovery for a resource: protected resource, then its first usable AS. */
export async function discoverMcpAuth(endpointUrl, fetcher = fetch, {
  resourceMetadataUrl,
  authorizationServerMetadataUrl,
  expectedIssuer,
} = {}) {
  const resource = await discoverProtectedResource(endpointUrl, fetcher, { metadataUrl: resourceMetadataUrl });
  if (!resource) fail('mcp_auth_discovery_failed');
  const issuer = expectedIssuer
    ? resource.authorizationServers.find(value => value === expectedIssuer)
    : resource.authorizationServers[0];
  if (!issuer) fail('plugin_oauth_issuer_untrusted');
  const server = await discoverAuthorizationServer(issuer, fetcher, { metadataUrl: authorizationServerMetadataUrl });
  const scopes = resource.scopes.length ? resource.scopes : server.scopes;
  const defaultScopes = resource.defaultScopes.length
    ? resource.defaultScopes
    : server.defaultScopes.filter(scope => scopes.includes(scope));
  return { resource: resource.resource, scopes, defaultScopes, server };
}
