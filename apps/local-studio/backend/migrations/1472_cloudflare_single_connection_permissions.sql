-- agentsam-engine: d1
-- Cloudflare domain rows are permission-pack metadata, not separate user integrations.
-- The single cloudflare provider connection owns all grants and capability upgrades.
UPDATE agentsam_plugins
   SET composer_visible = 0,
       settings_visible = 0,
       updated_at = unixepoch()
 WHERE provider_key = 'cloudflare'
   AND plugin_kind = 'oauth'
   AND plugin_key <> 'cloudflare'
   AND json_type(config_json, '$.oauth_permissions') = 'object';
