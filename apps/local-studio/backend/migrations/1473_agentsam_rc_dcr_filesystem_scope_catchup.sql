-- agentsam-engine: d1
-- Existing AgentSam RC DCR clients are constrained by the scope list stored at registration.
-- Add the default workstation read scopes, opt-in filesystem write scope, and resource-required
-- identity scopes so older clients can reauthorize for filesystem access after updated consent.
-- This widens only the client's maximum requestable scopes: existing grants and tokens are
-- intentionally untouched and do not gain access until the user completes OAuth consent again.
UPDATE oauth_clients
   SET allowed_scopes = (
     SELECT json_group_array(scope)
       FROM (
         SELECT value AS scope
           FROM json_each(oauth_clients.allowed_scopes)
         UNION
         SELECT rs.scope AS scope
           FROM identity_oauth_resource_scopes rs
           JOIN identity_oauth_resources r ON r.id = rs.resource_id
           JOIN identity_oauth_scopes s ON s.scope = rs.scope AND s.is_active = 1
          WHERE r.audience = 'https://agentsam.inneranimalmedia.com/mcp'
            AND r.is_active = 1
            AND (rs.required = 1 OR rs.scope IN ('terminal.read', 'file.read', 'file.write'))
       )
   ),
       updated_at = unixepoch()
 WHERE substr(client_id, 1, 13) = 'agentsam_dcr_'
   AND json_valid(allowed_scopes)
   AND json_type(allowed_scopes) = 'array'
   AND json_array_length(allowed_scopes) > 0
   AND EXISTS (
     SELECT 1
       FROM identity_oauth_resources r
      WHERE r.audience = 'https://agentsam.inneranimalmedia.com/mcp'
        AND r.is_active = 1
   );
