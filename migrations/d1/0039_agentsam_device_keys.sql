-- Approved by Sam 2026-12-24. Ruling B: device key child table owned by device installation.
-- Private keys never leave the device; only public verification material here.
CREATE TABLE agentsam_device_keys (
  id TEXT PRIMARY KEY DEFAULT ('pdk_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL,
  public_key_jwk TEXT NOT NULL CHECK (json_valid(public_key_jwk)),
  thumbprint TEXT NOT NULL,  -- RFC 7638, recomputed server-side, never client-trusted
  key_alg TEXT NOT NULL DEFAULT 'ES256' CHECK (key_alg IN ('ES256')),
  storage_class TEXT NOT NULL DEFAULT 'secure_enclave'
    CHECK (storage_class IN ('secure_enclave','keychain','file')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','active','retiring','revoked','compromised')),
  label TEXT,
  -- proof of possession: bounded single-use challenge, hash only at rest.
  -- Server binds challenge to account+installation+key+audience in the hashed
  -- payload; activation is a conditional UPDATE clearing the hash (single use).
  pop_challenge_hash TEXT,
  pop_challenge_expires_at INTEGER,
  pop_verified_at INTEGER,
  enrolled_at INTEGER NOT NULL DEFAULT (unixepoch()),
  activated_at INTEGER,
  retire_after INTEGER,  -- server policy: activated_at + 900s overlap at rotation
  revoked_at INTEGER,
  last_used_at INTEGER,
  rotated_from_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  UNIQUE (account_id, installation_id, thumbprint),
  UNIQUE (account_id, id),
  UNIQUE (account_id, installation_id, id),
  FOREIGN KEY (account_id, installation_id)
    REFERENCES agentsam_plugin_installations(account_id, id) ON DELETE CASCADE,
  -- rotated_from must be a key of the SAME device installation + account
  FOREIGN KEY (account_id, installation_id, rotated_from_id)
    REFERENCES agentsam_device_keys(account_id, installation_id, id)
    ON DELETE SET NULL,
  CHECK (status <> 'retiring' OR retire_after IS NOT NULL),
  CHECK (status NOT IN ('revoked','compromised') OR revoked_at IS NOT NULL),
  CHECK (status <> 'active' OR (pop_verified_at IS NOT NULL AND activated_at IS NOT NULL))
);
CREATE UNIQUE INDEX idx_device_keys_one_active
  ON agentsam_device_keys(installation_id) WHERE status = 'active';
CREATE UNIQUE INDEX idx_device_keys_one_retiring
  ON agentsam_device_keys(installation_id) WHERE status = 'retiring';
CREATE INDEX idx_device_keys_installation_status
  ON agentsam_device_keys(account_id, installation_id, status);
CREATE INDEX idx_device_keys_thumbprint
  ON agentsam_device_keys(thumbprint);
