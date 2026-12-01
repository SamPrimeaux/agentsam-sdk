-- agentsam-engine: d1
-- Local Studio owns Cloudflare OAuth. Retire the old InnerAnimalMedia IAM-owned
-- connector so it cannot be presented as a connectable Local Studio provider.
UPDATE agentsam_plugin_installations
SET enabled = 0,
    setup_status = 'disabled',
    health_status = 'disabled',
    last_error_code = 'legacy_oauth_provider_retired',
    last_error_message = 'This IAM-owned Cloudflare OAuth connector is retired. Use the Local Studio Cloudflare connection.',
    updated_at = unixepoch()
WHERE plugin_id = (
  SELECT id FROM agentsam_plugins
  WHERE plugin_key = 'inneranimalmedia-cf-oauth'
  LIMIT 1
);

UPDATE agentsam_plugins
SET settings_visible = 0,
    composer_visible = 0,
    oauth_connect_url = NULL,
    endpoint_url = NULL,
    auth_type = 'none',
    transport = 'none',
    updated_at = unixepoch()
WHERE plugin_key = 'inneranimalmedia-cf-oauth'
  AND auth_type = 'oauth_via_iam';
