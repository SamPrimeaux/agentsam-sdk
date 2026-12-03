-- agentsam-engine: d1
-- Rebuild the existing execution-step ledger in place. Workflow runs become a
-- first-class parent; generic executions remain supported for legacy callers.
-- Snapshot inbound references because DROP TABLE applies their ON DELETE SET NULL
-- actions even though the replacement keeps the same canonical table name.

CREATE TABLE _agentsam_execution_steps_data_backup AS
SELECT * FROM agentsam_execution_steps;

CREATE TABLE _agentsam_execution_steps_link_backup AS
SELECT 'agentsam_approval_queue' AS source_table, id AS source_id, execution_step_id
FROM agentsam_approval_queue WHERE execution_step_id IS NOT NULL
UNION ALL
SELECT 'agentsam_execution_context', id, execution_step_id
FROM agentsam_execution_context WHERE execution_step_id IS NOT NULL
UNION ALL
SELECT 'agentsam_hook_execution', id, execution_step_id
FROM agentsam_hook_execution WHERE execution_step_id IS NOT NULL
UNION ALL
SELECT 'agentsam_imessage_approvals', id, execution_step_id
FROM agentsam_imessage_approvals WHERE execution_step_id IS NOT NULL
UNION ALL
SELECT 'agentsam_plan_tasks', id, execution_step_id
FROM agentsam_plan_tasks WHERE execution_step_id IS NOT NULL;

-- The generic execution table has a globally unique id but no declared
-- (account_id,id) key. Add the parent key needed for an account-consistent FK.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_executions_account_id_id
  ON agentsam_executions(account_id,id);

DROP TABLE agentsam_execution_steps;

CREATE TABLE agentsam_execution_steps (
  id               TEXT PRIMARY KEY
                   DEFAULT ('estep_' || lower(hex(randomblob(8)))),
  execution_id     TEXT,
  workflow_run_id  TEXT,
  agent_run_id     TEXT,

  node_key         TEXT NOT NULL,
  node_type        TEXT,
  step_type        TEXT,
  tool_name        TEXT,

  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK(status IN (
                     'pending','running','success','failed','skipped',
                     'approval_pending','timed_out','retrying','cancelled'
                   )),

  input_json       TEXT DEFAULT '{}',
  output_json      TEXT DEFAULT '{}',
  error_json       TEXT DEFAULT '{}',

  started_at       INTEGER,
  completed_at     INTEGER,
  latency_ms       INTEGER CHECK(latency_ms IS NULL OR latency_ms >= 0),

  attempt          INTEGER NOT NULL DEFAULT 1 CHECK(attempt > 0),
  sequence_index   INTEGER NOT NULL DEFAULT 0 CHECK(sequence_index >= 0),
  edge_taken       TEXT,

  tokens_in        INTEGER NOT NULL DEFAULT 0,
  tokens_out       INTEGER NOT NULL DEFAULT 0,
  cost_usd         REAL NOT NULL DEFAULT 0,
  quality_score    REAL,

  approval_id      TEXT REFERENCES agentsam_approval_queue(id) ON DELETE SET NULL,

  created_at_unix  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at       INTEGER NOT NULL DEFAULT (unixepoch()),
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  capability_key   TEXT,
  tool_id          TEXT,
  tool_key         TEXT,
  connection_id    TEXT,
  runtime_lease_id TEXT,
  orchestration_key TEXT,

  workflow_revision INTEGER CHECK(workflow_revision IS NULL OR workflow_revision >= 0),
  authorized_operation TEXT,
  resource_type    TEXT,
  resource_id      TEXT,
  resource_revision TEXT,
  provider_request_id TEXT,
  metadata_json    TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),

  CHECK(length(trim(account_id)) > 0),
  CHECK(execution_id IS NOT NULL OR workflow_run_id IS NOT NULL),
  FOREIGN KEY(account_id,execution_id)
    REFERENCES agentsam_executions(account_id,id) ON DELETE CASCADE,
  FOREIGN KEY(account_id,workflow_run_id)
    REFERENCES agentsam_workflow_runs(account_id,id) ON DELETE CASCADE,
  FOREIGN KEY(agent_run_id)
    REFERENCES agentsam_agent_run(id) ON DELETE SET NULL
);

