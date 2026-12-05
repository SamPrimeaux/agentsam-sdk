-- agentsam-engine: d1
-- Project context files reuse the existing account-owned attachment records.
-- R2 bytes remain private; D1 owns the project relationship and authorization.

ALTER TABLE agentsam_attachments
  ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_agentsam_attachments_project_account_status
  ON agentsam_attachments(account_id, project_id, status, created_at_unix);
