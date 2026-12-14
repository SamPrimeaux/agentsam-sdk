-- agentsam-engine: d1
-- Catch up provider OAuth connections created after 1438.
-- The source ciphertext is retained inside a tagged envelope and is rewrapped
-- by plugin-oauth-store on first credential use; no token plaintext enters D1.

DROP TABLE IF EXISTS _plugin_oauth_provider_catchup;
CREATE TABLE _plugin_oauth_provider_catchup AS
WITH normalized AS (
  SELECT
    t.*,
    CASE
      WHEN lower(t.provider) IN ('gmail','google_gmail','local-studio:google_gmail') THEN 'google_gmail'
      WHEN lower(t.provider) IN ('google','gdrive','google_drive','local-studio:google_drive') THEN 'google_drive'
      WHEN lower(t.provider) IN ('google_calendar','local-studio:google_calendar') THEN 'google_calendar'
      WHEN lower(t.provider) IN ('github','github_app') THEN 'github'
      WHEN lower(t.provider)='cloudflare' THEN 'cloudflare'
      ELSE NULL
    END AS normalized_provider
  FROM user_oauth_tokens t
  WHERE COALESCE(t.is_active,1)=1
    AND (t.revoked_at IS NULL OR t.revoked_at=0)
    AND (t.access_token_encrypted IS NOT NULL OR t.refresh_token_encrypted IS NOT NULL)
    AND trim(COALESCE(t.account_identifier,''))<>''
),
mapped AS (
  SELECT
    n.*,
    CASE normalized_provider
      WHEN 'google_gmail' THEN 'google-gmail'
      WHEN 'google_drive' THEN 'google-drive'
      WHEN 'google_calendar' THEN 'google-calendar'
      WHEN 'github' THEN 'github'
      WHEN 'cloudflare' THEN 'cloudflare'
    END AS target_plugin_key,
    CASE
      WHEN normalized_provider='cloudflare'
        THEN 'cloudflare:' || lower(account_identifier)
      WHEN normalized_provider='google_drive' AND lower(account_identifier)='google_drive'
        THEN COALESCE(
          NULLIF(CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json,'$.email') END,''),
          account_identifier
        )
      ELSE account_identifier
    END AS base_instance_key,
    CASE
      WHEN normalized_provider='google_drive' AND lower(account_identifier)='google_drive'
        THEN COALESCE(
          NULLIF(CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json,'$.email') END,''),
          account_identifier
        )
      ELSE account_identifier
    END AS target_provider_account_id
  FROM normalized n
  WHERE normalized_provider IS NOT NULL
),
joined AS (
  SELECT
    m.*,
    p.id AS target_plugin_id,
    p.provider_key AS target_provider_key,
    ROW_NUMBER() OVER (
      PARTITION BY m.account_id,p.id,lower(m.target_provider_account_id)
      ORDER BY CASE WHEN m.oauth_owner='local-studio' THEN 0 ELSE 1 END,
               COALESCE(m.updated_at,m.created_at) DESC,
               m.provider
    ) AS identity_rank
  FROM mapped m
  JOIN agentsam_plugins p
    ON p.plugin_key=m.target_plugin_key AND p.plugin_kind='oauth'
)
SELECT
  *,
  CASE
    WHEN identity_rank=1 THEN base_instance_key
    ELSE base_instance_key || ':' || replace(COALESCE(oauth_owner,'legacy'),':','_')
         || ':' || replace(provider,':','_')
  END AS target_instance_key,
  CASE normalized_provider
    WHEN 'google_gmail' THEN 'https://www.googleapis.com/'
    WHEN 'google_drive' THEN 'https://www.googleapis.com/'
    WHEN 'google_calendar' THEN 'https://www.googleapis.com/'
    WHEN 'github' THEN 'https://api.github.com/'
    WHEN 'cloudflare' THEN 'https://api.cloudflare.com/client/v4/'
  END AS target_resource_url,
  CASE normalized_provider
    WHEN 'google_gmail' THEN 'https://accounts.google.com'
    WHEN 'google_drive' THEN 'https://accounts.google.com'
    WHEN 'google_calendar' THEN 'https://accounts.google.com'
    WHEN 'github' THEN 'https://github.com'
    WHEN 'cloudflare' THEN 'https://dash.cloudflare.com'
  END AS target_issuer_url
