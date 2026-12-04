-- agentsam-engine: d1
-- Make account_id the ownership authority for Design Canvas artifacts.
-- user_id remains the creating/initiating auth principal; tenant_id is legacy metadata only.

ALTER TABLE agentsam_artifacts
  ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE RESTRICT;

-- Backfill only when the creator has an active membership in their explicit
-- default account. Never infer ownership from tenant_id, workspace_id or email.
UPDATE agentsam_artifacts
SET account_id = (
  SELECT m.account_id
  FROM account_memberships m
  JOIN auth_users u ON u.id = m.user_id AND u.status = 'active'
  JOIN accounts a ON a.id = m.account_id AND a.status = 'active'
  WHERE m.user_id = agentsam_artifacts.user_id
    AND m.status = 'active'
    AND m.account_id = u.default_account_id
  LIMIT 1
)
WHERE artifact_type = 'design-canvas'
  AND account_id IS NULL
  AND EXISTS (
    SELECT 1
    FROM account_memberships m
    JOIN auth_users u ON u.id = m.user_id AND u.status = 'active'
    JOIN accounts a ON a.id = m.account_id AND a.status = 'active'
    WHERE m.user_id = agentsam_artifacts.user_id
      AND m.status = 'active'
      AND m.account_id = u.default_account_id
  );

-- New Canvas records must be account-owned. Other artifact kinds retain their
-- existing lifecycle and are intentionally not migrated by this change.
CREATE TRIGGER agentsam_artifacts_canvas_account_required_insert
BEFORE INSERT ON agentsam_artifacts
WHEN NEW.artifact_type = 'design-canvas' AND NEW.account_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'design_canvas_account_required');
END;

CREATE TRIGGER agentsam_artifacts_canvas_account_required_update
BEFORE UPDATE OF artifact_type, account_id ON agentsam_artifacts
WHEN NEW.artifact_type = 'design-canvas' AND NEW.account_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'design_canvas_account_required');
END;

CREATE INDEX idx_agentsam_artifacts_account_canvas_updated
  ON agentsam_artifacts(account_id, updated_at DESC, id)
  WHERE artifact_type = 'design-canvas';