CREATE TRIGGER trg_agentsam_execution_steps_account_insert
BEFORE INSERT ON agentsam_execution_steps
WHEN NEW.account_id IS NULL OR TRIM(NEW.account_id) = ''
  OR (NEW.execution_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_executions e
    WHERE e.id=NEW.execution_id AND e.account_id=NEW.account_id
  ))
  OR (NEW.workflow_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_workflow_runs r
    WHERE r.id=NEW.workflow_run_id AND r.account_id=NEW.account_id
  ))
  OR (NEW.agent_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_agent_run r
    WHERE r.id=NEW.agent_run_id AND r.account_id=NEW.account_id
  ))
  OR (NEW.approval_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_approval_queue a
    WHERE a.id=NEW.approval_id AND a.account_id=NEW.account_id
      AND ((a.workflow_run_id IS NULL AND NEW.workflow_run_id IS NULL) OR a.workflow_run_id=NEW.workflow_run_id)
  ))
BEGIN
  SELECT RAISE(ABORT,'execution_step_account_scope_mismatch');
END;

CREATE TRIGGER trg_agentsam_execution_steps_account_update
BEFORE UPDATE OF account_id,execution_id,workflow_run_id,agent_run_id,approval_id
ON agentsam_execution_steps
WHEN NEW.account_id IS NULL OR TRIM(NEW.account_id) = ''
  OR (NEW.execution_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_executions e
    WHERE e.id=NEW.execution_id AND e.account_id=NEW.account_id
  ))
  OR (NEW.workflow_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_workflow_runs r
    WHERE r.id=NEW.workflow_run_id AND r.account_id=NEW.account_id
  ))
  OR (NEW.agent_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_agent_run r
    WHERE r.id=NEW.agent_run_id AND r.account_id=NEW.account_id
  ))
  OR (NEW.approval_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM agentsam_approval_queue a
    WHERE a.id=NEW.approval_id AND a.account_id=NEW.account_id
      AND ((a.workflow_run_id IS NULL AND NEW.workflow_run_id IS NULL) OR a.workflow_run_id=NEW.workflow_run_id)
  ))
BEGIN
  SELECT RAISE(ABORT,'execution_step_account_scope_mismatch');
END;

CREATE TRIGGER trg_agentsam_approval_queue_execution_scope_insert
BEFORE INSERT ON agentsam_approval_queue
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
  SELECT RAISE(ABORT,'approval_execution_scope_mismatch');
END;

CREATE TRIGGER trg_agentsam_approval_queue_execution_scope_update
BEFORE UPDATE OF account_id,workflow_run_id,agent_run_id,execution_step_id ON agentsam_approval_queue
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
  SELECT RAISE(ABORT,'approval_execution_scope_mismatch');
END;

-- Preserve existing execution records, deriving account ownership only from
-- their already-linked, verified parent rows when the legacy account field is blank.
INSERT INTO agentsam_execution_steps (
  id,execution_id,workflow_run_id,agent_run_id,node_key,node_type,step_type,tool_name,
  status,input_json,output_json,error_json,started_at,completed_at,latency_ms,attempt,sequence_index,
  edge_taken,tokens_in,tokens_out,cost_usd,quality_score,approval_id,created_at_unix,
  account_id,capability_key,tool_id,tool_key,connection_id,runtime_lease_id,orchestration_key,
  workflow_revision,authorized_operation,resource_type,resource_id,resource_revision,
  provider_request_id,metadata_json
)
SELECT
  s.id,s.execution_id,s.workflow_run_id,s.agent_run_id,s.node_key,s.node_type,s.step_type,s.tool_name,
  s.status,s.input_json,s.output_json,s.error_json,s.started_at,s.completed_at,s.latency_ms,s.attempt,0,
  s.edge_taken,s.tokens_in,s.tokens_out,s.cost_usd,s.quality_score,s.approval_id,s.created_at_unix,
  COALESCE(NULLIF(TRIM(s.account_id),''),e.account_id,w.account_id,a.account_id),
  s.capability_key,s.tool_id,s.tool_key,s.connection_id,s.runtime_lease_id,s.orchestration_key,
  NULL,NULL,NULL,NULL,NULL,NULL,'{}'
