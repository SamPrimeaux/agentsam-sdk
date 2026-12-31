-- agentsam-engine: d1
-- SSO trust policy for account-owned OAuth registrations. Credential material stays in user_secrets.
-- Legacy OAuth rows are not implicitly trusted. Domain verification precedes enabling sign-in.
CREATE TABLE IF NOT EXISTS identity_sso_trust (
  provider_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  issuer TEXT NOT NULL,
  challenge TEXT NOT NULL,
  verified_at INTEGER,
  jwks_uri TEXT,
  public_client INTEGER NOT NULL DEFAULT 0 CHECK (public_client IN (0,1)),
  token_auth_method TEXT CHECK (token_auth_method IN ('client_secret_post', 'client_secret_basic', 'none')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS identity_sso_trust_account ON identity_sso_trust(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS identity_sso_trust_verified_domain ON identity_sso_trust(domain) WHERE verified_at IS NOT NULL;

INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES ('identity_sso','Workspace SSO','other','{"credential_storage":"user_secrets","credential_kind":"oidc_client_secret"}',unixepoch())
ON CONFLICT(service_name) DO NOTHING;
