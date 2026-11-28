-- The Local Studio Cloudflare OAuth plugin was keyed `agentsam-mcp`, which collides with the
-- AgentSam MCP package/server name. Re-key it (and the tool keys the manifest contract derives
-- from it) to its real identity. plugin_id is untouched, so installations, OAuth grants and OAuth
-- state keep pointing at the same row.
UPDATE agentsam_plugins
   SET plugin_key = 'agentsam-cf-oauth',
       display_name = 'AgentSam Cloudflare OAuth',
       short_name = 'AgentSam Cloudflare',
       mention_aliases_json = '["@agentsam-cf-oauth","agentsam cloudflare"]',
       updated_at = unixepoch()
 WHERE plugin_key = 'agentsam-mcp' AND provider_key = 'cloudflare' AND plugin_kind = 'oauth';

UPDATE agentsam_plugin_health_checks SET plugin_key = 'agentsam-cf-oauth' WHERE plugin_key = 'agentsam-mcp';

-- Per-account tool copies; some carry no plugin_id, so match on the plugin key + Cloudflare capability.
UPDATE agentsam_tools
   SET plugin_key = 'agentsam-cf-oauth',
       tool_key = replace(tool_key, 'agentsam-mcp.', 'agentsam-cf-oauth.'),
       tool_name = replace(tool_name, 'agentsam_mcp_', 'agentsam_cf_oauth_'),
       updated_at_unix = unixepoch()
 WHERE plugin_key = 'agentsam-mcp' AND capability_key LIKE 'cloudflare.api.%';
