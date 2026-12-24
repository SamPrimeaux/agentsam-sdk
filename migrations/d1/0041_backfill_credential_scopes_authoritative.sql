-- Approved by Sam 2026-12-24. Idempotent; safe to re-run (e.g. after device adoption).
-- Backfill ONLY where an authoritative, unambiguous chain exists:
-- credential -> connection -> instance -> exactly one device installation
-- -> exactly one non-revoked grant on THAT installation.
-- Never infer from shared account alone. Ambiguous/none stay NULL = restricted.
-- Classification counts: see proposal.md section 4 (run before and after).
UPDATE terminal_connection_credentials
SET scopes_json = (
  SELECT g.scopes_json
  FROM terminal_connections c
  JOIN agentsam_plugin_installations i
    ON i.account_id = c.account_id
   AND i.terminal_instance_id = c.instance_id
   AND i.installation_kind = 'device'
  JOIN agentsam_plugin_oauth_grants g
    ON g.installation_id = i.id AND g.account_id = c.account_id
   AND g.revoked_at IS NULL
  WHERE c.account_id = terminal_connection_credentials.account_id
    AND c.id = terminal_connection_credentials.connection_id
)
WHERE scopes_json IS NULL
  AND revoked_at_unix IS NULL
  AND EXISTS (
    SELECT 1 FROM terminal_connections c
    JOIN agentsam_plugin_installations i
      ON i.account_id = c.account_id AND i.terminal_instance_id = c.instance_id
     AND i.installation_kind = 'device'
    JOIN agentsam_plugin_oauth_grants g
      ON g.installation_id = i.id AND g.account_id = c.account_id AND g.revoked_at IS NULL
    WHERE c.account_id = terminal_connection_credentials.account_id
      AND c.id = terminal_connection_credentials.connection_id
    GROUP BY c.id
    HAVING COUNT(DISTINCT i.id) = 1 AND COUNT(DISTINCT g.id) = 1
  );
