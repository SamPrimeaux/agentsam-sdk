-- agentsam-engine: d1
-- Delegated agent credential issuance extends the existing credential registry;
-- it is not a second registry. A human-minted service credential (brk_) with
-- delegation_max_ttl_seconds set is a delegation root: its scopes are the
-- permission ceiling and it may request short-lived child credentials. A child
-- is an ordinary brk_ row whose parent_credential_id names its root, so every
-- existing consumer, revocation and listing path already understands it.

-- Writer: issueDelegatedCredential / renewDelegatedCredential. NULL on every
-- credential a human minted directly. Children are one level deep: a child is
-- never itself a delegation root.
ALTER TABLE agentsam_api_credentials
  ADD COLUMN parent_credential_id TEXT REFERENCES agentsam_api_credentials(id);

-- Writer: mintStudioCredential when the account owner authorizes an agent
-- identity to request credentials. NULL = the credential may not delegate.
-- Upper bound, in seconds, on the lifetime of any credential issued from it.
ALTER TABLE agentsam_api_credentials
  ADD COLUMN delegation_max_ttl_seconds INTEGER
  CHECK (delegation_max_ttl_seconds IS NULL OR delegation_max_ttl_seconds BETWEEN 60 AND 86400);

CREATE INDEX IF NOT EXISTS idx_agentsam_api_credentials_parent
  ON agentsam_api_credentials(parent_credential_id, revoked_at_unix)
  WHERE parent_credential_id IS NOT NULL;
