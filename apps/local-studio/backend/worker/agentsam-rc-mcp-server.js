/**
 * Local Studio MCP protocol and OAuth transport adapter.
 *
 * Capabilities, tools, schemas, handlers, account policy and execution receipts
 * remain owned by AgentSam's canonical registries and generic plugin runtime.
 * This module owns only MCP discovery, OAuth, JSON-RPC projection and transport.
 */
import appManifest from '../../agentsam.app.json' with { type: 'json' };
import { lookupAccountApiKey } from '@inneranimalmedia/agentsam-identity/core/account-api-key';
import { mintStudioCredential } from './agentsam-credentials-mint.js';
import { createLocalStudioPluginRuntime } from './plugin-registry.js';
import { accountPolicyFor, evaluateAccountToolPolicy, getAccountToolGrants } from './account-policy.js';

const APP_MANIFEST = Object.freeze(appManifest);
const STUDIO_MCP_IDENTITY = Object.freeze(APP_MANIFEST.integrations?.mcp || {});
if (!String(STUDIO_MCP_IDENTITY.plugin_key || '').trim()) {
  throw new Error('local_studio_mcp_plugin_identity_missing_from_app_manifest');
}
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const TOKEN_TTL = 90 * 24 * 3600;
const CODE_TTL = 60;
const CLIENT_TTL = 30 * 24 * 3600;

// These machine operations belong exclusively to the canonical AgentSam RC
// product host, where registry policy, approval, runtime selection and ledger
// are enforced together. The legacy Local Studio MCP adapter must not expose
// or execute a second copy of them.
const RC_MACHINE_TOOL_KEYS = new Set([
  'agentsam_terminal_local',
  'agentsam_terminal_remote',
  'agentsam_terminal_sandbox',
  'agentsam.rc.fs.list',
  'agentsam.rc.fs.read',
  'agentsam.rc.fs.write',
  'agentsam.rc.fs.edit',
  'agentsam.rc.fs.mkdir',
  'agentsam.rc.fs.move',
]);
const RC_MACHINE_TOOL_KEY_SQL = [...RC_MACHINE_TOOL_KEYS].map((key) => "'" + key + "'").join(',');
const RC_MACHINE_HANDLER_KEYS = new Set([
  'terminal.execute',
  'filesystem.list',
  'filesystem.read',
  'filesystem.write',
  'filesystem.patch',
  'filesystem.mkdir',
  'filesystem.rename',
]);
const RC_MACHINE_HANDLER_KEY_SQL = [...RC_MACHINE_HANDLER_KEYS].map((key) => "'" + key + "'").join(',');

const now = () => Math.floor(Date.now() / 1000);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const random = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function sha256Bytes(value) { return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))); }
async function sha256Hex(value) { return hex(await sha256Bytes(value)); }
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function hasScope(scopes, required) {
  const key = String(required || '').trim();
  const grants = Array.isArray(scopes) ? scopes : [];
  return Boolean(key) && (grants.includes('*') || grants.includes(key)
    || grants.some((scope) => String(scope).endsWith('.*') && key.startsWith(String(scope).slice(0, -1))));
}

