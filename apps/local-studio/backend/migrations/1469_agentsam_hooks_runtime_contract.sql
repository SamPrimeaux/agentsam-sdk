-- agentsam-engine: d1
-- Align Local Studio's account-owned hook rows with the portable AgentSam Hooks runtime contract.
-- Account ownership and execution receipt columns are already established by migration 1461.

-- A failed preflight may leave its guard table behind; make retries safe.
DROP TABLE IF EXISTS _agentsam_hook_runtime_contract_guard;
CREATE TABLE _agentsam_hook_runtime_contract_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO _agentsam_hook_runtime_contract_guard(ok)
SELECT CASE WHEN EXISTS (
  SELECT 1 FROM agentsam_hook
  WHERE COALESCE(user_id, '') NOT IN ('system', 'sam') AND account_id IS NULL
) THEN 0 ELSE 1 END;
DROP TABLE _agentsam_hook_runtime_contract_guard;

ALTER TABLE agentsam_hook ADD COLUMN scope_type TEXT NOT NULL DEFAULT 'account'
  CHECK (scope_type IN ('global', 'account'));
ALTER TABLE agentsam_hook ADD COLUMN scope_ref TEXT;
ALTER TABLE agentsam_hook ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'stored'
  CHECK (source_kind IN ('stored', 'config', 'code', 'system'));
ALTER TABLE agentsam_hook ADD COLUMN handler_config_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(handler_config_json));
ALTER TABLE agentsam_hook ADD COLUMN match_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(match_json));
ALTER TABLE agentsam_hook ADD COLUMN failure_mode TEXT NOT NULL DEFAULT 'open'
  CHECK (failure_mode IN ('open', 'closed', 'error'));
ALTER TABLE agentsam_hook ADD COLUMN timeout_ms INTEGER NOT NULL DEFAULT 15000
  CHECK (timeout_ms BETWEEN 1000 AND 60000);
ALTER TABLE agentsam_hook ADD COLUMN description TEXT;
ALTER TABLE agentsam_hook ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(metadata_json));
ALTER TABLE agentsam_hook ADD COLUMN revision INTEGER NOT NULL DEFAULT 1
  CHECK (revision >= 1);
ALTER TABLE agentsam_hook ADD COLUMN created_at_unix INTEGER;
ALTER TABLE agentsam_hook ADD COLUMN updated_at_unix INTEGER;

ALTER TABLE agentsam_hook_execution ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'stored'
  CHECK (source_kind IN ('stored', 'config', 'code', 'system'));
ALTER TABLE agentsam_hook_execution ADD COLUMN decision TEXT
  CHECK (decision IS NULL OR decision IN ('allow', 'deny', 'ask'));
ALTER TABLE agentsam_hook_execution ADD COLUMN reason TEXT;

UPDATE agentsam_hook
SET scope_type = CASE WHEN user_id IN ('system', 'sam') THEN 'global' ELSE 'account' END,
    scope_ref = CASE WHEN user_id IN ('system', 'sam') THEN NULL ELSE account_id END,
    source_kind = CASE WHEN user_id IN ('system', 'sam') THEN 'system' ELSE 'stored' END,
    handler_config_json = CASE
      WHEN json_valid(handler_config) AND json_type(handler_config) = 'object' THEN handler_config ELSE '{}'
    END,
    metadata_json = CASE
      WHEN json_valid(metadata) AND json_type(metadata) = 'object' THEN metadata ELSE '{}'
    END,
    match_json = CASE
      WHEN json_valid(handler_config) AND json_type(handler_config, '$.filter') = 'object'
        THEN json_extract(handler_config, '$.filter') ELSE '{}'
    END,
    failure_mode = CASE
      WHEN json_valid(handler_config) AND json_extract(handler_config, '$.failure_mode') IN ('open', 'closed', 'error')
        THEN json_extract(handler_config, '$.failure_mode') ELSE 'open'
    END,
    timeout_ms = CASE
      WHEN json_valid(handler_config) AND json_type(handler_config, '$.timeout_ms') IN ('integer', 'real')
        THEN MIN(60000, MAX(1000, CAST(json_extract(handler_config, '$.timeout_ms') AS INTEGER)))
      ELSE 15000
    END,
    description = CASE
      WHEN json_valid(metadata) AND json_type(metadata, '$.description') = 'text'
        THEN NULLIF(SUBSTR(json_extract(metadata, '$.description'), 1, 500), '') ELSE NULL
    END,
    revision = COALESCE(revision, 1),
    created_at_unix = COALESCE(created_at_unix, CAST(STRFTIME('%s', created_at) AS INTEGER), unixepoch()),
    updated_at_unix = COALESCE(updated_at_unix, CAST(STRFTIME('%s', updated_at) AS INTEGER),
      CAST(STRFTIME('%s', created_at) AS INTEGER), unixepoch());

UPDATE agentsam_hook_execution AS e
SET source_kind = COALESCE(
  (SELECT h.source_kind FROM agentsam_hook h WHERE h.id = e.hook_id),
  CASE WHEN e.user_id IN ('system', 'sam') THEN 'system' ELSE 'stored' END
);

CREATE INDEX IF NOT EXISTS idx_agentsam_hook_account_scope_active_priority
  ON agentsam_hook(account_id, scope_type, is_active, priority, hook_key);
