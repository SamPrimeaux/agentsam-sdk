-- agentsam-engine: d1
-- Make the AgentSam plugin installation the single owner of every OAuth grant.
-- user_oauth_tokens is treated only as a one-time migration source; runtime consumers
-- must read/write agentsam_plugin_oauth_grants through the owning plugin installation.

ALTER TABLE agentsam_plugin_oauth_states
  ADD COLUMN flow_kind TEXT NOT NULL DEFAULT 'remote_plugin'
  CHECK(flow_kind IN ('provider','remote_plugin'));
ALTER TABLE agentsam_plugin_oauth_states ADD COLUMN provider_key TEXT;
ALTER TABLE agentsam_plugin_oauth_states ADD COLUMN installation_id TEXT;
ALTER TABLE agentsam_plugin_oauth_states ADD COLUMN state_format TEXT NOT NULL DEFAULT 'legacy_plugin_v1';
ALTER TABLE agentsam_plugin_oauth_states ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'
  CHECK(json_valid(metadata_json));

-- Repair old plugin-key values and attach existing remote-MCP states to their installation.
UPDATE agentsam_plugin_oauth_states
SET plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key=agentsam_plugin_oauth_states.plugin_id LIMIT 1)
WHERE EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key=agentsam_plugin_oauth_states.plugin_id);
UPDATE agentsam_plugin_oauth_states
SET provider_key = (SELECT provider_key FROM agentsam_plugins WHERE id=agentsam_plugin_oauth_states.plugin_id LIMIT 1)
WHERE provider_key IS NULL;
UPDATE agentsam_plugin_oauth_states
SET installation_id = (
  SELECT i.id FROM agentsam_plugin_installations i
  WHERE i.account_id=agentsam_plugin_oauth_states.account_id
    AND i.plugin_id=agentsam_plugin_oauth_states.plugin_id
    AND i.instance_key='catalog-v1'
  LIMIT 1
)
WHERE flow_kind='remote_plugin' AND installation_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_agentsam_plugin_oauth_states_installation
  ON agentsam_plugin_oauth_states(account_id,installation_id,expires_at);
CREATE INDEX IF NOT EXISTS idx_agentsam_plugin_oauth_states_flow
  ON agentsam_plugin_oauth_states(flow_kind,provider_key,expires_at);

-- A remote MCP installation must exist before its grant can be attached.
INSERT OR IGNORE INTO agentsam_plugin_installations
  (account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,resource_scope_json,config_json)
SELECT DISTINCT
  g.account_id,p.id,'catalog-v1',1,'connected',NULL,'{}','{}'
FROM agentsam_plugin_oauth_grants g
JOIN agentsam_plugins p ON p.id=g.plugin_id OR p.plugin_key=g.plugin_id;

UPDATE agentsam_plugin_oauth_states
SET installation_id = (
  SELECT i.id FROM agentsam_plugin_installations i
  WHERE i.account_id=agentsam_plugin_oauth_states.account_id
    AND i.plugin_id=agentsam_plugin_oauth_states.plugin_id
    AND i.instance_key='catalog-v1'
  LIMIT 1
)
WHERE flow_kind='remote_plugin' AND installation_id IS NULL;

CREATE TABLE agentsam_plugin_oauth_grants_v2 (
  id TEXT PRIMARY KEY DEFAULT ('pgrant_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL REFERENCES agentsam_plugins(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL UNIQUE
    REFERENCES agentsam_plugin_installations(id) ON DELETE CASCADE,
  grant_kind TEXT NOT NULL CHECK(grant_kind IN ('provider','remote_plugin')),
  provider_key TEXT NOT NULL,
  provider_account_id TEXT,
  client_id TEXT,
  resource_url TEXT,
  issuer_url TEXT,
  credentials_ciphertext TEXT,
  credential_format TEXT NOT NULL DEFAULT 'oauth-envelope-v1',
  scopes_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(scopes_json)),
  expires_at INTEGER,
  connected_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  revoked_at INTEGER,
  last_refresh_at INTEGER,
  last_refresh_error_code TEXT,
  refresh_failure_count INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json))
);

-- Preserve existing public-MCP grants. Their legacy envelope is rewrapped on first use.
INSERT INTO agentsam_plugin_oauth_grants_v2 (
  account_id,plugin_id,installation_id,grant_kind,provider_key,client_id,
  resource_url,issuer_url,credentials_ciphertext,credential_format,scopes_json,
  expires_at,connected_at,updated_at,metadata_json
)
SELECT
  old.account_id,p.id,i.id,'remote_plugin',p.provider_key,old.client_id,
  old.resource_url,old.issuer_url,old.credentials_ciphertext,'legacy_remote_mcp_v1',
  old.scopes_json,old.expires_at,old.connected_at,old.updated_at,
  json_object('legacy_plugin_id',old.plugin_id)
