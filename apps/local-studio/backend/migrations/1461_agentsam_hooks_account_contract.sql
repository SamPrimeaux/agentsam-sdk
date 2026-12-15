-- agentsam-engine: d1
-- Account-owned Local Studio hook records and portable execution receipts.
-- user_id remains creator/audit metadata only. Runtime access uses account_id.
-- Provider identifies the source adapter, not ownership. Reserved platform actors
-- system and legacy sam remain platform-owned; all other actors must map.
-- Validate every customer hook can be mapped before changing the schema. A failed
-- preflight leaves no partial account_id/receipt columns behind; a retry first
-- removes the guard table left by the failed statement.
DROP TABLE IF EXISTS _agentsam_hook_account_backfill_guard;
CREATE TABLE _agentsam_hook_account_backfill_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO _agentsam_hook_account_backfill_guard(ok)
SELECT CASE WHEN EXISTS (
  SELECT 1 FROM agentsam_hook h
  WHERE COALESCE(h.user_id, '') NOT IN ('system', 'sam')
    AND NOT EXISTS (
      SELECT 1
      FROM auth_users u
      JOIN accounts a
        ON a.id = COALESCE(u.default_account_id, u.id)
       AND a.status = 'active'
      LEFT JOIN account_memberships m
        ON m.account_id = a.id
       AND m.user_id = u.id
       AND m.status = 'active'
      WHERE u.id = h.user_id
        AND (m.user_id IS NOT NULL OR a.id = u.id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM accounts a
      WHERE a.user_id = h.user_id AND a.status = 'active'
      GROUP BY a.user_id HAVING COUNT(*) = 1
    )
) THEN 0 ELSE 1 END;
DROP TABLE _agentsam_hook_account_backfill_guard;

ALTER TABLE agentsam_hook
  ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE;

ALTER TABLE agentsam_hook_execution
  ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE;

-- Resolve a legacy principal through the same selected-account rule used by
-- Local Studio sessionAccount(). A current account membership is required.
UPDATE agentsam_hook
SET account_id = (
  SELECT a.id
  FROM auth_users u
  JOIN accounts a
    ON a.id = COALESCE(u.default_account_id, u.id)
   AND a.status = 'active'
  LEFT JOIN account_memberships m
    ON m.account_id = a.id
   AND m.user_id = u.id
   AND m.status = 'active'
  WHERE u.id = agentsam_hook.user_id
    AND (m.user_id IS NOT NULL OR a.id = u.id)
  LIMIT 1
)
WHERE account_id IS NULL
  AND COALESCE(user_id, '') NOT IN ('system', 'sam')
  AND EXISTS (
    SELECT 1
    FROM auth_users u
    JOIN accounts a
      ON a.id = COALESCE(u.default_account_id, u.id)
     AND a.status = 'active'
    LEFT JOIN account_memberships m
      ON m.account_id = a.id
     AND m.user_id = u.id
     AND m.status = 'active'
    WHERE u.id = agentsam_hook.user_id
      AND (m.user_id IS NOT NULL OR a.id = u.id)
  );

-- Compatibility backfill for principals no longer present in auth_users.
-- Only an unambiguous active account owner link is accepted.
UPDATE agentsam_hook
SET account_id = (
  SELECT MIN(a.id)
  FROM accounts a
  WHERE a.user_id = agentsam_hook.user_id
    AND a.status = 'active'
  HAVING COUNT(*) = 1
)
WHERE account_id IS NULL
  AND COALESCE(user_id, '') NOT IN ('system', 'sam')
  AND (
    SELECT COUNT(*)
    FROM accounts a
    WHERE a.user_id = agentsam_hook.user_id
      AND a.status = 'active'
  ) = 1;

UPDATE agentsam_hook_execution
SET account_id = (
  SELECT h.account_id
  FROM agentsam_hook h
  WHERE h.id = agentsam_hook_execution.hook_id
)
WHERE account_id IS NULL
  AND EXISTS (
    SELECT 1 FROM agentsam_hook h
    WHERE h.id = agentsam_hook_execution.hook_id
      AND h.account_id IS NOT NULL
  );

-- Keep the historical status column for compatibility with older readers.
-- receipt_status and receipt_json are the portable contract projection.
ALTER TABLE agentsam_hook_execution
  ADD COLUMN receipt_status TEXT CHECK (receipt_status IN ('queued','running','completed','failed','cancelled'));
ALTER TABLE agentsam_hook_execution
  ADD COLUMN receipt_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE agentsam_hook_execution
  ADD COLUMN invocation_id TEXT;
ALTER TABLE agentsam_hook_execution
  ADD COLUMN input_keys_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agentsam_hook_execution
  ADD COLUMN output_keys_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agentsam_hook_execution
  ADD COLUMN error_code TEXT;
ALTER TABLE agentsam_hook_execution
  ADD COLUMN error_message TEXT;
ALTER TABLE agentsam_hook_execution
  ADD COLUMN correlation_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE agentsam_hook_execution
  ADD COLUMN ran_at_unix INTEGER;

UPDATE agentsam_hook_execution
SET receipt_status = CASE
      WHEN status = 'success' THEN 'completed'
      WHEN status IN ('fail','timeout','error') THEN 'failed'
      WHEN status = 'skipped' THEN 'cancelled'
      WHEN status IN ('queued','running','completed','failed','cancelled') THEN status
      ELSE 'failed'
    END,
    invocation_id = COALESCE(
      NULLIF(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.event_id') END, ''),
      workflow_run_id,
      id
    ),
    input_keys_json = CASE
      WHEN json_valid(payload_json) THEN COALESCE(json_extract(payload_json, '$.payload_keys'), '[]')
      ELSE '[]'
    END,
    output_keys_json = CASE
      WHEN json_valid(output) THEN COALESCE(json_extract(output, '$.output_keys'), '[]')
      ELSE '[]'
    END,
    ran_at_unix = COALESCE(created_at_unix, unixepoch(ran_at), unixepoch()),
    error_code = CASE
      WHEN status = 'timeout' THEN 'HOOK_TIMEOUT'
      WHEN status IN ('fail','error') THEN 'HOOK_EXECUTION_FAILED'
      ELSE NULL
    END,
    error_message = NULL,
    correlation_json = json_object(
      'eventId', COALESCE(NULLIF(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.event_id') END, ''), workflow_run_id, id),
      'eventType', event_type,
      'trigger', CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.trigger') END,
      'workflowRunId', workflow_run_id,
      'source', source,
      'actor', actor
    );

UPDATE agentsam_hook_execution
SET receipt_json = CASE
  WHEN receipt_status = 'failed' THEN json_object(
    'schema', 'agentsam.hook-execution-receipt.v1',
    'executionId', id,
    'hookKey', COALESCE((SELECT h.hook_key FROM agentsam_hook h WHERE h.id = agentsam_hook_execution.hook_id), hook_id),
    'eventId', COALESCE(invocation_id, event_type, id),
    'status', receipt_status,
    'startedAt', MAX(0, (ran_at_unix * 1000) - COALESCE(duration_ms, 0)),
    'completedAt', ran_at_unix * 1000,
    'durationMs', COALESCE(duration_ms, 0),
    'error', json_object('code', COALESCE(error_code, 'LEGACY_HOOK_EXECUTION_FAILED'), 'failureClass', CASE WHEN error_code = 'HOOK_TIMEOUT' THEN 'timeout' ELSE 'legacy' END, 'retryable', 0),
    'metadata', json_object('legacyStatus', status, 'inputKeys', json(input_keys_json), 'outputKeys', json(output_keys_json))
  )
  ELSE json_object(
    'schema', 'agentsam.hook-execution-receipt.v1',
    'executionId', id,
    'hookKey', COALESCE((SELECT h.hook_key FROM agentsam_hook h WHERE h.id = agentsam_hook_execution.hook_id), hook_id),
    'eventId', COALESCE(invocation_id, event_type, id),
    'status', receipt_status,
    'startedAt', MAX(0, (ran_at_unix * 1000) - COALESCE(duration_ms, 0)),
    'completedAt', ran_at_unix * 1000,
    'durationMs', COALESCE(duration_ms, 0),
    'metadata', json_object('legacyStatus', status, 'inputKeys', json(input_keys_json), 'outputKeys', json(output_keys_json))
  )
END;

CREATE INDEX IF NOT EXISTS idx_agentsam_hook_account_active_priority
  ON agentsam_hook(account_id, is_active, priority, hook_key);
CREATE INDEX IF NOT EXISTS idx_agentsam_hook_execution_account_hook_ran_at
  ON agentsam_hook_execution(account_id, hook_id, ran_at_unix DESC);

INSERT OR IGNORE INTO d1_migrations (name) VALUES ('1461_agentsam_hooks_account_contract.sql');
