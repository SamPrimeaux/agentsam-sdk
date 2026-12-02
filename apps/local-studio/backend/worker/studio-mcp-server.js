/**
 * Local Studio as an MCP server (Streamable HTTP, JSON-RPC) with its own small
 * OAuth 2.1 authorization server (RFC 9728 / RFC 8414 / RFC 7591, S256 PKCE).
 *
 * Authority stays local: access tokens are the account API keys this worker
 * already mints (agentsam_api_credentials, hash-only, revocable, expiring).
 * Authorization codes and registered clients live in agentsam_plugin_oauth_states
 * (source_client 'as-code' / 'as-client'); no table is added.
 * Routes come from the app manifest through the route registry; the origin comes
 * from the request, so a customer's deployment serves its own domain.
 */
import { lookupAccountApiKey } from '@inneranimalmedia/agentsam-identity/core/account-api-key';
import { mintStudioCredential } from './agentsam-credentials-mint.js';
import { registerCustomMcp, removeCustomMcp, checkMcpHealth } from './custom-mcp.js';

export const STUDIO_MCP_PLUGIN_KEY = 'agentsam-studio-mcp';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const TOKEN_TTL = 90 * 24 * 3600;
const CODE_TTL = 60;
const CLIENT_TTL = 30 * 24 * 3600;
const SCOPE_READ = 'mcp.servers.read';
const SCOPE_WRITE = 'mcp.servers.write';
const SCOPES = [SCOPE_READ, SCOPE_WRITE];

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
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function redirectAllowed(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/** Absolute URLs for every route this server exposes, from the registry-resolved paths. */
export function studioMcpUrls(origin, routes) {
  const resourcePath = routes.endpoint;
  return {
    issuer: origin,
    resource: origin + resourcePath,
    resourceMetadata: `${origin}/.well-known/oauth-protected-resource${resourcePath}`,
    authorize: origin + routes.authorize,
    token: origin + routes.token,
    register: origin + routes.register,
  };
}

/** Make the MCP server itself a first-class entry in the account's MCP list. */
export async function ensureStudioMcpDefinition(env, accountId, origin, routes) {
  const db = env?.DB;
  if (!db || !accountId) return;
  const endpoint = origin + routes.endpoint;
  const existing = await db.prepare('SELECT id,endpoint_url FROM agentsam_plugins WHERE plugin_key=?').bind(STUDIO_MCP_PLUGIN_KEY).first();
  const config = JSON.stringify({ oauth_resource: endpoint, oauth_scopes: SCOPES, read_only_scopes: [SCOPE_READ] });
  const metadata = JSON.stringify({ first_party: true, standard_mcp: true, identity_mode: 'oauth_state_bound', connect_label: 'Connect Local Studio', docs_url: origin });
  if (!existing) {
    await db.prepare(`INSERT INTO agentsam_plugins (plugin_key,family_key,provider_key,plugin_kind,category,display_name,short_name,
      description,endpoint_url,transport,auth_type,capabilities_json,tool_lanes_json,config_json,metadata_json,health_strategy,sort_priority)
      VALUES (?,'connections','agentsam','mcp','developer-tools','Local Studio','Studio',?,?,'remote_jsonrpc','oauth',?,?,?,?,'mcp_ping',5)`)
      .bind(STUDIO_MCP_PLUGIN_KEY, 'Manage this studio\'s MCP servers from any MCP client.', endpoint,
        JSON.stringify(['mcp.servers.read', 'mcp.servers.write']), JSON.stringify(['mcp']), config, metadata).run();
  } else if (existing.endpoint_url !== endpoint) {
    await db.prepare('UPDATE agentsam_plugins SET endpoint_url=?,config_json=?,metadata_json=?,updated_at=unixepoch() WHERE plugin_key=?')
      .bind(endpoint, config, metadata, STUDIO_MCP_PLUGIN_KEY).run();
  }
}

// ---------------------------------------------------------------- OAuth server

function metadataResponse(urls) {
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: SCOPES,
    authorization_response_iss_parameter_supported: true,
  };
}

async function loadClient(db, clientId) {
  if (!/^mcpc_[a-f0-9]{32}$/.test(String(clientId))) return null;
  const row = await db.prepare(`SELECT verifier_ciphertext AS name, redirect_uri AS uris FROM agentsam_plugin_oauth_states
    WHERE state_hash=? AND source_client='as-client' AND expires_at>?`).bind(await sha256Hex('client:' + clientId), now()).first();
  if (!row) return null;
  try { return { name: row.name, redirectUris: JSON.parse(row.uris) }; } catch { return null; }
}

