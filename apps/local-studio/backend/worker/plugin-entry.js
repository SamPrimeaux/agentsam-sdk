/**
 * An OAuth/MCP "entry" is derived from the plugin definition row in D1
 * (agentsam_plugins). The database is the only catalog authority: adding an MCP
 * is a row, never a code change or an environment variable.
 */
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function json(value, fallback) {
  if (value && typeof value === 'object') return value;
  try { const parsed = JSON.parse(String(value || '')); return parsed ?? fallback; } catch { return fallback; }
}
const strings = (value, max = 50) => (Array.isArray(value) ? value : [])
  .filter(item => typeof item === 'string' && item).slice(0, max);

export function entryFromDefinition(row) {
  if (!row || row.plugin_kind !== 'mcp' || !['oauth','none'].includes(row.auth_type) || !row.endpoint_url) fail('plugin_catalog_entry_not_found');
  const config = json(row.config_json, {});
  const metadata = json(row.metadata_json, {});
  // No-auth is only valid for an explicitly account-added custom MCP. Published
  // catalog entries and first-party MCPs continue through the OAuth broker.
  const noAuth = row.auth_type === 'none' && metadata.custom_mcp === true && metadata.identity_mode === 'none';
  if (row.auth_type === 'none' && !noAuth) fail('plugin_catalog_permissions_unavailable');
  // Explicit protected-resource + authorization-server metadata URLs are also
  // a standards-based registration contract. This covers first-party servers
  // hosted separately from their IAM issuer without relying on same-origin SSO.
  const resourceMetadataUrl = config.resource_metadata_url || metadata.oauth_protected_resource_metadata_url || metadata.resource_metadata_url;
  const authorizationServerMetadataUrl = config.authorization_server_metadata_url
    || metadata.oauth_authorization_server_metadata_url || metadata.authorization_server_metadata_url;
  const standard = metadata.custom_mcp === true || metadata.standard_mcp === true
    || Boolean(resourceMetadataUrl && authorizationServerMetadataUrl);
  const identityMode = noAuth ? 'none'
    : metadata.identity_mode === 'oauth_state_bound' || Boolean(resourceMetadataUrl && authorizationServerMetadataUrl)
      ? 'oauth_state_bound' : 'studio_handoff';
  if (standard && identityMode !== 'oauth_state_bound' && !noAuth) fail('plugin_catalog_permissions_unavailable');
  const firstParty = metadata.first_party === true || typeof metadata.provider_home === 'string';
  const oauthIssuer = config.oauth_issuer || metadata.oauth_issuer || metadata.provider_home;
  const scopeSource = config.scope_source || metadata.scope_source || null;
  const toolPermissions = (Array.isArray(config.tool_permissions) ? config.tool_permissions : []).map(item => ({
    id: String(item?.id || ''), title: String(item?.title || ''), scopes: strings(item?.scopes, 12),
    readOnly: item?.read_only === true, requiresApproval: item?.requires_approval === true,
  }));
  const oauthScopes = strings(config.oauth_scopes);
  const readOnlyScopes = strings(config.read_only_scopes);
  const entry = {
    pluginKey: row.plugin_key,
    endpointUrl: row.endpoint_url,
    authType: row.auth_type,
    oauthResource: typeof config.oauth_resource === 'string' && config.oauth_resource ? config.oauth_resource : row.endpoint_url,
    resourceMetadataUrl: typeof resourceMetadataUrl === 'string' ? resourceMetadataUrl : undefined,
    authorizationServerMetadataUrl: typeof authorizationServerMetadataUrl === 'string' ? authorizationServerMetadataUrl : undefined,
    oauthIssuer: typeof oauthIssuer === 'string' ? oauthIssuer : undefined,
    identityMode, standard, firstParty, scopeSource,
    generic: toolPermissions.length === 0,
    oauthScopes, readOnlyScopes, toolPermissions,
    publisherIconUrl: /^https:\/\//.test(String(metadata.publisher_icon_url || '')) ? metadata.publisher_icon_url : undefined,
  };
  if (!entry.generic) {
    // Curated plugins publish an explicit allow-list; it must be internally consistent.
    const ids = toolPermissions.map(item => item.id);
    if (!entry.readOnlyScopes.length || new Set(ids).size !== ids.length
      || toolPermissions.some(item => !item.id || !item.scopes.length || item.requiresApproval === item.readOnly)) {
      fail('plugin_catalog_permissions_unavailable');
    }
    const all = [...new Set(toolPermissions.flatMap(item => item.scopes))].sort();
    const read = [...new Set(toolPermissions.filter(item => item.readOnly).flatMap(item => item.scopes))].sort();
    if (JSON.stringify(all) !== JSON.stringify([...oauthScopes].sort())
      || JSON.stringify(read) !== JSON.stringify([...readOnlyScopes].sort())) fail('plugin_catalog_permissions_mismatch');
  }
  return entry;
}

/** Permission for a tool on a server with no curated allow-list: MCP annotations decide approval. */
export function genericToolPermission(tool) {
  const readOnly = tool?.annotations?.readOnlyHint === true;
  return {
    id: tool.name, title: String(tool.title || tool.annotations?.title || tool.name),
    scopes: [], readOnly, requiresApproval: !readOnly,
  };
}
