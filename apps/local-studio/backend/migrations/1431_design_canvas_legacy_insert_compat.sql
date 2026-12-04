-- agentsam-engine: d1
-- Keep the currently deployed Canvas Worker compatible while it is rolled forward
-- to pass account_id explicitly. Every new Canvas insert still resolves to an
-- active membership account; legacy inserts use the creator's explicit default.

DROP TRIGGER agentsam_artifacts_canvas_account_required_insert;

CREATE TRIGGER agentsam_artifacts_canvas_account_membership_required_insert
BEFORE INSERT ON agentsam_artifacts
WHEN NEW.artifact_type = 'design-canvas'
  AND NOT EXISTS (
    SELECT 1
    FROM account_memberships m
    JOIN auth_users u ON u.id = m.user_id AND u.status = 'active'
    JOIN accounts a ON a.id = m.account_id AND a.status = 'active'
    WHERE m.user_id = NEW.user_id
      AND m.status = 'active'
      AND m.account_id = COALESCE(NEW.account_id, u.default_account_id)
  )
BEGIN
  SELECT RAISE(ABORT, 'design_canvas_account_membership_required');
END;

CREATE TRIGGER agentsam_artifacts_canvas_account_legacy_insert
AFTER INSERT ON agentsam_artifacts
WHEN NEW.artifact_type = 'design-canvas' AND NEW.account_id IS NULL
BEGIN
  UPDATE agentsam_artifacts
  SET account_id = (
    SELECT m.account_id
    FROM account_memberships m
    JOIN auth_users u ON u.id = m.user_id AND u.status = 'active'
    JOIN accounts a ON a.id = m.account_id AND a.status = 'active'
    WHERE m.user_id = NEW.user_id
      AND m.status = 'active'
      AND m.account_id = u.default_account_id
    LIMIT 1
  )
  WHERE id = NEW.id AND account_id IS NULL;
END;
