-- agentsam-engine: d1
-- Cloudflare Email Routing's zone settings and DNS onboarding endpoints require
-- Zone Settings Read/Write in addition to the dedicated Email Routing scopes.
-- Keep the capability narrow: address/rule management plus the zone settings
-- permission needed to enable Email Routing. Do not request DNS-wide write.
UPDATE agentsam_plugins
SET config_json = json_set(
  config_json,
  '$.oauth_permissions.packs[0].scopes',
  json_insert(
    json_extract(config_json, '$.oauth_permissions.packs[0].scopes'),
    '$[#]', 'zone-settings.read',
    '$[#]', 'zone-settings.write'
  ),
  '$.oauth_permissions.capabilities[0].scopes',
  json_array(
    'email-routing-address.read',
    'email-routing-address.write',
    'email-routing-rule.read',
    'email-routing-rule.write',
    'zone-settings.read',
    'zone-settings.write'
  ),
  '$.oauth_permissions.available_permissions',
  json_insert(
    json_extract(config_json, '$.oauth_permissions.available_permissions'),
    '$[#]', json('{"scope":"zone-settings.read","label":"Zone Settings Read","category":"email-messaging"}'),
    '$[#]', json('{"scope":"zone-settings.write","label":"Zone Settings Write","category":"email-messaging"}')
  )
),
metadata_json = json_set(
  metadata_json,
  '$.permission_scope_count', 22,
  '$.requested_scope_count', 22
)
WHERE plugin_key='cloudflare-media-messaging'
  AND provider_key='cloudflare'
  AND plugin_kind='oauth'
  AND json_extract(config_json, '$.oauth_permissions.capabilities[0].id')='cloudflare.email.routing';