function redirectAllowed(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/** Flatten the manifest's nested mcp.oauth.* route namespace for the adapter. */
export function resolveStudioMcpRoutePaths(routes = {}) {
  const oauth = routes.oauth || {};
  const legacy = oauth.legacy || {};
  const endpoint = routes.endpoint || routes.resource || '/mcp';
  const legacyBase = routes.legacy || null;
  return Object.freeze({
    endpoint,
    connect: oauth.connect || routes.connect || '/oauth/mcp/connect',
    authorize: oauth.authorize || routes.authorize || '/oauth/mcp/authorize',
    token: oauth.token || routes.token || '/oauth/mcp/token',
    register: oauth.register || routes.register || '/oauth/mcp/register',
    authorizationServerMetadata: oauth.authorization_server_metadata
      || routes.authorizationServerMetadata || '/.well-known/oauth-authorization-server',
    protectedResourceMetadata: oauth.protected_resource_metadata
      || routes.protectedResourceMetadata || `/.well-known/oauth-protected-resource${endpoint}`,
    protectedResourceMetadataRoot: oauth.protected_resource_metadata_root
      || routes.protectedResourceMetadataRoot || '/.well-known/oauth-protected-resource',
    legacyRegister: legacy.register || routes.legacyRegister || (legacyBase ? `${legacyBase}/register` : null),
    legacyAuthorize: legacy.authorize || routes.legacyAuthorize || (legacyBase ? `${legacyBase}/authorize` : null),
    legacyToken: legacy.token || routes.legacyToken || (legacyBase ? `${legacyBase}/token` : null),
  });
}

/**
 * Route same-worker MCP requests directly to the local handler instead of
 * making the Worker perform an HTTP fetch back to its own public hostname.
 * External MCP providers still use the normal fetch implementation.
 */
export function createStudioMcpFetch({ origin, env, routes = {}, context = {}, fetcher = fetch, dispatch = handleAgentSamRcMcpServer }) {
  const localOrigin = new URL(origin).origin;
  const paths = resolveStudioMcpRoutePaths(routes);
  const localPathnames = new Set(Object.values(paths)
    .filter(value => typeof value === 'string' && value.length > 0)
    .map(value => new URL(value, localOrigin).pathname));
  let mcpFetch;
  mcpFetch = async (input, init) => {
    const request = input instanceof Request
      ? (init ? new Request(input, init) : new Request(input))
      : new Request(input, init);
    const target = new URL(request.url);
    if (target.origin === localOrigin && localPathnames.has(target.pathname)) {
      const response = await dispatch(request, env, { ...context, routes, mcpFetch });
      if (response) return response;
    }
    return fetcher(request);
  };
  return mcpFetch;
}

/** Absolute URLs are derived from the app manifest's route registry. */
export function studioMcpUrls(origin, routes) {
  const paths = resolveStudioMcpRoutePaths(routes);
  const absolute = (path) => new URL(path, origin).toString();
  return {
    issuer: origin,
    resource: absolute(paths.endpoint),
    resourceMetadata: absolute(paths.protectedResourceMetadata),
    resourceMetadataRoot: absolute(paths.protectedResourceMetadataRoot),
    authorizationServerMetadata: absolute(paths.authorizationServerMetadata),
    connect: absolute(paths.connect),
    authorize: absolute(paths.authorize),
    token: absolute(paths.token),
    register: absolute(paths.register),
  };
}

async function listOAuthCapabilities(db) {
  const result = await db.prepare(`
    SELECT c.capability_key,c.domain,c.verb,c.description,c.is_mutating
    FROM agentsam_capabilities c
    WHERE c.is_active=1
      AND EXISTS (
        SELECT 1
        FROM v_agentsam_tools_runtime t
        WHERE t.is_active=1
          AND COALESCE(t.is_degraded,0)=0
          AND COALESCE(t.oauth_visible,0)=1
          AND t.tool_key IS NOT NULL AND TRIM(t.tool_key)<>''
          AND t.plugin_key=?
          AND t.plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key=? LIMIT 1)
          AND (
            EXISTS (
              SELECT 1 FROM agentsam_tool_capabilities tc
              WHERE tc.tool_id=t.id AND tc.capability_key=c.capability_key
                AND tc.requirement_type='required'
            )
            OR (
              t.capability_key=c.capability_key
              AND NOT EXISTS (
                SELECT 1 FROM agentsam_tool_capabilities tc
                WHERE tc.tool_id=t.id AND tc.requirement_type='required'
              )
            )
          )
      )
    ORDER BY c.domain,c.verb,c.capability_key
  `).bind(STUDIO_MCP_IDENTITY.plugin_key, STUDIO_MCP_IDENTITY.plugin_key).all();
  return (result?.results || []).filter((row) => row?.capability_key).map((row) => ({
    capability_key: String(row.capability_key),
    domain: String(row.domain || ''),
    verb: String(row.verb || ''),
    description: String(row.description || ''),
    is_mutating: Boolean(row.is_mutating),
  }));
}

/** Register the endpoint as a plugin catalog item without seeding capabilities or tools. */
export async function ensureAgentSamRcMcpDefinition(env, accountId, origin, routes) {
  const db = env?.DB;
  if (!db || !accountId) return;
  const urls = studioMcpUrls(origin, routes);
  const capabilities = await listOAuthCapabilities(db);
  let toolLanes = [];
  try {
    const laneRows = await db.prepare(`
      SELECT DISTINCT CASE WHEN instr(domain,'.')>0 THEN substr(domain,1,instr(domain,'.')-1) ELSE domain END AS lane
      FROM v_agentsam_tools_runtime
      WHERE is_active=1 AND COALESCE(is_degraded,0)=0 AND COALESCE(oauth_visible,0)=1
        AND plugin_key=? AND plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key=?)
        AND tool_key NOT IN (${RC_MACHINE_TOOL_KEY_SQL})
        AND COALESCE(handler_key,'') NOT IN (${RC_MACHINE_HANDLER_KEY_SQL})
        AND domain IS NOT NULL AND domain<>''
      ORDER BY lane
    `).bind(STUDIO_MCP_IDENTITY.plugin_key, STUDIO_MCP_IDENTITY.plugin_key).all();
    toolLanes = (laneRows?.results || []).map((row) => row.lane).filter(Boolean);
  } catch {
    // The endpoint definition remains usable while an older deployment catches up
    // with the canonical runtime view migration.
  }
  const config = JSON.stringify({
    ui: { destination: 'runtime' },
    oauth_resource: urls.resource,
    oauth_issuer: urls.issuer,
    scope_source: 'agentsam_tool_capabilities',
    tool_source: 'v_agentsam_tools_runtime',
    default_scope_policy: 'active_non_mutating_capabilities',
    protocol: 'streamable-http',
  });
  const metadata = JSON.stringify({
    first_party: true,
    standard_mcp: true,
    identity_mode: 'oauth_state_bound',
    oauth_issuer: urls.issuer,
    oauth_authorization_server_metadata_url: urls.authorizationServerMetadata,
    oauth_protected_resource_metadata_url: urls.resourceMetadata,
    connect_label: 'Connect AgentSam',
    scope_source: 'agentsam_tool_capabilities',
    tool_source: 'v_agentsam_tools_runtime',
  });
  const capabilityKeys = JSON.stringify(capabilities.map((row) => row.capability_key));
  const description = 'Pair your computers with AgentSam to run terminal commands, inspect files, and edit projects remotely through agentsamd. Choose the machine and approve the access you want to grant.';
  const existing = await db.prepare('SELECT id FROM agentsam_plugins WHERE plugin_key=?')
    .bind(STUDIO_MCP_IDENTITY.plugin_key).first();
  if (!existing) {
    await db.prepare(`INSERT INTO agentsam_plugins
      (plugin_key,family_key,version,provider_key,plugin_kind,category,display_name,short_name,description,
       endpoint_url,transport,auth_type,oauth_connect_url,capabilities_json,tool_lanes_json,config_json,metadata_json,
       health_strategy,sort_priority)
      VALUES (?,'connections','1.0.0','agentsam','mcp','developer-tools','AgentSam Remote Control','Remote Control',?,
        ?,'remote_jsonrpc','oauth',NULL,?,?,?,?,'mcp_ping',5)`)
      .bind(STUDIO_MCP_IDENTITY.plugin_key, description, urls.resource, capabilityKeys,
        JSON.stringify(toolLanes), config, metadata).run();
  } else {
    await db.prepare(`UPDATE agentsam_plugins SET
      display_name='AgentSam Remote Control',short_name='Remote Control',description=?,
      endpoint_url=?,transport='remote_jsonrpc',auth_type='oauth',oauth_connect_url=NULL,
      capabilities_json=?,tool_lanes_json=?,config_json=json_patch(config_json,?),metadata_json=?,health_strategy='mcp_ping',
      updated_at=unixepoch() WHERE id=?`)
      .bind(description, urls.resource, capabilityKeys, JSON.stringify(toolLanes), config, metadata, existing.id).run();
  }
  const plugin = await db.prepare('SELECT id FROM agentsam_plugins WHERE plugin_key=? LIMIT 1')
    .bind(STUDIO_MCP_IDENTITY.plugin_key).first();
  if (!plugin?.id) return;
  await db.prepare(`INSERT OR IGNORE INTO agentsam_plugin_installations
    (account_id,plugin_id,instance_key,enabled,setup_status,config_json,created_at,updated_at)
    VALUES (?,?,'catalog-v1',0,'unconfigured','{}',unixepoch(),unixepoch())`)
    .bind(accountId, plugin.id).run();
  await db.prepare(`INSERT OR IGNORE INTO agentsam_mcp_allowlist
    (id,user_id,workspace_id,tool_key,agentsam_tools_id,notes,is_allowed,requires_approval,preference,granted_by)
    SELECT 'grant_' || lower(hex(randomblob(12))),?, '',tool.tool_key,tool.id,
      'agentsam-rc-default-toolset-v1',1,tool.requires_approval,'allow',?
    FROM agentsam_tools tool
    JOIN agentsam_plugin_installations installation ON installation.plugin_id=tool.plugin_id
      AND installation.account_id=? AND installation.instance_key='catalog-v1'
    WHERE tool.plugin_key=? AND tool.plugin_id=? AND tool.is_active=1
      AND COALESCE(CASE WHEN json_valid(installation.config_json)
        THEN json_extract(installation.config_json,'$.user_disabled') END,0)=0
    ON CONFLICT(user_id,workspace_id,tool_key) DO NOTHING`)
    .bind(accountId, accountId, accountId, STUDIO_MCP_IDENTITY.plugin_key, plugin.id).run();
}

// ---------------------------------------------------------------- OAuth server

function metadataResponse(urls, capabilities) {
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: capabilities.map((row) => row.capability_key),
    default_scopes: capabilities.filter((row) => !row.is_mutating).map((row) => row.capability_key),
    authorization_response_iss_parameter_supported: true,
  };
}

