-- Approved by Sam 2026-12-24. Ruling C + compromised-key provenance.
-- Rebuild (not ALTER) because composite FK (account_id, issued_by_device_key_id)
-- cannot be added by ALTER TABLE in SQLite/D1. Preserves every existing row/ID.
PRAGMA defer_foreign_keys = on;
CREATE TABLE _mig_bk_credentials AS SELECT * FROM terminal_connection_credentials;

CREATE TABLE terminal_connection_credentials_next (
  id TEXT PRIMARY KEY DEFAULT ('tcc_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at_unix INTEGER,
  last_used_at_unix INTEGER,
  rotated_from_id TEXT REFERENCES terminal_connection_credentials_next(id) ON DELETE SET NULL,
  revoked_at_unix INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  -- NEW: persisted scopes at issuance. NULL = legacy unscoped -> restricted
  -- (heartbeat/report only), NEVER unrestricted. '[]' = authenticate-only.
  scopes_json TEXT CHECK (scopes_json IS NULL OR json_valid(scopes_json)),
  -- NEW: issuance provenance. NULL = not device-key-issued (legacy / other lane).
  issued_by_device_key_id TEXT,
  UNIQUE(account_id, id),
  FOREIGN KEY(account_id, connection_id)
    REFERENCES terminal_connections(account_id, id) ON DELETE CASCADE,
  FOREIGN KEY(account_id, issued_by_device_key_id)
    REFERENCES agentsam_device_keys(account_id, id) ON DELETE SET NULL
);

INSERT INTO terminal_connection_credentials_next
  (id, account_id, connection_id, credential_hash, prefix, created_at_unix,
   expires_at_unix, last_used_at_unix, rotated_from_id, revoked_at_unix, metadata_json,
   scopes_json, issued_by_device_key_id)
SELECT id, account_id, connection_id, credential_hash, prefix, created_at_unix,
       expires_at_unix, last_used_at_unix, rotated_from_id, revoked_at_unix, metadata_json,
       NULL, NULL
FROM _mig_bk_credentials;

DROP TABLE terminal_connection_credentials;
ALTER TABLE terminal_connection_credentials_next RENAME TO terminal_connection_credentials;

CREATE INDEX idx_tcc_connection_live
  ON terminal_connection_credentials(account_id, connection_id)
  WHERE revoked_at_unix IS NULL;
CREATE INDEX idx_tcc_issued_by_key_live
  ON terminal_connection_credentials(issued_by_device_key_id)
  WHERE issued_by_device_key_id IS NOT NULL AND revoked_at_unix IS NULL;

CREATE INDEX terminal_connection_credentials_account_connection_idx
  ON terminal_connection_credentials(account_id,connection_id,revoked_at_unix,expires_at_unix);

DROP TABLE _mig_bk_credentials;
