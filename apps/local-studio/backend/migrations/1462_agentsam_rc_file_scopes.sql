-- 1462_agentsam_rc_file_scopes.sql
-- Data-only, additive and idempotent. Register file.read/file.write as distinct OAuth
-- scopes and offer them only on the AgentSam Remote Control protected resource.
-- Filesystem access must not be implied by terminal.execute or a provider's scopes.

INSERT OR IGNORE INTO identity_oauth_scopes
  (scope, label, description, category, sensitivity, is_active, sort_order, created_at, updated_at)
VALUES
  ('file.read', 'Read files', 'Read files and folders on explicitly selected AgentSam paired machines.', 'desktop', 'normal', 1, 53, unixepoch(), unixepoch()),
  ('file.write', 'Write files', 'Create or modify files and folders on explicitly selected AgentSam paired machines.', 'desktop', 'elevated', 1, 54, unixepoch(), unixepoch());

INSERT OR IGNORE INTO identity_oauth_resource_scopes (resource_id, scope, required, sort_order)
SELECT r.id, s.scope, 0, s.sort_order
  FROM identity_oauth_resources r
  JOIN identity_oauth_scopes s ON s.scope IN ('file.read', 'file.write')
 WHERE r.audience = 'https://agentsam.inneranimalmedia.com/mcp';