FROM agentsam_plugin_oauth_grants old
JOIN agentsam_plugins p ON p.id=old.plugin_id OR p.plugin_key=old.plugin_id
JOIN agentsam_plugin_installations i
  ON i.account_id=old.account_id AND i.plugin_id=p.id AND i.instance_key='catalog-v1';

-- Convert active first-party provider tokens into plugin-owned connection grants.
-- The old token values remain encrypted; the runtime rewraps them into one
-- plugin-grant envelope using the account + installation as authenticated context.
DROP TABLE IF EXISTS _plugin_oauth_provider_backfill;
CREATE TABLE _plugin_oauth_provider_backfill AS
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
),
mapped AS (
  SELECT
    n.*,
    CASE n.normalized_provider
      WHEN 'google_gmail' THEN 'google-gmail'
      WHEN 'google_drive' THEN 'google-drive'
      WHEN 'google_calendar' THEN 'google-calendar'
      WHEN 'github' THEN 'github'
      WHEN 'cloudflare' THEN 'cloudflare'
    END AS target_plugin_key,
    CASE
      WHEN n.normalized_provider='cloudflare'
        THEN 'cloudflare:' || lower(n.account_identifier)
      WHEN n.normalized_provider='google_drive' AND lower(n.account_identifier)='google_drive'
        THEN COALESCE(
          NULLIF(CASE WHEN json_valid(n.metadata_json) THEN json_extract(n.metadata_json,'$.email') END,''),
          n.account_identifier
        )
      ELSE n.account_identifier
    END AS base_instance_key,
    CASE
      WHEN n.normalized_provider='google_drive' AND lower(n.account_identifier)='google_drive'
        THEN COALESCE(
          NULLIF(CASE WHEN json_valid(n.metadata_json) THEN json_extract(n.metadata_json,'$.email') END,''),
          n.account_identifier
        )
      ELSE n.account_identifier
    END AS target_provider_account_id
  FROM normalized n
  WHERE n.normalized_provider IS NOT NULL
),
joined AS (
  SELECT
    m.*,p.id AS target_plugin_id,p.provider_key AS target_provider_key,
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
  CASE WHEN identity_rank=1 THEN base_instance_key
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
WHERE target_plugin_id IS NOT NULL;

INSERT OR IGNORE INTO agentsam_plugin_installations
  (account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,
   resource_scope_json,config_json,health_status,composer_visible,settings_visible)
SELECT
  b.account_id,b.target_plugin_id,b.target_instance_key,1,'connected',NULL,
  json_object(
    'owner','account',
    'provider',b.normalized_provider,
    'provider_account_id',b.target_provider_account_id,
    'legacy_oauth_owner',b.oauth_owner
  ),
  '{}','unknown',p.composer_visible,p.settings_visible
FROM _plugin_oauth_provider_backfill b
JOIN agentsam_plugins p ON p.id=b.target_plugin_id;

INSERT OR IGNORE INTO agentsam_plugin_oauth_grants_v2 (
  account_id,plugin_id,installation_id,grant_kind,provider_key,provider_account_id,
  client_id,resource_url,issuer_url,credentials_ciphertext,credential_format,
  scopes_json,expires_at,connected_at,updated_at,last_refresh_error_code,
  refresh_failure_count,metadata_json
)
SELECT
  b.account_id,b.target_plugin_id,i.id,'provider',b.normalized_provider,
  b.target_provider_account_id,
  CASE WHEN COALESCE(b.oauth_client_id,'') LIKE 'legacy-%' THEN NULL ELSE b.oauth_client_id END,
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
    '$.provider_account_id',b.account_identifier
  )
FROM _plugin_oauth_provider_backfill b
JOIN agentsam_plugin_installations i
  ON i.account_id=b.account_id
 AND i.plugin_id=b.target_plugin_id
 AND i.instance_key=b.target_instance_key;

-- Preserve every existing user-disabled OAuth installation across the migration.
UPDATE agentsam_plugin_installations
SET config_json=json_set(
      CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
      '$.user_disabled',1
    )
WHERE enabled=0 OR setup_status='disabled';

