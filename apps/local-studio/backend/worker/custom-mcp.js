/**
 * Account-added MCP servers. A custom MCP is a normal row in
 * agentsam_plugins plus the account's installation (account_id is the owner), so it uses
 * the same OAuth broker, tool registry and health fields as every other plugin.
 * Adding one needs no code change, deploy or environment variable.
 */
import { installPlugin, updatePluginPreferences } from '@inneranimalmedia/agentsam-sdk/plugins';
import { discoverMcpAuth, publicHttpsUrl } from './mcp-discovery.js';
import { getOwnedCatalogPlugin, getRemotePluginToken, connectUnauthenticatedMcp } from './plugin-oauth.js';
import { listRemoteMcpTools, callRemoteMcpTool } from './plugin-mcp-client.js';
import { fetchPluginResource } from './plugin-discovery.js';
import { invalidatePendingPluginOAuthStatesStatement } from './plugin-oauth-state-lifecycle.js';
import { RC_TOOLS } from '@inneranimalmedia/agentsam-sdk/mcp/server/rc';

function fail(code) { const error = new Error(code); error.code = code; throw error; }
async function sha(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Stable, per-account key: the same URL added by two accounts never collides. */
export async function customMcpKey(accountId, endpointUrl) {
  return 'mcp-' + (await sha(`${accountId}\n${endpointUrl}`)).slice(0, 20);
}

function displayName(name, url) {
  const cleaned = typeof name === 'string' ? name.trim().slice(0, 80) : '';
  return cleaned || url.hostname.replace(/^(?:mcp|www)\./, '');
}

export async function registerCustomMcp(env, accountId, input = {}, fetcher = fetch) {
  if (!accountId) fail('plugin_account_required');
  if (input.riskAcknowledged !== true) fail('mcp_risk_acknowledgement_required');
  const url = publicHttpsUrl(input.url);
  const endpointUrl = url.toString();
  const requestedAuth = ['oauth','none','optional'].includes(input.authMode) ? input.authMode : 'oauth';
  const connectionMode = input.connectionMode === 'tunnel' ? 'tunnel' : 'server_url';
  let auth = null;
  if (requestedAuth !== 'none') {
    try {
      auth = await discoverMcpAuth(endpointUrl, (target, init) => fetchPluginResource(env, target, init, fetcher));
    } catch (error) {
      if (requestedAuth !== 'optional' || error?.code !== 'mcp_auth_discovery_failed') throw error;
    }
  }
  const usesOAuth = Boolean(auth);
  const pluginKey = await customMcpKey(accountId, endpointUrl);
  const name = displayName(input.name, url);
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : '';
  const manifest = {
    plugin_key: pluginKey, provider_key: pluginKey, family_key: 'connections',
    installation_key: 'catalog-v1', plugin_kind: 'mcp', category: 'connections',
    display_name: name, description: description || `Custom MCP server at ${url.host}`,
    endpoint_url: endpointUrl, transport: 'remote_jsonrpc', auth_type: usesOAuth ? 'oauth' : 'none',
    mention_aliases: ['@' + pluginKey], capabilities: [], tools: [],
    composer_visible: true, settings_visible: true, health_strategy: 'mcp_ping',
    config: { oauth_resource: auth?.resource || endpointUrl, oauth_scopes: auth?.scopes || [] },
    metadata: {
      custom_mcp: true, identity_mode: usesOAuth ? 'oauth_state_bound' : 'none',
      requires_authorization: usesOAuth, connection_mode: connectionMode,
      ...(usesOAuth ? { issuer: auth.server.issuer } : {}),
    },
  };
  const installed = await installPlugin(env.DB, { accountId, environment: 'production', manifest, startDisabled: true, preserveEnabled: true });
  await updatePluginPreferences(env.DB, { accountId, pluginId: installed.plugin_id, composerVisible: true });
  if (!usesOAuth) {
    try {
      const connected = await connectUnauthenticatedMcp(env, accountId, installed.plugin_id, fetcher);
      return { pluginId: installed.plugin_id, pluginKey, name, authType: 'none', connectionMode,
        status: 'connected', registeredTools: connected.registered_tools };
    } catch (error) {
      const code = String(error?.code || error?.message || 'mcp_connection_failed').slice(0, 120);
      await env.DB.prepare(`UPDATE agentsam_plugin_installations SET setup_status='unconfigured',health_status='unreachable',
        last_error_code=?,last_error_message=NULL,enabled=0,updated_at=unixepoch()
        WHERE plugin_id=? AND account_id=? AND instance_key='catalog-v1'`)
        .bind(code, installed.plugin_id, accountId).run().catch(() => {});
      return { pluginId: installed.plugin_id, pluginKey, name, authType: 'none', connectionMode,
        status: 'unreachable', errorCode: code, registeredTools: 0 };
    }
  }
  return { pluginId: installed.plugin_id, pluginKey, name, authType: 'oauth', connectionMode,
    status: 'requires_connection' };
}

/** A custom MCP definition belongs to the account that holds its installation. */
export async function ownedDefinition(db, accountId, pluginId) {
  if (!/^plg_[a-z0-9]+$/i.test(String(pluginId))) fail('plugin_id_invalid');
  const row = await db.prepare(`SELECT p.id, p.plugin_key FROM agentsam_plugins p
    JOIN agentsam_plugin_installations i ON i.plugin_id=p.id AND i.account_id=? AND i.instance_key='catalog-v1'
    WHERE p.id=? AND json_extract(p.metadata_json,'$.custom_mcp')=1 LIMIT 1`).bind(accountId, pluginId).first();
  if (!row) fail('plugin_installation_not_found');
  return row;
}
export async function isCustomMcp(db, accountId, pluginId) {
  try { await ownedDefinition(db, accountId, pluginId); return true; } catch { return false; }
}

export async function renameCustomMcp(env, accountId, pluginId, name) {
  const row = await ownedDefinition(env.DB, accountId, pluginId);
  const cleaned = typeof name === 'string' ? name.trim().slice(0, 80) : '';
  if (!cleaned) fail('plugin_name_required');
  await env.DB.prepare('UPDATE agentsam_plugins SET display_name=?, updated_at=unixepoch() WHERE id=?')
    .bind(cleaned, row.id).run();
  return { pluginId: row.id, name: cleaned };
}

/** Removes the account's connection, tools, installation and the definition it owns. */
export async function removeCustomMcp(env, accountId, pluginId) {
  const row = await ownedDefinition(env.DB, accountId, pluginId);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agentsam_plugin_oauth_states WHERE plugin_id=? AND account_id=?').bind(row.id,accountId),
    env.DB.prepare('DELETE FROM agentsam_tools WHERE plugin_key=? AND account_id=?').bind(row.plugin_key, accountId),
    invalidatePendingPluginOAuthStatesStatement(env.DB, accountId, row.id),
    env.DB.prepare('DELETE FROM agentsam_plugin_oauth_grants WHERE plugin_id=? AND account_id=?').bind(row.id, accountId),
    env.DB.prepare('DELETE FROM agentsam_plugin_installations WHERE plugin_id=? AND account_id=?').bind(row.id, accountId),
    // The key is derived from the account, so no other account can hold an installation of it.
    env.DB.prepare('DELETE FROM agentsam_plugins WHERE id=? AND NOT EXISTS (SELECT 1 FROM agentsam_plugin_installations WHERE plugin_id=?)').bind(row.id, row.id),
  ]);
  return { pluginId: row.id, removed: true };
}

