-- agentsam-engine: d1
-- 1459_agentsam_rc_oidc_scopes.sql
-- Data-only, additive and idempotent. Registers the standard OIDC `profile` and `email` scopes in
-- the canonical scope registry and offers them on the Remote Control protected resource.
-- Identity scopes stay distinct from terminal and agent execution scopes: no terminal.* or agent.*
-- permission is added to or implied by these rows.

INSERT OR IGNORE INTO identity_oauth_scopes
  (scope, label, description, category, sensitivity, is_active, sort_order, created_at, updated_at)
VALUES
  ('profile', 'Name', 'Read your account display name.', 'identity', 'normal', 1, 12, unixepoch(), unixepoch()),
  ('email',   'Email address', 'Read your account email address.', 'identity', 'normal', 1, 13, unixepoch(), unixepoch());

INSERT OR IGNORE INTO identity_oauth_resource_scopes (resource_id, scope, required, sort_order)
SELECT r.id, s.scope, 0, s.sort_order
  FROM identity_oauth_resources r
  JOIN identity_oauth_scopes s ON s.scope IN ('profile', 'email')
 WHERE r.audience = 'https://agentsam.inneranimalmedia.com/mcp';
