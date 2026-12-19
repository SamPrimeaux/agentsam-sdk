-- agentsam-engine: d1
-- Request Cloudflare Analytics Read only when a customer opens Email Activity.
-- Keep this separate from the default Email Routing and Email Sending capabilities.
UPDATE agentsam_plugins
SET config_json = json_set(
  config_json,
  '$.oauth_permissions.capabilities',
  json_insert(
    json_extract(config_json, '$.oauth_permissions.capabilities'),
    '$[#]',
    json('{"id":"cloudflare.email.routing.activity","label":"Email Activity","scopes":["analytics.read"]}')
  )
)
WHERE plugin_key='cloudflare-media-messaging'
  AND provider_key='cloudflare'
  AND plugin_kind='oauth'
  AND json_valid(config_json)
  AND json_type(config_json, '$.oauth_permissions.capabilities')='array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(json_extract(config_json, '$.oauth_permissions.capabilities'))
    WHERE json_extract(value, '$.id')='cloudflare.email.routing.activity'
  );

UPDATE agentsam_plugins
SET config_json = json_set(
  config_json,
  '$.oauth_permissions.available_permissions',
  json_insert(
    json_extract(config_json, '$.oauth_permissions.available_permissions'),
    '$[#]',
    json('{"scope":"analytics.read","label":"Analytics Read","category":"analytics-logs"}')
  )
)
WHERE plugin_key='cloudflare-media-messaging'
  AND provider_key='cloudflare'
  AND plugin_kind='oauth'
  AND json_valid(config_json)
  AND json_type(config_json, '$.oauth_permissions.available_permissions')='array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(json_extract(config_json, '$.oauth_permissions.available_permissions'))
    WHERE json_extract(value, '$.scope')='analytics.read'
  );

UPDATE agentsam_plugins
SET metadata_json = json_set(
  metadata_json,
  '$.permission_scope_count', 23,
  '$.requested_scope_count', 23
)
WHERE plugin_key='cloudflare-media-messaging'
  AND provider_key='cloudflare'
  AND plugin_kind='oauth'
  AND json_valid(metadata_json);
