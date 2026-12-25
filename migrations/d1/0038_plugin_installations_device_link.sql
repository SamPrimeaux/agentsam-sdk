-- Approved by Sam 2026-12-24. Ruling A.
-- Ruling A: per-device plugin installations with enforced composite FK
-- installation -> terminal_instance. Rebuild pattern follows migrations/d1/0022:
-- D1 rejects DROP of a parent table without cascade side effects, so dependent
-- rows are stashed first and restored after the rebuild.
-- PREFLIGHT (must run first, see proposal.md): PRAGMA table_info diff vs the
-- column list below; classification review of instance_key values;
-- foreign_key_check + row counts. If prod has columns not listed here, STOP
-- and regenerate this file -- never drop unknown columns silently.
PRAGMA defer_foreign_keys = on;

-- Stash dependents that cascade / set-null when installations drops.
CREATE TABLE _mig_bk_grants AS SELECT * FROM agentsam_plugin_oauth_grants;
CREATE TABLE _mig_bk_templates AS
  SELECT id, payload_storage_installation_id, preview_storage_installation_id
  FROM studio_templates
  WHERE payload_storage_installation_id IS NOT NULL
     OR preview_storage_installation_id IS NOT NULL;
CREATE TABLE _mig_bk_installations AS SELECT * FROM agentsam_plugin_installations;

CREATE TABLE agentsam_plugin_installations_next (
  id TEXT PRIMARY KEY DEFAULT ('pinst_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL REFERENCES agentsam_plugins(id) ON DELETE CASCADE,
  instance_key TEXT NOT NULL DEFAULT 'default',
  -- NEW: installation kind + enforced device link
  installation_kind TEXT NOT NULL DEFAULT 'catalog'
    CHECK (installation_kind IN ('catalog','device','provider_account')),
  terminal_instance_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  setup_status TEXT NOT NULL DEFAULT 'unconfigured'
    CHECK (setup_status IN ('unconfigured','configured','connected','disabled')),
  secret_ref TEXT,
  resource_scope_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(resource_scope_json)),
  config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  health_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (health_status IN ('unknown','healthy','degraded','unhealthy','unreachable','auth_error','disabled')),
  last_health_at INTEGER,
  last_healthy_at INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  avg_latency_ms REAL,
  last_error_code TEXT,
  last_error_message TEXT,
  composer_visible INTEGER NOT NULL DEFAULT 1 CHECK (composer_visible IN (0,1)),
  settings_visible INTEGER NOT NULL DEFAULT 1 CHECK (settings_visible IN (0,1)),
  UNIQUE (account_id, plugin_id, instance_key),
  UNIQUE (account_id, id),
  CHECK (installation_kind <> 'device' OR terminal_instance_id IS NOT NULL),
  CHECK (installation_kind = 'device' OR terminal_instance_id IS NULL),
  -- device instance_key is deterministic and hostname-free: rename-proof
  CHECK (installation_kind <> 'device'
         OR instance_key = 'device:' || terminal_instance_id),
  FOREIGN KEY (account_id, terminal_instance_id)
    REFERENCES terminal_instances(account_id, id) ON DELETE RESTRICT
);

INSERT INTO agentsam_plugin_installations_next
  (id, account_id, plugin_id, instance_key, installation_kind, terminal_instance_id,
   enabled, setup_status, secret_ref, resource_scope_json, config_json,
   created_at, updated_at, health_status, last_health_at, last_healthy_at,
   consecutive_failures, avg_latency_ms, last_error_code, last_error_message,
   composer_visible, settings_visible)
SELECT id, account_id, plugin_id, instance_key,
       CASE WHEN instance_key IN ('catalog-v1','default') THEN 'catalog'
            ELSE 'provider_account' END,
       NULL,
       enabled, setup_status, secret_ref, resource_scope_json, config_json,
       created_at, updated_at, health_status, last_health_at, last_healthy_at,
       consecutive_failures, avg_latency_ms, last_error_code, last_error_message,
       composer_visible, settings_visible
FROM _mig_bk_installations;

DROP TABLE agentsam_plugin_installations;
ALTER TABLE agentsam_plugin_installations_next RENAME TO agentsam_plugin_installations;

-- Restore dependents (grants cascaded on drop; template refs were set NULL)
-- OR IGNORE: if FK cascade did not fire (engine/session dependent), rows already exist
INSERT OR IGNORE INTO agentsam_plugin_oauth_grants SELECT * FROM _mig_bk_grants;
UPDATE studio_templates SET
  payload_storage_installation_id =
    (SELECT b.payload_storage_installation_id FROM _mig_bk_templates b WHERE b.id = studio_templates.id),
  preview_storage_installation_id =
    (SELECT b.preview_storage_installation_id FROM _mig_bk_templates b WHERE b.id = studio_templates.id)
WHERE id IN (SELECT id FROM _mig_bk_templates);

CREATE INDEX idx_agentsam_plugin_installations_account
  ON agentsam_plugin_installations(account_id, enabled);
-- one device installation per (account, plugin, instance)
CREATE UNIQUE INDEX idx_pinst_one_device_install_per_instance
  ON agentsam_plugin_installations(account_id, plugin_id, terminal_instance_id)
  WHERE installation_kind = 'device';
CREATE INDEX idx_pinst_terminal_instance
  ON agentsam_plugin_installations(account_id, terminal_instance_id)
  WHERE terminal_instance_id IS NOT NULL;

DROP TABLE _mig_bk_templates;
DROP TABLE _mig_bk_grants;
DROP TABLE _mig_bk_installations;
