-- agentsam-engine: d1
-- Correlated telemetry must never point across account or workflow boundaries.
CREATE TRIGGER trg_agentsam_tool_call_log_workflow_scope_insert
BEFORE INSERT ON agentsam_tool_call_log
WHEN (NEW.workflow_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_workflow_runs r
    WHERE r.id=NEW.workflow_run_id AND r.account_id=NEW.account_id
  ))
  OR (NEW.agent_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_agent_run a
    WHERE a.id=NEW.agent_run_id AND a.account_id=NEW.account_id
  ))
  OR (NEW.execution_step_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_execution_steps s
    WHERE s.id=NEW.execution_step_id AND s.account_id=NEW.account_id
      AND ((NEW.workflow_run_id IS NULL AND s.workflow_run_id IS NULL)
        OR s.workflow_run_id=NEW.workflow_run_id)
      AND ((NEW.agent_run_id IS NULL AND s.agent_run_id IS NULL)
        OR s.agent_run_id=NEW.agent_run_id)
  ))
BEGIN
  SELECT RAISE(ABORT,'tool_call_workflow_scope_mismatch');
END;

CREATE TRIGGER trg_agentsam_tool_call_log_workflow_scope_update
BEFORE UPDATE OF account_id,agent_run_id,workflow_run_id,execution_step_id ON agentsam_tool_call_log
WHEN (NEW.workflow_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_workflow_runs r
    WHERE r.id=NEW.workflow_run_id AND r.account_id=NEW.account_id
  ))
  OR (NEW.agent_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_agent_run a
    WHERE a.id=NEW.agent_run_id AND a.account_id=NEW.account_id
  ))
  OR (NEW.execution_step_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_execution_steps s
    WHERE s.id=NEW.execution_step_id AND s.account_id=NEW.account_id
      AND ((NEW.workflow_run_id IS NULL AND s.workflow_run_id IS NULL)
        OR s.workflow_run_id=NEW.workflow_run_id)
      AND ((NEW.agent_run_id IS NULL AND s.agent_run_id IS NULL)
        OR s.agent_run_id=NEW.agent_run_id)
  ))
BEGIN
  SELECT RAISE(ABORT,'tool_call_workflow_scope_mismatch');
END;