FROM _agentsam_execution_steps_data_backup s
LEFT JOIN agentsam_executions e ON e.id=s.execution_id
LEFT JOIN agentsam_workflow_runs w ON w.id=s.workflow_run_id
LEFT JOIN agentsam_agent_run a ON a.id=s.agent_run_id;

CREATE INDEX idx_agentsam_execution_steps_account_execution
  ON agentsam_execution_steps(account_id,execution_id,created_at_unix);
CREATE INDEX idx_agentsam_execution_steps_account_workflow
  ON agentsam_execution_steps(account_id,workflow_run_id,created_at_unix)
  WHERE workflow_run_id IS NOT NULL;
CREATE INDEX idx_agentsam_execution_steps_capability
  ON agentsam_execution_steps(capability_key,tool_key,created_at_unix)
  WHERE capability_key IS NOT NULL;
CREATE UNIQUE INDEX idx_agentsam_execution_steps_workflow_orchestration_key
  ON agentsam_execution_steps(workflow_run_id,orchestration_key)
  WHERE workflow_run_id IS NOT NULL AND orchestration_key IS NOT NULL;
CREATE INDEX idx_esteps_agent_run
  ON agentsam_execution_steps(agent_run_id)
  WHERE agent_run_id IS NOT NULL;
CREATE INDEX idx_esteps_approval
  ON agentsam_execution_steps(approval_id)
  WHERE approval_id IS NOT NULL;
CREATE INDEX idx_esteps_execution
  ON agentsam_execution_steps(execution_id,status);
CREATE INDEX idx_esteps_workflow
  ON agentsam_execution_steps(workflow_run_id)
  WHERE workflow_run_id IS NOT NULL;
CREATE UNIQUE INDEX idx_agentsam_execution_steps_workflow_node_attempt
  ON agentsam_execution_steps(account_id,workflow_run_id,node_key,attempt)
  WHERE workflow_run_id IS NOT NULL;
CREATE INDEX idx_agentsam_execution_steps_account_status
  ON agentsam_execution_steps(account_id,status,created_at_unix DESC);
CREATE INDEX idx_agentsam_execution_steps_workflow_sequence
  ON agentsam_execution_steps(account_id,workflow_run_id,sequence_index,attempt)
  WHERE workflow_run_id IS NOT NULL;

-- Reattach every existing child reference to the replacement row with the same id.
UPDATE agentsam_approval_queue
SET execution_step_id=(SELECT b.execution_step_id FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_approval_queue' AND b.source_id=agentsam_approval_queue.id)
WHERE EXISTS (SELECT 1 FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_approval_queue' AND b.source_id=agentsam_approval_queue.id);
UPDATE agentsam_execution_context
SET execution_step_id=(SELECT b.execution_step_id FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_execution_context' AND b.source_id=agentsam_execution_context.id)
WHERE EXISTS (SELECT 1 FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_execution_context' AND b.source_id=agentsam_execution_context.id);
UPDATE agentsam_hook_execution
SET execution_step_id=(SELECT b.execution_step_id FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_hook_execution' AND b.source_id=agentsam_hook_execution.id)
WHERE EXISTS (SELECT 1 FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_hook_execution' AND b.source_id=agentsam_hook_execution.id);
UPDATE agentsam_imessage_approvals
SET execution_step_id=(SELECT b.execution_step_id FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_imessage_approvals' AND b.source_id=agentsam_imessage_approvals.id)
WHERE EXISTS (SELECT 1 FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_imessage_approvals' AND b.source_id=agentsam_imessage_approvals.id);
UPDATE agentsam_plan_tasks
SET execution_step_id=(SELECT b.execution_step_id FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_plan_tasks' AND b.source_id=agentsam_plan_tasks.id)
WHERE EXISTS (SELECT 1 FROM _agentsam_execution_steps_link_backup b
  WHERE b.source_table='agentsam_plan_tasks' AND b.source_id=agentsam_plan_tasks.id);

DROP TABLE _agentsam_execution_steps_link_backup;
DROP TABLE _agentsam_execution_steps_data_backup;