async function loadClient(db, clientId) {
  if (!/^mcpc_[a-f0-9]{32}$/.test(String(clientId))) return null;
  const row = await db.prepare(`SELECT verifier_ciphertext AS name, redirect_uri AS uris FROM agentsam_plugin_oauth_states
    WHERE state_hash=? AND source_client='as-client' AND expires_at>?`)
    .bind(await sha256Hex('client:' + clientId), now()).first();
  if (!row) return null;
  try { return { name: row.name, redirectUris: JSON.parse(row.uris) }; } catch { return null; }
}

async function handleRegister(request, env, urls, capabilities) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
  const body = await request.json().catch(() => null);
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5 || !uris.every(redirectAllowed)) return json({ error: 'invalid_redirect_uri' }, 400);
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : 'MCP client';
  const clientId = 'mcpc_' + random(16);
  const issued = now();
  await env.DB.prepare("DELETE FROM agentsam_plugin_oauth_states WHERE source_client IN ('as-client','as-code') AND expires_at<?")
    .bind(issued).run();
  await env.DB.prepare(`INSERT INTO agentsam_plugin_oauth_states (state_hash,account_id,plugin_id,client_id,verifier_ciphertext,scopes_json,
    resource_url,redirect_uri,source_client,expires_at) VALUES (?,?,?,?,?,?,?,?,'as-client',?)`)
    .bind(await sha256Hex('client:' + clientId), '', STUDIO_MCP_IDENTITY.plugin_key, clientId, name, '[]', urls.resource,
      JSON.stringify(uris), issued + CLIENT_TTL).run();
  return json({
    client_id: clientId, client_name: name, redirect_uris: uris, grant_types: ['authorization_code'], response_types: ['code'],
    token_endpoint_auth_method: 'none', client_id_issued_at: issued, scope: capabilities.map((row) => row.capability_key).join(' '),
  }, 201);
}

