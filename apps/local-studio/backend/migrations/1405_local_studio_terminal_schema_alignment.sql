-- agentsam-engine: d1
-- 1405: Make the Local Studio terminal and privileged-target schema reproducible.
-- The live D1 tables predate checked-in migrations. Keep their public column
-- contract, but enforce account ownership at the database boundary.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agentsam_service_registry (
  service_name TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS terminal_instances (
  id TEXT PRIMARY KEY DEFAULT ('tinst_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  substrate TEXT NOT NULL,
  provider_product TEXT,
  lifecycle TEXT NOT NULL DEFAULT 'persistent' CHECK(lifecycle IN ('persistent','ephemeral')),
  provider_connection_id TEXT REFERENCES cloud_provider_connections(id) ON DELETE SET NULL,
  provider_resource_id TEXT,
  provider_location TEXT,
  hostname TEXT,
  platform TEXT,
  arch TEXT,
  hw_model TEXT,
  default_shell TEXT,
  default_cwd TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'provisioning' CHECK(status IN (
    'provisioning','ready','offline','stopped','failed','deleting'
  )),
  expires_at INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER,
  UNIQUE(account_id, id)
);

CREATE TABLE IF NOT EXISTS terminal_connections (
  id TEXT PRIMARY KEY DEFAULT ('conn_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'agentsam.runtime.v1',
  runtime_adapter TEXT NOT NULL,
  transport TEXT NOT NULL,
  endpoint_url TEXT,
  endpoint_ref TEXT,
  auth_mode TEXT NOT NULL CHECK(auth_mode IN (
    'connection_token','platform_bridge','bridge_key','service_binding'
  )),
  credential_ref TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  priority INTEGER NOT NULL DEFAULT 50,
  health_status TEXT NOT NULL DEFAULT 'unknown' CHECK(health_status IN (
    'unknown','healthy','degraded','unreachable'
  )),
  health_checked_at INTEGER,
  health_error TEXT,
  cloudflare_account_id TEXT,
  cloudflare_tunnel_id TEXT,
  dns_zone_id TEXT,
  dns_record_id TEXT,
  access_application_id TEXT,
  access_service_token_id TEXT,
  access_credential_ref TEXT,
  route_hostname TEXT,
  origin_service TEXT,
  provider_metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id, instance_id, id),
  FOREIGN KEY(account_id, instance_id)
    REFERENCES terminal_instances(account_id, id)
    ON DELETE CASCADE,
  CHECK (transport <> 'direct_https' OR endpoint_url IS NOT NULL),
  CHECK (transport <> 'direct_wss' OR endpoint_url IS NOT NULL)
);

-- A credential must belong to the same account as its connection.
-- The existing connection PK alone did not enforce this relationship.
CREATE UNIQUE INDEX IF NOT EXISTS terminal_connections_account_id_id_uq
  ON terminal_connections(account_id, id);

CREATE TABLE IF NOT EXISTS terminal_connection_credentials (
  id TEXT PRIMARY KEY DEFAULT ('tcc_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at_unix INTEGER,
  last_used_at_unix INTEGER,
  rotated_from_id TEXT REFERENCES terminal_connection_credentials(id) ON DELETE SET NULL,
  revoked_at_unix INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS terminal_enrollment_tokens (
  id TEXT PRIMARY KEY DEFAULT ('tenr_' || lower(hex(randomblob(8)))),
  token_hash TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  created_by_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY(account_id,instance_id,connection_id)
    REFERENCES terminal_connections(account_id,instance_id,id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS agentsam_privileged_targets (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL UNIQUE REFERENCES terminal_connections(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  target_type TEXT NOT NULL,
  privilege_mode TEXT NOT NULL DEFAULT 'scoped_sudo',
  allowed_commands TEXT,
  sudoers_user TEXT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  notes TEXT
);

-- Upgrade existing credentials in place. No credential material is exposed:
-- only the already-hashed credential_hash and its metadata are copied.
DROP TABLE IF EXISTS terminal_connection_credentials_next;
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
  UNIQUE(account_id, id),
  FOREIGN KEY(account_id, connection_id)
    REFERENCES terminal_connections(account_id, id)
    ON DELETE CASCADE
);

INSERT INTO terminal_connection_credentials_next (
  id,account_id,connection_id,credential_hash,prefix,created_at_unix,
  expires_at_unix,last_used_at_unix,rotated_from_id,revoked_at_unix,metadata_json
)
SELECT
  id,account_id,connection_id,credential_hash,prefix,created_at_unix,
  expires_at_unix,last_used_at_unix,rotated_from_id,revoked_at_unix,metadata_json
FROM terminal_connection_credentials
ORDER BY created_at_unix,id;

DROP TABLE terminal_connection_credentials;
ALTER TABLE terminal_connection_credentials_next RENAME TO terminal_connection_credentials;

-- Rebuild the privileged-target registry so workspace and tenant references
-- cannot silently become dangling. Existing valid rows are preserved.
DROP TABLE IF EXISTS agentsam_privileged_targets_next;
CREATE TABLE agentsam_privileged_targets_next (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL UNIQUE REFERENCES terminal_connections(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  target_type TEXT NOT NULL,
  privilege_mode TEXT NOT NULL DEFAULT 'scoped_sudo',
  allowed_commands TEXT,
  sudoers_user TEXT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  notes TEXT
);

INSERT INTO agentsam_privileged_targets_next (
  id,target_id,display_name,target_type,privilege_mode,allowed_commands,
  sudoers_user,workspace_id,tenant_id,enabled,created_at,notes
)
SELECT
  id,target_id,display_name,target_type,privilege_mode,allowed_commands,
  sudoers_user,workspace_id,tenant_id,enabled,created_at,notes
FROM agentsam_privileged_targets;

DROP TABLE agentsam_privileged_targets;
ALTER TABLE agentsam_privileged_targets_next RENAME TO agentsam_privileged_targets;

UPDATE agentsam_service_registry
SET updated_at = unixepoch()
WHERE updated_at = 0;

CREATE INDEX IF NOT EXISTS terminal_instances_account_status_idx
  ON terminal_instances(account_id,status,last_seen_at);
CREATE INDEX IF NOT EXISTS terminal_connections_account_active_idx
  ON terminal_connections(account_id,is_active,is_default,priority);
CREATE UNIQUE INDEX IF NOT EXISTS terminal_connections_one_active_default_per_instance_uq
  ON terminal_connections(account_id,instance_id)
  WHERE is_default=1 AND is_active=1;
CREATE INDEX IF NOT EXISTS terminal_connection_credentials_account_connection_idx
  ON terminal_connection_credentials(account_id,connection_id,revoked_at_unix,expires_at_unix);
CREATE INDEX IF NOT EXISTS terminal_enrollment_tokens_account_connection_idx
  ON terminal_enrollment_tokens(account_id,connection_id,consumed_at,expires_at);
CREATE INDEX IF NOT EXISTS agentsam_privileged_targets_tenant_workspace_idx
  ON agentsam_privileged_targets(tenant_id,workspace_id,enabled);

-- JSON fields remain valid even on older tables whose original DDL omitted CHECKs.
CREATE TRIGGER IF NOT EXISTS agentsam_service_registry_json_insert
BEFORE INSERT ON agentsam_service_registry
WHEN NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'agentsam_service_registry_metadata_json_invalid'); END;

CREATE TRIGGER IF NOT EXISTS agentsam_service_registry_json_update
BEFORE UPDATE OF metadata_json ON agentsam_service_registry
WHEN NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'agentsam_service_registry_metadata_json_invalid'); END;

CREATE TRIGGER IF NOT EXISTS agentsam_service_registry_updated_at_insert
AFTER INSERT ON agentsam_service_registry
WHEN NEW.updated_at = 0
BEGIN
  UPDATE agentsam_service_registry SET updated_at=unixepoch()
  WHERE service_name=NEW.service_name;
END;

CREATE TRIGGER IF NOT EXISTS agentsam_service_registry_updated_at_update
AFTER UPDATE ON agentsam_service_registry
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE agentsam_service_registry SET updated_at=MAX(unixepoch(),OLD.updated_at+1)
  WHERE service_name=NEW.service_name;
END;

CREATE TRIGGER IF NOT EXISTS terminal_instances_json_insert
BEFORE INSERT ON terminal_instances
WHEN NOT json_valid(NEW.capabilities_json) OR NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_instances_json_invalid'); END;

CREATE TRIGGER IF NOT EXISTS terminal_instances_json_update
BEFORE UPDATE OF capabilities_json,metadata_json ON terminal_instances
WHEN NOT json_valid(NEW.capabilities_json) OR NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_instances_json_invalid'); END;

CREATE TRIGGER IF NOT EXISTS terminal_instances_provider_owner_insert
BEFORE INSERT ON terminal_instances
WHEN NEW.provider_connection_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM cloud_provider_connections p
  WHERE p.id=NEW.provider_connection_id
    AND p.ownership_mode='customer_managed'
    AND p.owner_account_id<>NEW.account_id
)
BEGIN SELECT RAISE(ABORT,'terminal_instance_provider_connection_account_mismatch'); END;

CREATE TRIGGER IF NOT EXISTS terminal_instances_provider_owner_update
BEFORE UPDATE OF account_id,provider_connection_id ON terminal_instances
WHEN NEW.provider_connection_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM cloud_provider_connections p
  WHERE p.id=NEW.provider_connection_id
    AND p.ownership_mode='customer_managed'
    AND p.owner_account_id<>NEW.account_id
)
BEGIN SELECT RAISE(ABORT,'terminal_instance_provider_connection_account_mismatch'); END;

CREATE TRIGGER IF NOT EXISTS terminal_instances_updated_at
AFTER UPDATE ON terminal_instances
WHEN NEW.updated_at=OLD.updated_at
BEGIN
  UPDATE terminal_instances SET updated_at=MAX(unixepoch(),OLD.updated_at+1) WHERE id=NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS terminal_connections_json_insert
BEFORE INSERT ON terminal_connections
WHEN NOT json_valid(NEW.provider_metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_connections_provider_metadata_json_invalid'); END;

CREATE TRIGGER IF NOT EXISTS terminal_connections_json_update
BEFORE UPDATE OF provider_metadata_json ON terminal_connections
WHEN NOT json_valid(NEW.provider_metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_connections_provider_metadata_json_invalid'); END;

CREATE TRIGGER IF NOT EXISTS terminal_connections_updated_at
AFTER UPDATE ON terminal_connections
WHEN NEW.updated_at=OLD.updated_at
BEGIN
  UPDATE terminal_connections SET updated_at=MAX(unixepoch(),OLD.updated_at+1) WHERE id=NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS terminal_connection_credentials_rotation_owner_insert
BEFORE INSERT ON terminal_connection_credentials
WHEN NEW.rotated_from_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM terminal_connection_credentials previous
  WHERE previous.id=NEW.rotated_from_id
    AND previous.account_id=NEW.account_id
    AND previous.connection_id=NEW.connection_id
)
BEGIN SELECT RAISE(ABORT,'terminal_credential_rotation_scope_mismatch'); END;

CREATE TRIGGER IF NOT EXISTS terminal_connection_credentials_rotation_owner_update
BEFORE UPDATE OF account_id,connection_id,rotated_from_id ON terminal_connection_credentials
WHEN NEW.rotated_from_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM terminal_connection_credentials previous
  WHERE previous.id=NEW.rotated_from_id
    AND previous.account_id=NEW.account_id
    AND previous.connection_id=NEW.connection_id
)
BEGIN SELECT RAISE(ABORT,'terminal_credential_rotation_scope_mismatch'); END;

CREATE TRIGGER IF NOT EXISTS agentsam_privileged_targets_workspace_tenant_insert
BEFORE INSERT ON agentsam_privileged_targets
WHEN NOT EXISTS (
  SELECT 1 FROM workspaces w
  WHERE w.id=NEW.workspace_id
    AND COALESCE(NULLIF(w.tenant_id,''),NULLIF(w.owner_tenant_id,''),NULLIF(w.default_tenant_id,''))=NEW.tenant_id
)
BEGIN SELECT RAISE(ABORT,'privileged_target_workspace_tenant_mismatch'); END;

CREATE TRIGGER IF NOT EXISTS agentsam_privileged_targets_workspace_tenant_update
BEFORE UPDATE OF workspace_id,tenant_id ON agentsam_privileged_targets
WHEN NOT EXISTS (
  SELECT 1 FROM workspaces w
  WHERE w.id=NEW.workspace_id
    AND COALESCE(NULLIF(w.tenant_id,''),NULLIF(w.owner_tenant_id,''),NULLIF(w.default_tenant_id,''))=NEW.tenant_id
)
BEGIN SELECT RAISE(ABORT,'privileged_target_workspace_tenant_mismatch'); END;

CREATE TRIGGER IF NOT EXISTS terminal_enrollment_tokens_json_insert
BEFORE INSERT ON terminal_enrollment_tokens
WHEN NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_enrollment_tokens_metadata_json_invalid'); END;

CREATE TRIGGER IF NOT EXISTS terminal_enrollment_tokens_json_update
BEFORE UPDATE OF metadata_json ON terminal_enrollment_tokens
WHEN NOT json_valid(NEW.metadata_json)
BEGIN SELECT RAISE(ABORT,'terminal_enrollment_tokens_metadata_json_invalid'); END;