async function handleRegister(request, env, urls) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
  const body = await request.json().catch(() => null);
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5 || !uris.every(redirectAllowed)) return json({ error: 'invalid_redirect_uri' }, 400);
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : 'MCP client';
  const clientId = 'mcpc_' + random(16);
  const issued = now();
  await env.DB.prepare("DELETE FROM agentsam_plugin_oauth_states WHERE source_client IN ('as-client','as-code') AND expires_at<?").bind(issued).run();
  await env.DB.prepare(`INSERT INTO agentsam_plugin_oauth_states (state_hash,account_id,plugin_id,client_id,verifier_ciphertext,scopes_json,
    resource_url,redirect_uri,source_client,expires_at) VALUES (?,?,?,?,?,?,?,?,'as-client',?)`)
    .bind(await sha256Hex('client:' + clientId), '', STUDIO_MCP_PLUGIN_KEY, clientId, name, '[]', urls.resource,
      JSON.stringify(uris), issued + CLIENT_TTL).run();
  return json({
    client_id: clientId, client_name: name, redirect_uris: uris, grant_types: ['authorization_code'], response_types: ['code'],
    token_endpoint_auth_method: 'none', client_id_issued_at: issued, scope: SCOPES.join(' '),
  }, 201);
}

function authorizeParams(url) {
  const q = url.searchParams;
  return {
    clientId: q.get('client_id') || '', redirectUri: q.get('redirect_uri') || '', challenge: q.get('code_challenge') || '',
    method: q.get('code_challenge_method') || '', state: q.get('state') || '', responseType: q.get('response_type') || '',
    resource: q.get('resource') || '',
  };
}

function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${esc(title)}</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}
main{width:min(92vw,26rem);padding:2rem;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);border-radius:14px}
h1{font-size:1.15rem;margin:0 0 .5rem}p{margin:.4rem 0;opacity:.8}ul{padding-left:1.1rem;margin:.75rem 0}
.row{display:flex;gap:.6rem;margin-top:1.25rem}button{flex:1;padding:.65rem;border-radius:9px;font:inherit;cursor:pointer;
border:1px solid color-mix(in srgb,CanvasText 30%,transparent);background:transparent;color:inherit}
button.primary{background:CanvasText;color:Canvas;border-color:CanvasText}button:focus-visible{outline:2px solid Highlight;outline-offset:2px}</style>
<main>${body}</main></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http:", 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', ...NO_STORE } });
}

async function validateAuthorize(env, params, urls) {
  const client = await loadClient(env.DB, params.clientId);
  if (!client || !client.redirectUris.includes(params.redirectUri)) return { fatal: 'This sign-in link is not valid. Start again from the app you were connecting.' };
  const fail = (error) => ({ redirectError: error });
  if (params.responseType !== 'code') return fail('unsupported_response_type');
  if (params.method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.challenge)) return fail('invalid_request');
  if (params.resource && params.resource !== urls.resource) return fail('invalid_target');
  return { client };
}

function backTo(redirectUri, params) {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) target.searchParams.set(k, v);
  return Response.redirect(target.toString(), 302);
}

