-- agentsam-engine: d1
-- Bind reusable workflow definitions to account-owned projects. A run keeps
-- the project it started with, even if the definition is later moved.
ALTER TABLE agentsam_workflows
  ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;

ALTER TABLE agentsam_workflow_runs
  ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_agentsam_workflows_account_project_updated
  ON agentsam_workflows(account_id, project_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_agentsam_workflow_runs_account_project_created
  ON agentsam_workflow_runs(account_id, project_id, created_at DESC);
