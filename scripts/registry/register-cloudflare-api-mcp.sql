-- Data-only catalog registration; apply to the existing Local Studio D1
-- after the provider-selected OAuth broker revision is deployed and verified.
-- No installations, credentials, scopes, or tools are granted by this seed.
-- Distinct provider identity reflects the MCP authorization server, not the
-- legacy dash.cloudflare.com REST OAuth provider.
INSERT INTO agentsam_plugins (
  plugin_key, family_key, provider_key, plugin_kind, category,
  display_name, short_name, description, mention_aliases_json,
  endpoint_url, transport, auth_type, capabilities_json, tool_lanes_json,
  config_json, metadata_json, icon_url, icon_alt,
  composer_visible, settings_visible, sort_priority, health_strategy, built_in
) VALUES (
  'cloudflare-api-mcp', 'connections', 'cloudflare_mcp', 'mcp', 'developer-tools',
  'Cloudflare API MCP', 'Cloudflare MCP',
  'Connect directly to Cloudflare’s official API MCP server using Cloudflare OAuth and Code Mode.',
  '["@cloudflare-api-mcp"]',
  'https://mcp.cloudflare.com/mcp', 'remote_jsonrpc', 'oauth', '[]', '["mcp","codemode"]',
  '{"oauth_resource":"https://mcp.cloudflare.com/mcp","oauth_issuer":"https://mcp.cloudflare.com","oauth_scopes":["user:read","account:read"],"scope_source":"provider_selected","protocol":"streamable-http"}',
  '{"publisher":"Cloudflare","standard_mcp":true,"identity_mode":"oauth_state_bound","requires_authorization":true,"website_url":"https://cloudflare.com","docs_url":"https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/","store":{"listed":1,"tagline":"Official Cloudflare API MCP"},"connect_label":"Connect with Cloudflare"}',
  'https://brand.inneranimalmedia.com/brands/agentsam/plugin-identities/v2/cloudflare-icon.webp', 'Cloudflare',
  1, 1, 51, 'mcp_ping', 0
)
ON CONFLICT(plugin_key) DO NOTHING;