async function handleAuthorize(request, env, urls, ctx) {
  const url = new URL(request.url);
  const params = authorizeParams(url);
  let form = null;
  if (request.method === 'POST') {
    form = await request.formData().catch(() => null);
    if (!form) return page('Request not valid', '<h1>Request not valid</h1>', 400);
    for (const key of ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'response_type', 'resource'])
      url.searchParams.set(key, String(form.get(key) || ''));
    Object.assign(params, authorizeParams(url));
  } else if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });

  const checked = await validateAuthorize(env, params, urls);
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

  if (request.method === 'GET') {
    const fields = Object.entries({ client_id: params.clientId, redirect_uri: params.redirectUri, code_challenge: params.challenge,
      code_challenge_method: params.method, state: params.state, response_type: 'code', resource: params.resource })
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
    return page('Connect to Local Studio', `<h1>Connect ${esc(checked.client.name)}?</h1>
<p>${esc(checked.client.name)} will be able to, for your account:</p>
<ul><li>See your MCP servers and their connection status</li><li>Add, check and remove MCP servers</li></ul>
<form method="post" action="${esc(new URL(urls.authorize).pathname)}">${fields}
<div class="row"><button name="decision" value="deny" type="submit">Cancel</button><button class="primary" name="decision" value="allow" type="submit" autofocus>Allow</button></div></form>`);
  }

  // POST: same-origin form submit only (CSRF).
  if (request.headers.get('origin') !== urls.issuer) return page('Request not valid', '<h1>Request not valid</h1>', 403);
  if (form.get('decision') !== 'allow') return backTo(params.redirectUri, { error: 'access_denied', state: params.state, iss: urls.issuer });
  const code = random(32);
  await env.DB.prepare(`INSERT INTO agentsam_plugin_oauth_states (state_hash,account_id,plugin_id,client_id,verifier_ciphertext,scopes_json,
    resource_url,redirect_uri,source_client,expires_at) VALUES (?,?,?,?,?,?,?,?,'as-code',?)`)
    .bind(await sha256Hex('code:' + code), accountId, STUDIO_MCP_PLUGIN_KEY, params.clientId, params.challenge, JSON.stringify(SCOPES),
      urls.resource, params.redirectUri, now() + CODE_TTL).run();
  return backTo(params.redirectUri, { code, state: params.state, iss: urls.issuer });
}

async function handleToken(request, env, urls) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
  const form = await request.formData().catch(() => null);
  const get = (k) => String(form?.get(k) || '');
  if (!form || get('grant_type') !== 'authorization_code') return json({ error: 'unsupported_grant_type' }, 400);
  const code = get('code'), verifier = get('code_verifier');
  if (!/^[a-f0-9]{64}$/.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return json({ error: 'invalid_grant' }, 400);
  // Atomic single use: only one request can flip consumed_at.
  const row = await env.DB.prepare(`UPDATE agentsam_plugin_oauth_states SET consumed_at=? WHERE state_hash=? AND source_client='as-code'
    AND consumed_at IS NULL AND expires_at>? RETURNING account_id,client_id,verifier_ciphertext AS challenge,redirect_uri,scopes_json`)
    .bind(now(), await sha256Hex('code:' + code), now()).first();
  if (!row || row.client_id !== get('client_id') || row.redirect_uri !== get('redirect_uri')
      || !safeEqual(row.challenge, b64url(await sha256Bytes(verifier)))) return json({ error: 'invalid_grant' }, 400);
  const client = await loadClient(env.DB, row.client_id);
  const credential = await mintStudioCredential(env, {
    accountId: row.account_id, kind: 'account', name: `MCP: ${client?.name || 'client'}`.slice(0, 120), clientType: 'agent',
    scopes: JSON.parse(row.scopes_json), expiresAtUnix: now() + TOKEN_TTL, mintedBy: 'studio-mcp-oauth',
  });
  return json({ access_token: credential.secret_once, token_type: 'Bearer', expires_in: TOKEN_TTL, scope: credential.scopes.join(' ') });
}

// ------------------------------------------------------------------ MCP server

const hasScope = (scopes, key) => scopes.includes('*') || scopes.includes(key) || scopes.some((s) => s.endsWith('.*') && key.startsWith(s.slice(0, -1)));