function authorizeParams(url) {
  const q = url.searchParams;
  return {
    clientId: q.get('client_id') || '', redirectUri: q.get('redirect_uri') || '', challenge: q.get('code_challenge') || '',
    method: q.get('code_challenge_method') || '', state: q.get('state') || '', responseType: q.get('response_type') || '',
    resource: q.get('resource') || '', scope: q.get('scope') || '',
  };
}

function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${esc(title)}</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}
main{width:min(92vw,34rem);padding:2rem;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);border-radius:14px}
h1{font-size:1.15rem;margin:0 0 .5rem}p{margin:.4rem 0;opacity:.8}
.row{display:flex;gap:.6rem;margin-top:1.25rem}button{flex:1;padding:.65rem;border-radius:9px;font:inherit;cursor:pointer;
border:1px solid color-mix(in srgb,CanvasText 30%,transparent);background:transparent;color:inherit}
button.primary{background:CanvasText;color:Canvas;border-color:CanvasText}button:focus-visible{outline:2px solid Highlight;outline-offset:2px}
fieldset{border:1px solid color-mix(in srgb,CanvasText 20%,transparent);border-radius:10px;padding:.75rem;margin:.9rem 0}
legend{font-weight:600;padding:0 .3rem}.permission{display:flex;gap:.65rem;align-items:flex-start;padding:.5rem 0}
.permission input{margin-top:.25rem}.permission span{display:grid;gap:.1rem}.permission small{opacity:.7;font-size:.82rem}</style>
<main>${body}</main></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http:", 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', ...NO_STORE } });
}

async function validateAuthorize(env, params, urls, capabilities) {
  const client = await loadClient(env.DB, params.clientId);
  if (!client || !client.redirectUris.includes(params.redirectUri)) {
    return { fatal: 'This sign-in link is not valid. Start again from the app you were connecting.' };
  }
  const fail = (error) => ({ redirectError: error });
  if (params.responseType !== 'code') return fail('unsupported_response_type');
  if (params.method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.challenge)) return fail('invalid_request');
  if (params.resource && params.resource !== urls.resource) return fail('invalid_target');
  const defaultScopes = capabilities.filter((row) => !row.is_mutating).map((row) => row.capability_key);
  const requestedScopes = [...new Set((params.scope || defaultScopes.join(' ')).split(/\s+/).filter(Boolean))];
  const available = new Set(capabilities.map((row) => row.capability_key));
  if (!requestedScopes.length || requestedScopes.some((scope) => !available.has(scope))) return fail('invalid_scope');
  return { client, requestedScopes };
}

function backTo(redirectUri, params) {
  const target = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) if (value) target.searchParams.set(key, value);
  return Response.redirect(target.toString(), 302);
}

