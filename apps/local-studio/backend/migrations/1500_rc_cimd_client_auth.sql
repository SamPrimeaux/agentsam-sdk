-- agentsam-engine: d1
-- Expand the existing OAuth client method constraint without recreating its table,
-- IDs, foreign keys or indexes. Existing registrations retain their exact methods.
ALTER TABLE oauth_clients RENAME COLUMN token_endpoint_auth_method TO token_endpoint_auth_method_old;
ALTER TABLE oauth_clients ADD COLUMN token_endpoint_auth_method TEXT NOT NULL DEFAULT 'client_secret_basic'
  CHECK(token_endpoint_auth_method IN ('client_secret_basic','client_secret_post','none','private_key_jwt'));
UPDATE oauth_clients SET token_endpoint_auth_method=token_endpoint_auth_method_old;
ALTER TABLE oauth_clients DROP COLUMN token_endpoint_auth_method_old;
ALTER TABLE oauth_clients ADD COLUMN cimd_auth_metadata_json TEXT;
