-- The Local Studio Cloudflare OAuth plugin was keyed `agentsam-mcp`, which collides with the
-- AgentSam MCP package/server name, while its authority is Cloudflare. Re-key it (and the tool
-- keys the manifest contract derives from it) to its real identity: `cloudflare`, the parent of
-- the `cloudflare-*` capability packs. plugin_id is untouched, so installations, OAuth grants and
-- OAuth state keep pointing at the same row. Idempotent, and safe if a pre-deploy build already
-- re-created an `agentsam-mcp` duplicate: only the oldest row is re-keyed, and only once.
UPDATE agentsam_plugins
   SET plugin_key = 'cloudflare',
       display_name = 'Cloudflare',
       short_name = 'Cloudflare',
       mention_aliases_json = '["@cloudflare","cloudflare"]',
       updated_at = unixepoch()
 WHERE id = (SELECT id FROM agentsam_plugins
              WHERE plugin_key IN ('agentsam-mcp', 'agentsam-cf-oauth') AND provider_key = 'cloudflare' AND plugin_kind = 'oauth'
              ORDER BY created_at LIMIT 1)
   AND NOT EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key = 'cloudflare');

UPDATE agentsam_plugin_health_checks SET plugin_key = 'cloudflare' WHERE plugin_key IN ('agentsam-mcp', 'agentsam-cf-oauth');

-- Per-account tool copies; some carry no plugin_id, so match on the plugin key + Cloudflare capability.
UPDATE agentsam_tools
   SET plugin_key = 'cloudflare',
       tool_key = replace(replace(tool_key, 'agentsam-mcp.', 'cloudflare.'), 'agentsam-cf-oauth.', 'cloudflare.'),
       tool_name = replace(replace(tool_name, 'agentsam_mcp_', 'cloudflare_'), 'agentsam_cf_oauth_', 'cloudflare_'),
       updated_at_unix = unixepoch()
 WHERE plugin_key IN ('agentsam-mcp', 'agentsam-cf-oauth') AND capability_key LIKE 'cloudflare.api.%'
   AND NOT EXISTS (SELECT 1 FROM agentsam_tools x
                    WHERE x.account_id = agentsam_tools.account_id AND x.plugin_key = 'cloudflare'
                      AND x.tool_key = replace(replace(agentsam_tools.tool_key, 'agentsam-mcp.', 'cloudflare.'), 'agentsam-cf-oauth.', 'cloudflare.'));