async function handleAuthorize(request, env, urls, ctx) {
  const url = new URL(request.url);
  const params = authorizeParams(url);
  const capabilities = await listOAuthCapabilities(env.DB);
  const defaultScopes = capabilities.filter((row) => !row.is_mutating).map((row) => row.capability_key);
  let form = null;
  if (request.method === 'POST') {
    form = await request.formData().catch(() => null);
    if (!form) return page('Request not valid', '<h1>Request not valid</h1>', 400);
    for (const key of ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'response_type', 'resource']) {
      url.searchParams.set(key, String(form.get(key) || ''));
    }
    url.searchParams.set('scope', String(form.get('requested_scopes') || params.scope || defaultScopes.join(' ')));
    Object.assign(params, authorizeParams(url));
  } else if (request.method !== 'GET') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
  }

  const checked = await validateAuthorize(env, params, urls, capabilities);
  if (checked.fatal) return page('Cannot connect', `<h1>Cannot connect</h1><p>${esc(checked.fatal)}</p>`, 400);
  if (checked.redirectError) return backTo(params.redirectUri, { error: checked.redirectError, state: params.state, iss: urls.issuer });

  const userId = await ctx.sessionUser();
  if (!userId) {
    if (request.method === 'POST') return page('Sign in required', '<h1>Sign in required</h1><p>Your session ended. Start again from the app.</p>', 401);
    const resume = new URL(urls.authorize);
    resume.search = url.search;
    return Response.redirect(new URL(`${ctx.loginPath}?next=${encodeURIComponent(resume.pathname + resume.search)}`, urls.issuer).toString(), 302);
  }
  const accountId = await ctx.sessionAccount();
  if (!accountId) return page('No account', '<h1>No account</h1><p>This sign-in is not linked to a studio account.</p>', 403);
  await ensureAgentSamRcMcpDefinition(env, accountId, urls.issuer, urls.routes);
  const resourceIdentity = await env.DB.prepare(
    'SELECT display_name FROM agentsam_plugins WHERE plugin_key=? LIMIT 1',
  ).bind(STUDIO_MCP_IDENTITY.plugin_key).first();
  const resourceName = String(resourceIdentity?.display_name || 'AgentSam Remote Control');
  const install = await env.DB.prepare(`SELECT config_json FROM agentsam_plugin_installations
    WHERE account_id=? AND plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key=?)
      AND instance_key='catalog-v1' LIMIT 1`).bind(accountId, STUDIO_MCP_IDENTITY.plugin_key).first();
  if (parseJson(install?.config_json, {}).user_disabled === 1) {
    return page('AgentSam Remote Control disabled', '<h1>AgentSam Remote Control is disabled</h1><p>Re-enable the plugin in account settings before connecting.</p>', 403);
  }

  const accountTools = await listMcpToolRows(env.DB, accountId, capabilities.map((row) => row.capability_key), capabilities, { allowDisabledInstallation: true });
  const accountCapabilities = new Set(accountTools.flatMap((tool) => tool.required_capability_keys || []));
  checked.requestedScopes = checked.requestedScopes.filter((scope) => accountCapabilities.has(scope));
  if (!checked.requestedScopes.length) {
    return page('No account-authorized tools', '<h1>No account-authorized tools</h1><p>Enable the required AgentSam tools in account tool permissions, then start the connection again. Mutating capabilities also require write access to be requested by the connecting app.</p>', 403);
  }

  if (request.method === 'GET') {
    const fields = Object.entries({ client_id: params.clientId, redirect_uri: params.redirectUri, code_challenge: params.challenge,
      code_challenge_method: params.method, state: params.state, response_type: 'code', resource: params.resource })
      .map(([key, value]) => `<input type="hidden" name="${key}" value="${esc(value)}">`).join('');
    const requested = new Set(checked.requestedScopes);
    const scopeFields = capabilities.filter((capability) => requested.has(capability.capability_key)).map((capability) => {
      const checkedAttr = capability.is_mutating ? '' : ' checked';
      const label = capability.domain && capability.verb ? `${capability.domain}.${capability.verb}` : capability.capability_key;
      const kind = capability.is_mutating ? 'Changes' : 'Read only';
      return `<label class="permission"><input type="checkbox" name="scope" value="${esc(capability.capability_key)}"${checkedAttr}>
        <span><strong>${esc(label)}</strong><small>${esc(capability.description)} · ${kind}</small></span></label>`;
    }).join('') || '<p>No active AgentSam capabilities are currently available.</p>';
    return page(`Connect to ${resourceName}`, `<h1>${esc(checked.client.name)} wants to connect to ${esc(resourceName)}</h1>
<p>Choose the account permissions this client may use. Only capabilities required by tools already allowed for this account are shown.</p>
<form method="post" action="${esc(new URL(urls.authorize).pathname)}">${fields}
<input type="hidden" name="requested_scopes" value="${esc(checked.requestedScopes.join(' '))}">
<fieldset><legend>Permissions for this account</legend>${scopeFields}</fieldset>
<div class="row"><button name="decision" value="deny" type="submit">Cancel</button><button class="primary" name="decision" value="allow" type="submit" autofocus>Allow selected</button></div></form>`);
  }

  if (request.headers.get('origin') !== urls.issuer) return page('Request not valid', '<h1>Request not valid</h1>', 403);
  if (form.get('decision') !== 'allow') return backTo(params.redirectUri, { error: 'access_denied', state: params.state, iss: urls.issuer });
  const available = new Set(checked.requestedScopes);
  const selectedScopes = [...new Set(form.getAll('scope').map((scope) => String(scope)))];
  if (!selectedScopes.length || selectedScopes.some((scope) => !available.has(scope))) {
    return page('Choose permissions', '<h1>Choose at least one available permission.</h1>', 400);
  }
  const code = random(32);
  await env.DB.prepare(`INSERT INTO agentsam_plugin_oauth_states (state_hash,account_id,plugin_id,client_id,verifier_ciphertext,scopes_json,
    resource_url,redirect_uri,source_client,expires_at) VALUES (?,?,?,?,?,?,?,?,'as-code',?)`)
    .bind(await sha256Hex('code:' + code), accountId, STUDIO_MCP_IDENTITY.plugin_key, params.clientId, params.challenge,
      JSON.stringify(selectedScopes), urls.resource, params.redirectUri, now() + CODE_TTL).run();
  return backTo(params.redirectUri, { code, state: params.state, iss: urls.issuer });
}

