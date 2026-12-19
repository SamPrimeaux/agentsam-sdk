-- agentsam-engine: d1
-- Issuer signing keyrings live in user_secrets (single credential store), owned by the
-- host's configured registrant account. env_secrets is no longer read or written by code.
INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES ('agentsam-identity-issuer','AgentSam Identity Issuer','other','{"credential_storage":"user_secrets","internal":true}',unixepoch())
ON CONFLICT(service_name) DO NOTHING;