-- secret_ref is a pointer to the canonical plugin grant, never a second token table.
UPDATE agentsam_plugin_installations AS i
SET secret_ref='plugin-oauth-grant:' || (
      SELECT g.id FROM agentsam_plugin_oauth_grants_v2 g WHERE g.installation_id=i.id LIMIT 1
    ),
    enabled=CASE WHEN setup_status='disabled' THEN 0 ELSE enabled END,
    setup_status=CASE WHEN setup_status='disabled' THEN 'disabled' ELSE 'connected' END,
    resource_scope_json=json_set(
      CASE WHEN json_valid(i.resource_scope_json) THEN i.resource_scope_json ELSE '{}' END,
      '$.credential_authority','agentsam_plugin_oauth_grants'
    ),
    updated_at=unixepoch()
WHERE EXISTS (
  SELECT 1 FROM agentsam_plugin_oauth_grants_v2 g WHERE g.installation_id=i.id
);

-- Remove legacy token-table pointers where no active grant was migrated.
-- Preserve a user-disabled installation; all other unconnected OAuth installations
-- return to unconfigured instead of advertising a stale connection.
UPDATE agentsam_plugin_installations AS i
SET secret_ref=NULL,
    setup_status=CASE WHEN setup_status='disabled' THEN 'disabled' ELSE 'unconfigured' END,
    resource_scope_json=json_set(
      json_remove(CASE WHEN json_valid(resource_scope_json) THEN resource_scope_json ELSE '{}' END,'$.oauth_connection_table'),
      '$.credential_authority','agentsam_plugin_oauth_grants'
    ),
    updated_at=unixepoch()
WHERE (secret_ref LIKE 'oauth:%' OR secret_ref='user_oauth_tokens')
  AND plugin_id IN (SELECT id FROM agentsam_plugins WHERE plugin_kind='oauth')
  AND NOT EXISTS (SELECT 1 FROM agentsam_plugin_oauth_grants_v2 g WHERE g.installation_id=i.id);

-- Cloudflare capability plugins share the single account-owned Cloudflare grant.
UPDATE agentsam_plugin_installations AS i
SET secret_ref=(
      SELECT 'plugin-oauth-grant:' || g.id
      FROM agentsam_plugin_oauth_grants_v2 g
      WHERE g.account_id=i.account_id
        AND g.provider_key='cloudflare'
        AND g.provider_account_id=json_extract(i.resource_scope_json,'$.account_identifier')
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
    SELECT 1 FROM agentsam_plugin_oauth_grants_v2 g
    WHERE g.account_id=i.account_id
      AND g.provider_key='cloudflare'
      AND g.provider_account_id=json_extract(i.resource_scope_json,'$.account_identifier')
  );

DROP TABLE agentsam_plugin_oauth_grants;
ALTER TABLE agentsam_plugin_oauth_grants_v2 RENAME TO agentsam_plugin_oauth_grants;
DROP TABLE _plugin_oauth_provider_backfill;

CREATE INDEX idx_agentsam_plugin_oauth_grants_account_plugin
  ON agentsam_plugin_oauth_grants(account_id,plugin_id,revoked_at,updated_at);
CREATE INDEX idx_agentsam_plugin_oauth_grants_provider_account
  ON agentsam_plugin_oauth_grants(account_id,provider_key,provider_account_id,revoked_at);

-- Gmail is a first-class OAuth plugin; the provider flow is declared in the catalog.
UPDATE agentsam_plugins
SET config_json=json_set(
  CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
  '$.oauth_permissions.default_scopes',
  json_array(
    'openid','email','profile',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.send'
  ),
  '$.oauth_permissions.required_scopes',
  json_array(
    'openid','email',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.send'
  ),
  '$.oauth_permissions.available_scopes',
  json_array(
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.send',
    'https://mail.google.com/'
  )
),
updated_at=unixepoch()
WHERE plugin_key='google-gmail' AND provider_key='google_gmail' AND plugin_kind='oauth';


-- Plugin definitions describe the same credential authority that the runtime uses.
UPDATE agentsam_plugins
SET config_json=json_remove(
      json_set(
        CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
        '$.token_source','agentsam_plugin_oauth_grants',
        '$.credential_authority','agentsam_plugin_oauth_grants'
      ),
      '$.oauth_connection_table'
    ),
    metadata_json=json_remove(
      json_set(
        CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
        '$.credential_authority','agentsam_plugin_oauth_grants'
      ),
      '$.oauth_connection_table'
    ),
    updated_at=unixepoch()
WHERE plugin_kind='oauth';
