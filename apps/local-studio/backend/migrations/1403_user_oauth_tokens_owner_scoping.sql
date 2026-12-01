-- agentsam-engine: d1
-- Separate first-party OAuth grants in the shared business DB.
-- Legacy rows from the original IAM token store remain inneranimalmedia-owned;
-- historical AgentSam Work rows are adopted by Local Studio without changing secrets.
CREATE TABLE user_oauth_tokens_owner_v2 (
  account_id TEXT NOT NULL,
  oauth_owner TEXT NOT NULL DEFAULT 'inneranimalmedia',
  oauth_client_id TEXT NOT NULL DEFAULT 'legacy-inneranimalmedia',
  provider TEXT NOT NULL,
  account_identifier TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  access_token_encrypted TEXT,
  refresh_token_encrypted TEXT,
  scopes TEXT,
  metadata_json TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  revoked_at INTEGER,
  last_refresh_at INTEGER,
  last_refresh_error_code TEXT,
  refresh_failure_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, oauth_owner, provider, account_identifier)
);

WITH source_rows AS (
  SELECT *,
    CASE
      WHEN json_valid(metadata_json) AND NULLIF(json_extract(metadata_json, '$.oauth_owner'), '') IS NOT NULL
        THEN json_extract(metadata_json, '$.oauth_owner')
      WHEN json_valid(metadata_json) AND json_extract(metadata_json, '$.product') = 'agentsam-work'
        THEN 'local-studio'
      ELSE 'inneranimalmedia'
    END AS resolved_oauth_owner
  FROM user_oauth_tokens
), resolved_rows AS (
  SELECT *,
    CASE
      WHEN json_valid(metadata_json) AND NULLIF(json_extract(metadata_json, '$.oauth_client_id'), '') IS NOT NULL
        THEN json_extract(metadata_json, '$.oauth_client_id')
      WHEN json_valid(metadata_json) AND NULLIF(json_extract(metadata_json, '$.connected_via_client_id'), '') IS NOT NULL
        THEN json_extract(metadata_json, '$.connected_via_client_id')
      WHEN resolved_oauth_owner = 'local-studio' THEN 'legacy-local-studio'
      ELSE 'legacy-inneranimalmedia'
    END AS resolved_oauth_client_id
  FROM source_rows
)
INSERT INTO user_oauth_tokens_owner_v2 (
  account_id, oauth_owner, oauth_client_id, provider, account_identifier,
  expires_at, created_at, updated_at, access_token_encrypted, refresh_token_encrypted,
  scopes, metadata_json, is_active, revoked_at, last_refresh_at,
  last_refresh_error_code, refresh_failure_count
)
SELECT
  account_id, resolved_oauth_owner, resolved_oauth_client_id, provider, account_identifier,
  expires_at, created_at, updated_at, access_token_encrypted, refresh_token_encrypted,
  scopes,
  CASE
    WHEN json_valid(metadata_json) THEN json_set(
      metadata_json,
      '$.oauth_owner', resolved_oauth_owner,
      '$.oauth_client_id', resolved_oauth_client_id,
      '$.product', CASE WHEN resolved_oauth_owner = 'local-studio' THEN 'local-studio' ELSE json_extract(metadata_json, '$.product') END
    )
    ELSE json_object(
      'legacy_raw', metadata_json,
      'oauth_owner', resolved_oauth_owner,
      'oauth_client_id', resolved_oauth_client_id,
      'product', CASE WHEN resolved_oauth_owner = 'local-studio' THEN 'local-studio' ELSE NULL END
    )
  END,
  is_active, revoked_at, last_refresh_at, last_refresh_error_code, refresh_failure_count
FROM resolved_rows;

DROP TABLE user_oauth_tokens;
ALTER TABLE user_oauth_tokens_owner_v2 RENAME TO user_oauth_tokens;

CREATE INDEX idx_user_oauth_tokens_account_provider
  ON user_oauth_tokens(account_id, oauth_owner, provider);
CREATE INDEX idx_user_oauth_tokens_active_lookup
  ON user_oauth_tokens(account_id, oauth_owner, provider, account_identifier, updated_at DESC)
  WHERE is_active = 1 AND revoked_at IS NULL;
