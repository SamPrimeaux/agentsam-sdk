-- agentsam-engine: d1
-- Cloudflare permission packs are user-connectable plugins again. Each pack
-- requests its own OAuth scopes (?packs=<plugin_key>), so users can authorize
-- the full capability catalog one pack at a time. Reverses 1472's hiding.
UPDATE agentsam_plugins
   SET composer_visible = 1,
       settings_visible = 1,
       updated_at = unixepoch()
 WHERE provider_key = 'cloudflare'
   AND plugin_kind = 'oauth'
   AND plugin_key <> 'cloudflare'
   AND json_type(config_json, '$.oauth_permissions') = 'object';