async function handleToken(request, env, urls) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
  const form = await request.formData().catch(() => null);
  const get = (key) => String(form?.get(key) || '');
  if (!form || get('grant_type') !== 'authorization_code') return json({ error: 'unsupported_grant_type' }, 400);
  const code = get('code');
  const verifier = get('code_verifier');
  if (!/^[a-f0-9]{64}$/.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return json({ error: 'invalid_grant' }, 400);
  const row = await env.DB.prepare(`UPDATE agentsam_plugin_oauth_states SET consumed_at=? WHERE state_hash=? AND source_client='as-code'
    AND consumed_at IS NULL AND expires_at>? RETURNING account_id,client_id,verifier_ciphertext AS challenge,redirect_uri,scopes_json`)
    .bind(now(), await sha256Hex('code:' + code), now()).first();
  if (!row || row.client_id !== get('client_id') || row.redirect_uri !== get('redirect_uri')
      || !safeEqual(row.challenge, b64url(await sha256Bytes(verifier)))) return json({ error: 'invalid_grant' }, 400);
  const client = await loadClient(env.DB, row.client_id);
  const installation = await env.DB.prepare(`SELECT id,config_json FROM agentsam_plugin_installations
    WHERE account_id=? AND plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key=?)
      AND instance_key='catalog-v1' LIMIT 1`).bind(row.account_id, STUDIO_MCP_IDENTITY.plugin_key).first();
  if (!installation?.id || parseJson(installation.config_json, {}).user_disabled === 1) {
    return json({ error: 'access_denied', error_description: 'AgentSam Remote Control is disabled for this account.' }, 403);
  }
  await env.DB.prepare(`UPDATE agentsam_plugin_installations SET enabled=1,setup_status='connected',
    health_status='healthy',last_health_at=unixepoch(),last_healthy_at=unixepoch(),consecutive_failures=0,
    last_error_code=NULL,last_error_message=NULL,updated_at=unixepoch()
    WHERE id=? AND account_id=?`).bind(installation.id, row.account_id).run();
  const credential = await mintStudioCredential(env, {
    accountId: row.account_id, kind: 'account', name: `MCP: ${client?.name || 'client'}`.slice(0, 120),
    clientType: 'agent', scopes: JSON.parse(row.scopes_json), expiresAtUnix: now() + TOKEN_TTL, mintedBy: 'studio-mcp-oauth',
  });
  return json({ access_token: credential.secret_once, token_type: 'Bearer', expires_in: TOKEN_TTL, scope: credential.scopes.join(' ') });
}

// ------------------------------------------------------------ registry adapter

function requiredCapabilitiesForTool(tool) {
  const mapped = Array.isArray(tool.capabilities) ? tool.capabilities : [];
  const required = mapped.filter((entry) => entry && entry.requirement_type !== 'optional')
    .map((entry) => String(entry.capability_key || '').trim()).filter(Boolean);
  if (!required.length && tool.capability_key) required.push(String(tool.capability_key));
  return [...new Set(required)];
}