/**
 * Real health check: an MCP initialize + tools/list against the server, with or without OAuth.
 * Writes install health fields and a health-check row; both writes are non-fatal.
 */
export async function checkMcpHealth(env, accountId, pluginId, fetcher = fetch, source = 'manual') {
  const installed = await getOwnedCatalogPlugin(env.DB, accountId, pluginId);
  if (installed.setup_status === 'disabled') {
    return { pluginId, status: 'disabled', discoveryVerified: false, executionVerified: false, latencyMs: null, toolCount: null, errorCode: null };
  }
  const started = Math.floor(Date.now() / 1000);
  const t0 = Date.now();
  let discoveryVerified = false, executionVerified = false, checkKind = 'mcp_ping';
  let status = 'healthy', code = null, toolCount = null;
  let expectedToolCount = null, missingTools = [], unexpectedTools = [], missingScopes = [];
  try {
    const grant = await getRemotePluginToken(env, accountId, pluginId, fetcher);
    const tools = await listRemoteMcpTools(installed.endpoint_url, grant.resource, grant.token,
      (url, options) => fetchPluginResource(env, url, options, fetcher));
    discoveryVerified = true;
    toolCount = tools.length;
    if (!toolCount) status = 'degraded';
    // RC health is exact catalog parity, complete scope authorization and one
    // safe, authenticated read-only probe. Never invoke discovered write tools.
    if (installed.plugin_key === 'agentsam-rc') {
      checkKind = 'tool_execution';
      const expectedNames = RC_TOOLS.map(tool => tool.name);
      const actualNames = new Set(tools.map(tool => tool.name));
      const expectedNamesSet = new Set(expectedNames);
      const expectedScopes = [...new Set(RC_TOOLS.flatMap(tool => tool.required_scopes || []))];
      const grantedScopes = new Set(Array.isArray(grant.scopes) ? grant.scopes : []);
      expectedToolCount = expectedNames.length;
      missingTools = expectedNames.filter(name => !actualNames.has(name));
      unexpectedTools = [...actualNames].filter(name => !expectedNamesSet.has(name));
      missingScopes = expectedScopes.filter(scope => !grantedScopes.has(scope));
      if (missingTools.length || unexpectedTools.length) {
        status = 'degraded';
        code = 'rc_tool_catalog_mismatch';
      } else if (missingScopes.length) {
        status = 'degraded';
        code = 'rc_tool_scopes_missing';
      }
      try {
        const result = await callRemoteMcpTool(installed.endpoint_url, grant.resource, grant.token, 'rc.machines.list', {},
          (url, options) => fetchPluginResource(env, url, options, fetcher));
        if (!Array.isArray(result?.machines)) fail('rc_machine_list_probe_invalid');
        executionVerified = true;
      } catch (probeError) {
        status = 'degraded';
        if (!code) code = String(probeError?.code || probeError?.message || 'rc_machine_list_probe_failed').slice(0, 120);
      }
    }
  } catch (error) {
    code = String(error?.code || error?.message || 'health_check_failed').slice(0, 120);
    status = /auth|refresh|not_connected|token|scope|http_(?:401|403)/i.test(code) ? 'auth_error' : 'unreachable';
  }
  const latency = Date.now() - t0;
  try {
    const discoveryOnly = status === 'healthy' && !executionVerified;
    await env.DB.batch([
      ...discoveryOnly ? [] : [env.DB.prepare(`UPDATE agentsam_plugin_installations SET health_status=?,last_health_at=unixepoch(),
        last_healthy_at=CASE WHEN ?='healthy' THEN unixepoch() ELSE last_healthy_at END,
        consecutive_failures=CASE WHEN ?='healthy' THEN 0 ELSE consecutive_failures+1 END,
        last_error_code=?,last_error_message=NULL,updated_at=unixepoch()
        WHERE plugin_id=? AND account_id=? AND instance_key='catalog-v1' AND setup_status<>'disabled' AND id=?`)
        .bind(status, status, status, code, pluginId, accountId, installed.installation_id)],
      env.DB.prepare(`INSERT INTO agentsam_plugin_health_checks (plugin_id,plugin_key,account_id,environment,check_kind,
        check_source,status,started_at,completed_at,latency_ms,error_code,details_json)
        VALUES (?,?,?,'production',?,?,?,?,unixepoch(),?,?,?)`)
        .bind(pluginId, installed.plugin_key, accountId, checkKind, source, status, started, latency, code,
          JSON.stringify({
            tool_count: toolCount,
            expected_tool_count: expectedToolCount,
            missing_tools: missingTools,
            unexpected_tools: unexpectedTools,
            missing_scopes: missingScopes,
            discovery_verified: discoveryVerified,
            execution_verified: executionVerified,
          })),
    ]);
  } catch { /* health bookkeeping must never fail the request */ }
  return {
    pluginId,
    status: status === 'healthy' && !executionVerified ? 'unknown' : status,
    discoveryVerified,
    executionVerified,
    latencyMs: latency,
    toolCount,
    expectedToolCount,
    missingTools,
    unexpectedTools,
    missingScopes,
    errorCode: code,
  };
}
