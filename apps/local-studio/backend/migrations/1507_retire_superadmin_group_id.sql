-- agentsam-engine: d1
-- Retire the historical group-derived privilege hint. Account membership is the authority.
-- This is deliberately independent of the team reconciliation.
ALTER TABLE auth_users DROP COLUMN superadmin_group_id;
