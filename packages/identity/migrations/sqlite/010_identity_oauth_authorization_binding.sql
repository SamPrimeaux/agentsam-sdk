-- identity.oauth-server 010 — bind authorization state to an account and a protected resource.
--
-- Distinct concepts, each stored once where it belongs:
--   registration method  -> the registered CLIENT (static | dcr | cimd). For CIMD the
--                           public client_id IS the metadata document URL, so no second URL column.
--   authenticated actor  -> user_id (existing)
--   authorized account   -> account_id (new; accounts is required by the oauth-server pack)
--   protected resource   -> resource_id -> identity_oauth_resources (new)
--   OIDC context         -> nonce / auth_time on the authorization code only
--
-- Additive. Rows that predate this migration keep NULL account_id/resource_id and are
-- never backfilled here: no account relationship or audience is manufactured. The
-- authorization service must refuse to redeem, refresh or verify a row whose
-- account_id or resource_id is NULL, and must set both on every new row.
-- (No triggers: this file must run through D1 statement-by-statement execution.)

ALTER TABLE identity_oauth_clients ADD COLUMN registration_method TEXT NOT NULL DEFAULT 'static'
  CHECK (registration_method IN ('static','dcr','cimd'));
ALTER TABLE identity_oauth_clients ADD COLUMN registered_scope TEXT;
ALTER TABLE identity_oauth_clients ADD COLUMN metadata_expires_at INTEGER;

ALTER TABLE identity_oauth_authorization_codes ADD COLUMN account_id TEXT REFERENCES accounts(id);
ALTER TABLE identity_oauth_authorization_codes ADD COLUMN resource_id TEXT REFERENCES identity_oauth_resources(id);
ALTER TABLE identity_oauth_authorization_codes ADD COLUMN nonce TEXT;
ALTER TABLE identity_oauth_authorization_codes ADD COLUMN auth_time INTEGER;

ALTER TABLE identity_oauth_access_tokens ADD COLUMN account_id TEXT REFERENCES accounts(id);
ALTER TABLE identity_oauth_access_tokens ADD COLUMN resource_id TEXT REFERENCES identity_oauth_resources(id);

ALTER TABLE identity_oauth_refresh_tokens ADD COLUMN account_id TEXT REFERENCES accounts(id);
ALTER TABLE identity_oauth_refresh_tokens ADD COLUMN resource_id TEXT REFERENCES identity_oauth_resources(id);

ALTER TABLE identity_oauth_grants ADD COLUMN account_id TEXT REFERENCES accounts(id);
ALTER TABLE identity_oauth_grants ADD COLUMN resource_id TEXT REFERENCES identity_oauth_resources(id);

CREATE INDEX IF NOT EXISTS idx_identity_oauth_clients_method
  ON identity_oauth_clients(registration_method);
CREATE INDEX IF NOT EXISTS idx_identity_oauth_access_tokens_account
  ON identity_oauth_access_tokens(account_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_identity_oauth_access_tokens_resource
  ON identity_oauth_access_tokens(resource_id);
CREATE INDEX IF NOT EXISTS idx_identity_oauth_refresh_tokens_account
  ON identity_oauth_refresh_tokens(account_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_identity_oauth_grants_account_client
  ON identity_oauth_grants(account_id, client_id);

UPDATE identity_schema_meta SET value = '2' WHERE key = 'pack_oauth_server';
