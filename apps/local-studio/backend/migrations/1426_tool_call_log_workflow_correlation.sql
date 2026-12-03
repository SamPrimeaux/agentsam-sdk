-- agentsam-engine: d1
-- Add workflow correlation to the shared tool telemetry ledger. This is
-- intentionally engine-neutral so D1 and Postgres record the same context.
ALTER TABLE agentsam_tool_call_log ADD COLUMN workflow_run_id TEXT;
ALTER TABLE agentsam_tool_call_log ADD COLUMN execution_step_id TEXT;
ALTER TABLE agentsam_tool_call_log ADD COLUMN workflow_node_key TEXT;
ALTER TABLE agentsam_tool_call_log ADD COLUMN workflow_revision INTEGER;

CREATE INDEX IF NOT EXISTS idx_agentsam_tool_call_log_workflow_run
  ON agentsam_tool_call_log(account_id,workflow_run_id,created_at_unix DESC)
  WHERE workflow_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agentsam_tool_call_log_execution_step
  ON agentsam_tool_call_log(account_id,execution_step_id)
  WHERE execution_step_id IS NOT NULL;