FROM joined
WHERE target_plugin_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM agentsam_plugin_oauth_grants g
    WHERE g.account_id=joined.account_id
      AND g.plugin_id=joined.target_plugin_id
      AND g.provider_key=joined.normalized_provider
      AND lower(COALESCE(g.provider_account_id,''))=lower(COALESCE(joined.target_provider_account_id,''))
      AND COALESCE(g.client_id,'')=COALESCE(
        CASE WHEN joined.oauth_client_id LIKE 'legacy-%' THEN NULL ELSE joined.oauth_client_id END,
        ''
      )
      AND g.revoked_at IS NULL
  );

INSERT OR IGNORE INTO agentsam_plugin_installations
  (account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,
   resource_scope_json,config_json,health_status,composer_visible,settings_visible)
SELECT
  b.account_id,b.target_plugin_id,b.target_instance_key,1,'connected',NULL,
  json_object(
    'owner','account',
    'provider',b.normalized_provider,
    'provider_account_id',b.target_provider_account_id,
    'credential_authority','agentsam_plugin_oauth_grants',
    'legacy_oauth_owner',b.oauth_owner
  ),
  '{}','unknown',p.composer_visible,p.settings_visible
FROM _plugin_oauth_provider_catchup b
JOIN agentsam_plugins p ON p.id=b.target_plugin_id;

INSERT OR IGNORE INTO agentsam_plugin_oauth_grants (
  account_id,plugin_id,installation_id,grant_kind,provider_key,provider_account_id,
  client_id,resource_url,issuer_url,credentials_ciphertext,credential_format,
  scopes_json,expires_at,connected_at,updated_at,last_refresh_error_code,
  refresh_failure_count,metadata_json
)
SELECT
  b.account_id,b.target_plugin_id,i.id,'provider',b.normalized_provider,
  b.target_provider_account_id,
  CASE WHEN b.oauth_client_id LIKE 'legacy-%' THEN NULL ELSE b.oauth_client_id END,
  b.target_resource_url,b.target_issuer_url,
  json_object(
    'legacy_access_token_encrypted',b.access_token_encrypted,
    'legacy_refresh_token_encrypted',b.refresh_token_encrypted,
    'legacy_aad_provider',b.normalized_provider,
    'legacy_account_id',b.account_id,
    'legacy_account_identifier',b.account_identifier,
    'legacy_oauth_owner',b.oauth_owner,
    'legacy_oauth_client_id',b.oauth_client_id,
    'legacy_scopes',b.scopes,
    'legacy_metadata_json',b.metadata_json
  ),
  'legacy_user_oauth_v1',
  json_array(COALESCE(b.scopes,'')),
  b.expires_at,COALESCE(b.created_at,unixepoch()),COALESCE(b.updated_at,unixepoch()),
  b.last_refresh_error_code,COALESCE(b.refresh_failure_count,0),
  json_set(
    CASE WHEN json_valid(b.metadata_json) THEN b.metadata_json ELSE '{}' END,
    '$.oauth_owner',COALESCE(b.oauth_owner,'inneranimalmedia'),
    '$.legacy_oauth_client_id',b.oauth_client_id,
    '$.provider_account_id',b.account_identifier,
    '$.credential_authority','agentsam_plugin_oauth_grants'
  )
FROM _plugin_oauth_provider_catchup b
JOIN agentsam_plugin_installations i
  ON i.account_id=b.account_id
 AND i.plugin_id=b.target_plugin_id
 AND i.instance_key=b.target_instance_key;

