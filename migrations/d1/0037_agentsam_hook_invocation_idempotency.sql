-- agentsam-engine: d1
-- Persist an account-scoped claim before invoking a hook handler so duplicate
-- event deliveries cannot repeat handler side effects.
-- Existing execution evidence is backfilled into the claim ledger before the
-- unique invocation index is installed.

DROP TABLE IF EXISTS _agentsam_hook_invocation_idempotency_guard;
CREATE TABLE _agentsam_hook_invocation_idempotency_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO _agentsam_hook_invocation_idempotency_guard(ok)
SELECT CASE WHEN EXISTS (
  SELECT 1
  FROM agentsam_hook_execution
  WHERE account_id IS NOT NULL AND hook_id IS NOT NULL AND invocation_id IS NOT NULL
  GROUP BY account_id, hook_id, invocation_id
  HAVING COUNT(*) > 1
) THEN 0 ELSE 1 END;
DROP TABLE _agentsam_hook_invocation_idempotency_guard;

CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_hook_execution_invocation_unique
  ON agentsam_hook_execution(account_id, hook_id, invocation_id)
  WHERE account_id IS NOT NULL AND hook_id IS NOT NULL AND invocation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS agentsam_hook_invocation_claims (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  hook_id TEXT NOT NULL REFERENCES agentsam_hook(id) ON DELETE CASCADE,
  invocation_id TEXT NOT NULL,
  execution_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  started_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  completed_at_unix INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  PRIMARY KEY (account_id, hook_id, invocation_id)
);

-- Existing receipts are already completed invocations. Seed them so replaying
-- an event from before this migration cannot execute its handler a second time.
INSERT INTO agentsam_hook_invocation_claims (
  account_id, hook_id, invocation_id, execution_id, status,
  started_at_unix, completed_at_unix, metadata_json
)
SELECT
  account_id,
  hook_id,
  invocation_id,
  id,
  CASE
    WHEN receipt_status = 'completed' THEN 'completed'
    WHEN receipt_status = 'failed' THEN 'failed'
    WHEN receipt_status = 'cancelled' THEN 'cancelled'
    WHEN receipt_status IN ('queued', 'running') THEN 'running'
    WHEN status = 'success' THEN 'completed'
    WHEN status IN ('fail', 'timeout', 'error') THEN 'failed'
    WHEN status = 'skipped' THEN 'cancelled'
    ELSE 'running'
  END,
  COALESCE(ran_at_unix, created_at_unix, unixepoch()),
  CASE
    WHEN receipt_status IN ('queued', 'running') THEN NULL
    WHEN receipt_status IN ('completed', 'failed', 'cancelled') THEN COALESCE(ran_at_unix, created_at_unix, unixepoch())
    WHEN receipt_status IS NULL AND status IN ('success', 'fail', 'timeout', 'error', 'skipped')
      THEN COALESCE(ran_at_unix, created_at_unix, unixepoch())
    ELSE NULL
  END,
  json_object('backfilled', 1, 'source', 'agentsam_hook_execution')
FROM agentsam_hook_execution
WHERE account_id IS NOT NULL AND hook_id IS NOT NULL AND invocation_id IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_agentsam_hook_invocation_claims_status
  ON agentsam_hook_invocation_claims(account_id, status, started_at_unix DESC);