const TOOLS = [
  { name: 'list_mcp_servers', scope: SCOPE_READ, description: 'List this studio account\'s MCP servers with connection status and health.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'check_mcp_server', scope: SCOPE_WRITE, description: 'Check that an MCP server is reachable and its connection works.',
    inputSchema: { type: 'object', properties: { plugin_id: { type: 'string' } }, required: ['plugin_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true } },
  { name: 'add_mcp_server', scope: SCOPE_WRITE, description: 'Add an MCP server by its HTTPS URL. The server must support OAuth discovery.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' }, name: { type: 'string' } }, required: ['url'], additionalProperties: false },
    annotations: { readOnlyHint: false } },
  { name: 'remove_mcp_server', scope: SCOPE_WRITE, description: 'Remove an MCP server that was added to this account.',
    inputSchema: { type: 'object', properties: { plugin_id: { type: 'string' } }, required: ['plugin_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true } },
];

async function runTool(name, args, env, accountId) {
  if (name === 'list_mcp_servers') {
    const { results } = await env.DB.prepare(`SELECT p.id AS plugin_id,p.plugin_key,p.display_name AS name,p.endpoint_url AS url,
      i.health_status,i.setup_status,i.last_error_code,i.enabled FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id=i.plugin_id
      WHERE i.account_id=? AND i.instance_key='catalog-v1' AND p.plugin_kind='mcp' ORDER BY p.sort_priority,p.display_name LIMIT 100`)
      .bind(accountId).all();
    return { servers: results || [] };
  }
  if (name === 'check_mcp_server') return checkMcpHealth(env, accountId, String(args.plugin_id || ''));
  if (name === 'add_mcp_server') return registerCustomMcp(env, accountId, { url: args.url, name: args.name });
  if (name === 'remove_mcp_server') { await removeCustomMcp(env, accountId, String(args.plugin_id || '')); return { removed: true }; }
  throw Object.assign(new Error('unknown_tool'), { rpc: -32602 });
}

async function handleMcp(request, env, urls) {
  const origin = request.headers.get('origin');
  if (origin && origin !== urls.issuer) return json({ error: 'origin_not_allowed' }, 403);
  const unauthorized = () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401,
    headers: { 'content-type': 'application/json', ...NO_STORE, 'www-authenticate': `Bearer resource_metadata="${urls.resourceMetadata}"` } });
  const bearer = (request.headers.get('authorization') || '').match(/^Bearer\s+(aak_\S+)$/i)?.[1];
  const key = bearer ? await lookupAccountApiKey(env.DB, bearer) : null;
  if (!key) return unauthorized();
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });

  const message = await request.json().catch(() => null);
  if (!message || Array.isArray(message) || message.jsonrpc !== '2.0') return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, 400);
  if (message.id === undefined) return new Response(null, { status: 202, headers: NO_STORE });
  const reply = (result) => json({ jsonrpc: '2.0', id: message.id, result });
  const fail = (code, text) => json({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });

  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.protocolVersion;
      return reply({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agentsam-local-studio', version: '1.0.0' } });
    }
    case 'ping': return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.filter((t) => hasScope(key.scopes, t.scope)).map(({ scope, ...tool }) => tool) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === message.params?.name);
      if (!tool) return fail(-32602, 'Unknown tool');
      if (!hasScope(key.scopes, tool.scope)) return reply({ isError: true, content: [{ type: 'text', text: 'insufficient_scope' }] });
      try {
        const result = await runTool(tool.name, message.params?.arguments || {}, env, key.accountId);
        return reply({ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
      } catch (error) {
        return reply({ isError: true, content: [{ type: 'text', text: String(error?.message || 'tool_failed').slice(0, 200) }] });
      }
    }
    default: return fail(-32601, 'Method not found');
  }
}

/**
 * @param {Request} request
 * @param {object} env
 * @param {{ routes: {endpoint:string,authorize:string,token:string,register:string,legacy?:string}, loginPath: string,
 *           sessionUser: () => Promise<string|null>, sessionAccount: () => Promise<string|null> }} ctx
 * @returns {Promise<Response|null>} null when the path is not part of this server
 */
export async function handleStudioMcpServer(request, env, ctx) {
  const url = new URL(request.url);
  const urls = studioMcpUrls(url.origin, ctx.routes);
  let path = url.pathname;
  if (!env?.DB) return null;
  // Legacy OAuth prefix: serve the same handlers; metadata only ever advertises the current paths.
  const legacy = ctx.routes.legacy;
  if (legacy && path.startsWith(legacy + '/')) {
    const alias = ctx.routes[path.slice(legacy.length + 1)];
    if (['authorize', 'token', 'register'].includes(path.slice(legacy.length + 1)) && alias) path = alias;
  }
  if (path === `/.well-known/oauth-protected-resource${ctx.routes.endpoint}` || path === '/.well-known/oauth-protected-resource')
    return json({ resource: urls.resource, authorization_servers: [urls.issuer], bearer_methods_supported: ['header'], scopes_supported: SCOPES });
  if (path === '/.well-known/oauth-authorization-server') return json(metadataResponse(urls));
  if (path === ctx.routes.register) return handleRegister(request, env, urls);
  if (path === ctx.routes.authorize) return handleAuthorize(request, env, urls, ctx);
  if (path === ctx.routes.token) return handleToken(request, env, urls);
  if (path === ctx.routes.endpoint) return handleMcp(request, env, urls);
  return null;
}