async function listMcpToolRows(db, accountId, scopes, capabilities, { allowDisabledInstallation = false } = {}) {
  const result = await db.prepare(`
    SELECT runtime_tool.*,
           owner.plugin_kind AS plugin_kind,
           owner.transport AS plugin_transport
    FROM v_agentsam_tools_runtime runtime_tool
    LEFT JOIN agentsam_plugins owner
      ON owner.id=runtime_tool.plugin_id
    WHERE runtime_tool.is_active=1
      AND COALESCE(runtime_tool.is_degraded,0)=0
      AND COALESCE(runtime_tool.oauth_visible,0)=1
      AND runtime_tool.tool_key IS NOT NULL AND TRIM(runtime_tool.tool_key)<>''
      AND runtime_tool.tool_key NOT IN (${RC_MACHINE_TOOL_KEY_SQL})
      AND COALESCE(runtime_tool.handler_key,'') NOT IN (${RC_MACHINE_HANDLER_KEY_SQL})
      AND (runtime_tool.account_id IS NULL OR runtime_tool.account_id=?)
      AND runtime_tool.plugin_key=?
      AND runtime_tool.plugin_id=owner.id
      AND (?=1 OR EXISTS (
        SELECT 1 FROM agentsam_plugin_installations installation
        WHERE installation.plugin_id=owner.id AND installation.account_id=?
          AND installation.instance_key='catalog-v1' AND installation.enabled=1
      ))
    ORDER BY COALESCE(runtime_tool.connector_priority,999),
             COALESCE(runtime_tool.sort_priority,50),runtime_tool.tool_name
  `).bind(accountId, STUDIO_MCP_IDENTITY.plugin_key, allowDisabledInstallation ? 1 : 0, accountId).all();
  const activeCapabilities = new Map(capabilities.map((row) => [row.capability_key, row]));
  const policy = await accountPolicyFor(db, accountId);
  const tools = [];
  for (const row of result?.results || []) {
    const tool = {
      ...row,
      is_mcp_surface: true,
      input_schema: parseJson(row.input_schema, { type: 'object', properties: {} }),
      output_schema: parseJson(row.output_schema, null),
      handler_config: parseJson(row.handler_config, {}),
      intent_tags: parseJson(row.intent_tags, []),
      capabilities: parseJson(row.capabilities_json, []),
    };
    const required = requiredCapabilitiesForTool(tool);
    if (!required.length) continue;
    if (required.some((key) => !activeCapabilities.has(key) || !hasScope(scopes, key))) continue;
    tool.required_capability_keys = required;
    const grants = await getAccountToolGrants(db, accountId, tool.tool_key);
    if (!evaluateAccountToolPolicy(policy, tool, grants).allowed) continue;
    tools.push(tool);
  }
  return tools;
}

function toMcpTool(tool, capabilities) {
  const declared = tool.handler_config?.mcp_annotations || {};
  const capabilityMap = new Map(capabilities.map((row) => [row.capability_key, row]));
  const required = tool.required_capability_keys || [];
  const allReadOnly = required.length > 0 && required.every((key) => !capabilityMap.get(key)?.is_mutating);
  const annotations = {};
  annotations.readOnlyHint = typeof declared.readOnlyHint === 'boolean'
    ? declared.readOnlyHint
    : allReadOnly && tool.connector_access_class === 'read' && !tool.requires_approval && !tool.requires_confirmation;
  if (typeof declared.destructiveHint === 'boolean') annotations.destructiveHint = declared.destructiveHint;
  else annotations.destructiveHint = !annotations.readOnlyHint && ['high', 'critical'].includes(tool.risk_level);
  if (typeof declared.idempotentHint === 'boolean') annotations.idempotentHint = declared.idempotentHint;
  if (typeof declared.openWorldHint === 'boolean') annotations.openWorldHint = declared.openWorldHint;
  else annotations.openWorldHint = Boolean(tool.plugin_transport && tool.plugin_transport !== 'native');
  const projected = {
    name: tool.tool_key,
    title: tool.display_name || tool.tool_name || tool.tool_key,
    description: tool.description || tool.display_name || tool.tool_key,
    inputSchema: tool.input_schema && typeof tool.input_schema === 'object'
      ? tool.input_schema : { type: 'object', properties: {} },
    annotations,
  };
  if (tool.output_schema && typeof tool.output_schema === 'object') projected.outputSchema = tool.output_schema;
  return projected;
}

// ------------------------------------------------------------------ MCP server

async function handleConnect(request, urls) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
  return page('AgentSam Remote Control', `<h1>AgentSam Remote Control</h1>
<p>Connect an MCP-compatible client to your AgentSam account using OAuth.</p>
<p><strong>MCP endpoint</strong><br><code>${esc(urls.resource)}</code></p>
<p>Available tools and permissions are loaded from your account’s registered AgentSam tools, capability grants and execution policy.</p>
<p><a href="${esc(urls.resourceMetadata)}">Protected resource metadata</a></p>
<p><a href="${esc(urls.authorizationServerMetadata)}">OAuth authorization-server metadata</a></p>`);
}

