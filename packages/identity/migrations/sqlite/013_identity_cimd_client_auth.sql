-- Cache verified CIMD authentication metadata in the existing client registry.
ALTER TABLE identity_oauth_clients ADD COLUMN cimd_auth_metadata_json TEXT;
