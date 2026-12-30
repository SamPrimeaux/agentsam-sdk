-- agentsam-engine: d1
-- Sign-in-only OAuth resource: identity claims, no MCP, terminal or file access.
-- The audience follows this installation's own MCP resource origin.
INSERT OR IGNORE INTO identity_oauth_resources (id, audience, resource_type, display_name, description, metadata_json, is_active, created_at, updated_at)
SELECT 'res_agentsam_identity', substr(audience, 1, length(audience) - 4) || '/identity', 'identity',
       'AgentSam sign-in', 'Share your name and email to sign in.', '{}', 1, unixepoch(), unixepoch()
FROM identity_oauth_resources WHERE id = 'res_agentsam_rc' AND substr(audience, -4) = '/mcp';

INSERT OR IGNORE INTO identity_oauth_resource_scopes (resource_id, scope, required, sort_order)
SELECT r.id, s.scope, CASE s.scope WHEN 'openid' THEN 1 ELSE 0 END,
       CASE s.scope WHEN 'openid' THEN 1 WHEN 'profile' THEN 2 ELSE 3 END
FROM identity_oauth_resources r JOIN identity_oauth_scopes s ON s.scope IN ('openid', 'profile', 'email')
WHERE r.id = 'res_agentsam_identity';