-- Point the installation at the canonical grant and retain explicit user disables only.
UPDATE agentsam_plugin_installations AS i
SET secret_ref='plugin-oauth-grant:' || (
      SELECT g.id FROM agentsam_plugin_oauth_grants g WHERE g.installation_id=i.id LIMIT 1
    ),
    enabled=CASE WHEN COALESCE(
      CASE WHEN json_valid(i.config_json) THEN json_extract(i.config_json,'$.user_disabled') END,0
    )=1 THEN 0 ELSE 1 END,
    setup_status=CASE WHEN COALESCE(
      CASE WHEN json_valid(i.config_json) THEN json_extract(i.config_json,'$.user_disabled') END,0
    )=1 THEN 'disabled' ELSE 'connected' END,
    resource_scope_json=json_set(
      CASE WHEN json_valid(i.resource_scope_json) THEN i.resource_scope_json ELSE '{}' END,
      '$.credential_authority','agentsam_plugin_oauth_grants'
    ),
    updated_at=unixepoch()
WHERE EXISTS (
  SELECT 1 FROM agentsam_plugin_oauth_grants g WHERE g.installation_id=i.id
);

-- Cloudflare capability installations reference the one provider grant; they do not own credentials.
UPDATE agentsam_plugin_installations AS i
SET secret_ref=(
      SELECT 'plugin-oauth-grant:' || g.id
      FROM agentsam_plugin_oauth_grants g
      WHERE g.account_id=i.account_id
        AND g.provider_key='cloudflare'
        AND lower(g.provider_account_id)=lower(json_extract(i.resource_scope_json,'$.account_identifier'))
        AND g.revoked_at IS NULL
      LIMIT 1
    ),
    resource_scope_json=json_set(
      json_remove(
        CASE WHEN json_valid(i.resource_scope_json) THEN i.resource_scope_json ELSE '{}' END,
        '$.oauth_connection_table'
      ),
      '$.credential_authority','agentsam_plugin_oauth_grants'
    ),
    updated_at=unixepoch()
WHERE json_valid(i.resource_scope_json)
  AND json_extract(i.resource_scope_json,'$.provider')='cloudflare'
  AND EXISTS (
    SELECT 1 FROM agentsam_plugin_oauth_grants g
    WHERE g.account_id=i.account_id
      AND g.provider_key='cloudflare'
      AND lower(g.provider_account_id)=lower(json_extract(i.resource_scope_json,'$.account_identifier'))
      AND g.revoked_at IS NULL
  );

-- 1438 copied auth-failure state into user_disabled. Undo that specific false disable;
-- the materializer will recalculate readiness from the new grant and its actual scopes.
UPDATE agentsam_plugin_installations
SET config_json=json_remove(
      CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
      '$.user_disabled'
    ),
    updated_at=unixepoch()
WHERE plugin_id IN (
    SELECT id FROM agentsam_plugins
    WHERE provider_key='cloudflare' AND plugin_kind='oauth'
      AND plugin_key NOT IN ('cloudflare')
  )
  AND health_status='auth_error'
  AND last_error_code='ACCESS_EXPIRED_NO_REFRESH'
  AND json_valid(config_json)
  AND json_extract(config_json,'$.user_disabled')=1;

-- The runtime definition also consumes the canonical provider grant, not the old token table.
UPDATE agentsam_plugins
SET config_json=json_set(
      CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
      '$.token_source','agentsam_plugin_oauth_grants',
      '$.credential_authority','agentsam_plugin_oauth_grants'
    ),
    metadata_json=json_set(
      CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
      '$.credential_authority','agentsam_plugin_oauth_grants'
    ),
    updated_at=unixepoch()
WHERE plugin_key='cloudflare-api-runtime' AND plugin_kind='api';

DROP TABLE _plugin_oauth_provider_catchup;
