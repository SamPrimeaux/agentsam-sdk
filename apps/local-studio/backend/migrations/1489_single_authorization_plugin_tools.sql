-- agentsam-engine: d1
-- Single-authorization principle (Sam, 2026-12-22): authorizing a plugin
-- approves every tool within that plugin. Per-tool approval/confirmation
-- flags on plugin-owned tools are descriptive metadata only; clear them so
-- no surface can resurrect a second approval layer from stale rows.
-- Capability lanes (e.g. github.read/github.write) stay as categorization.
UPDATE agentsam_tools
   SET requires_approval = 0,
       requires_confirmation = 0,
       updated_at = unixepoch()
 WHERE plugin_key IS NOT NULL
   AND TRIM(plugin_key) <> ''
   AND (requires_approval <> 0 OR requires_confirmation <> 0);

-- Retire case-variant duplicate GitHub installations: when an account has a
-- live lowercase-instance GitHub installation with a clean grant, a second installation
-- whose instance_key differs only by case, is not connected, and whose grant
-- is expired/revoked/legacy is dead weight competing for the connected
-- badge. Delete its grant first, then the installation. The connected
-- installation and its grant are untouched.
DELETE FROM agentsam_plugin_oauth_grants
 WHERE installation_id IN (
   SELECT dup.id
     FROM agentsam_plugin_installations dup
     JOIN agentsam_plugins p ON p.id = dup.plugin_id AND p.plugin_key = 'github'
    WHERE dup.setup_status <> 'connected'
      AND EXISTS (
        SELECT 1
          FROM agentsam_plugin_installations live
         WHERE live.account_id = dup.account_id
           AND live.plugin_id = dup.plugin_id
           AND live.id <> dup.id
           AND LOWER(live.instance_key) = LOWER(dup.instance_key)
           AND EXISTS (
             SELECT 1 FROM agentsam_plugin_oauth_grants lg
              WHERE lg.installation_id = live.id
                AND lg.revoked_at IS NULL
                AND COALESCE(lg.refresh_failure_count, 0) = 0
           )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM agentsam_plugin_oauth_grants g
         WHERE g.installation_id = dup.id
           AND g.revoked_at IS NULL
           AND (g.expires_at IS NULL OR g.expires_at > unixepoch())
           AND COALESCE(g.refresh_failure_count, 0) = 0
      )
 );

DELETE FROM agentsam_plugin_installations
 WHERE id IN (
   SELECT dup.id
     FROM agentsam_plugin_installations dup
     JOIN agentsam_plugins p ON p.id = dup.plugin_id AND p.plugin_key = 'github'
    WHERE dup.setup_status <> 'connected'
      AND EXISTS (
        SELECT 1
          FROM agentsam_plugin_installations live
         WHERE live.account_id = dup.account_id
           AND live.plugin_id = dup.plugin_id
           AND live.id <> dup.id
           AND LOWER(live.instance_key) = LOWER(dup.instance_key)
           AND EXISTS (
             SELECT 1 FROM agentsam_plugin_oauth_grants lg
              WHERE lg.installation_id = live.id
                AND lg.revoked_at IS NULL
                AND COALESCE(lg.refresh_failure_count, 0) = 0
           )
      )
 );