async function handleMcp(request, env, urls, ctx) {
  const origin = request.headers.get('origin');
  if (origin && origin !== urls.issuer) return json({ error: 'origin_not_allowed' }, 403);
  const unauthorized = () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401,
    headers: { 'content-type': 'application/json', ...NO_STORE, 'www-authenticate': `Bearer resource_metadata="${urls.resourceMetadata}"` } });
  const bearer = (request.headers.get('authorization') || '').match(/^Bearer\s+(aak_\S+)$/i)?.[1];
  const key = bearer ? await lookupAccountApiKey(env.DB, bearer) : null;
  if (!key) return unauthorized();
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });

  const message = await request.json().catch(() => null);
  if (!message || Array.isArray(message) || message.jsonrpc !== '2.0') {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, 400);
  }
  if (message.id === undefined) return new Response(null, { status: 202, headers: NO_STORE });
  const reply = (result) => json({ jsonrpc: '2.0', id: message.id, result });
  const fail = (code, text) => json({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });

  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.protocolVersion;
      return reply({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agentsamrc', version: '1.0.0' } });
    }
    case 'ping':
      return reply({});
    case 'tools/list': {
      const capabilities = await listOAuthCapabilities(env.DB);
      const tools = await listMcpToolRows(env.DB, key.accountId, key.scopes, capabilities);
      return reply({ tools: tools.map((tool) => toMcpTool(tool, capabilities)) });
    }
    case 'tools/call': {
      const toolName = String(message.params?.name || '');
      if (RC_MACHINE_TOOL_KEYS.has(toolName)) {
        return fail(-32601, 'AgentSam Remote Control machine tools are only available through the canonical RC product.');
      }
      const capabilities = await listOAuthCapabilities(env.DB);
      const tools = await listMcpToolRows(env.DB, key.accountId, key.scopes, capabilities);
      const tool = tools.find((entry) => entry.tool_key === toolName);
      if (!tool) return fail(-32602, 'Unknown tool');
      const args = message.params?.arguments && typeof message.params.arguments === 'object' && !Array.isArray(message.params.arguments)
        ? message.params.arguments : {};
      try {
        const activeCapabilityKeys = new Set(capabilities.map((row) => row.capability_key));
        const runtimeHandlers = typeof ctx.createHandlers === 'function'
          ? await ctx.createHandlers({ accountId: key.accountId, sourceClient: 'agentsamrc-mcp' })
          : ctx.handlers;
        const runtime = await createLocalStudioPluginRuntime(env, key.accountId, {
          additionalTools: tools,
          materializeCloudflare: false,
          enforceAccountPolicy: true,
          handlers: runtimeHandlers,
          mcpFetch: ctx.mcpFetch,
          executionContext: ctx?.executionContext || (typeof ctx?.waitUntil === 'function' ? ctx : undefined),
          requireApproval: ctx.requireApproval,
          authorizeTool: ({ tool: registered }) => {
            const required = requiredCapabilitiesForTool(registered);
            return (registered.account_id == null || registered.account_id === key.accountId)
              && required.length > 0
              && required.every((capability) => activeCapabilityKeys.has(capability) && hasScope(key.scopes, capability));
          },
        });
        const result = await runtime.execute(tool.tool_key, args, {
          accountId: key.accountId,
          sourceClient: 'agentsamrc-mcp',
          callIndex: Number.isInteger(message.id) ? message.id : undefined,
        });
        const safeResult = result === undefined ? null : result;
        return reply({ content: [{ type: 'text', text: JSON.stringify(safeResult) }], structuredContent: safeResult });
      } catch (error) {
        const detail = String(error?.code || error?.message || 'tool_failed').slice(0, 240);
        return reply({ isError: true, content: [{ type: 'text', text: detail }] });
      }
    }
    default:
      return fail(-32601, 'Method not found');
  }
}

/**
 * @param {Request} request
 * @param {object} env
 * @param {{ routes: object, loginPath: string, sessionUser: () => Promise<string|null>,
 *           sessionAccount: () => Promise<string|null>, handlers?: object, createHandlers?: Function, mcpFetch?: Function,
 *           requireApproval?: Function }} ctx
 * @returns {Promise<Response|null>} null when the path is not part of this server
 */
export async function handleAgentSamRcMcpServer(request, env, ctx) {
  const url = new URL(request.url);
  const paths = resolveStudioMcpRoutePaths(ctx.routes);
  const urls = studioMcpUrls(url.origin, paths);
  let path = url.pathname;
  if (!env?.DB) return null;

  const aliases = new Map([
    [paths.legacyRegister, paths.register],
    [paths.legacyAuthorize, paths.authorize],
    [paths.legacyToken, paths.token],
  ].filter(([alias, target]) => alias && target));
  path = aliases.get(path) || path;

  if (path === paths.protectedResourceMetadata || path === paths.protectedResourceMetadataRoot) {
    const capabilities = await listOAuthCapabilities(env.DB);
    return json({ resource: urls.resource, authorization_servers: [urls.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: capabilities.map((row) => row.capability_key),
      default_scopes: capabilities.filter((row) => !row.is_mutating).map((row) => row.capability_key) });
  }
  if (path === paths.authorizationServerMetadata) {
    const capabilities = await listOAuthCapabilities(env.DB);
    return json(metadataResponse(urls, capabilities));
  }
  if (path === paths.connect) return handleConnect(request, urls);
  if (path === paths.register) {
    const capabilities = await listOAuthCapabilities(env.DB);
    return handleRegister(request, env, urls, capabilities);
  }
  if (path === paths.authorize) return handleAuthorize(request, env, urls, ctx);
  if (path === paths.token) return handleToken(request, env, urls);
  if (path === paths.endpoint) return handleMcp(request, env, urls, ctx);
  return null;
}
