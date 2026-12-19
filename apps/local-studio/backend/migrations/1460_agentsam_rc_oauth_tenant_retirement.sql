-- agentsam-engine: d1
-- AgentSam Remote Control OAuth is account-owned.
-- oauth_clients.owner_account_id owns the registered client; oauth_authorizations.account_id
-- owns the authorization. user_id remains the authenticated actor, not a tenant surrogate.
-- The accounts table explicitly supports system identities, but its legacy insert trigger
-- incorrectly required every account (including system accounts) to have an auth_users row.
-- Keep that invariant for human/agent accounts while allowing non-login system owners.
DROP TRIGGER IF EXISTS trg_accounts_requires_auth_user;
CREATE TRIGGER trg_accounts_requires_auth_user
BEFORE INSERT ON accounts
FOR EACH ROW
WHEN NEW.id IS NOT NULL AND NEW.type <> 'system'
BEGIN
  SELECT RAISE(ABORT, 'accounts.id must match an existing auth_users.id')
  WHERE NOT EXISTS (SELECT 1 FROM auth_users WHERE id = NEW.id);
END;

-- All 260 deployed authorization rows already have account_id, and all registered clients
-- already have owner_account_id. Thirty DCR clients use system_dcr, which must be a real system
-- account rather than an orphan ownership label. The tenant column is no longer used by the RC AS.
INSERT OR IGNORE INTO accounts (id, type, display_name, status, plan, timezone, meta_json)
VALUES ('system_dcr', 'system', 'AgentSam OAuth Client Registry', 'active', 'free', 'UTC',
        '{"system_role":"oauth_client_registrant"}');

-- The RC connection action is an in-app OAuth start, not the retired /oauth/mcp/connect URL.
UPDATE agentsam_plugins
SET oauth_connect_url=NULL,
    metadata_json=json_remove(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
                              '$.connect_url', '$.docs_url'),
    updated_at=unixepoch()
WHERE plugin_key='agentsam-rc';

-- Migration 1438 inferred user intent from enabled=0. The old RC bootstrap itself
-- created disabled/unconfigured rows, so that inference incorrectly marked this account's
-- broken in-flight connection as user-disabled. Clear only the false marker for accounts
-- that actually attempted the legacy mcpc_* connection and have no active grant.
UPDATE agentsam_plugin_installations
SET config_json=json_remove(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,'$.user_disabled'),
    updated_at=unixepoch()
WHERE plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc' LIMIT 1)
  AND enabled=0
  AND setup_status='unconfigured'
  AND account_id IN (
    SELECT account_id FROM agentsam_plugin_oauth_states
    WHERE plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc' LIMIT 1)
      AND client_id LIKE 'mcpc_%'
      AND consumed_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM agentsam_plugin_oauth_grants g
    WHERE g.installation_id=agentsam_plugin_installations.id AND g.revoked_at IS NULL
  );

-- In-flight mcpc_* states were created by the legacy in-process DCR handler and cannot be
-- completed by the public account-owned issuer. Expire only those states for this plugin.
UPDATE agentsam_plugin_oauth_states
SET consumed_at=unixepoch()
WHERE plugin_id=(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc' LIMIT 1)
  AND client_id LIKE 'mcpc_%'
  AND consumed_at IS NULL;

DROP INDEX IF EXISTS idx_oauth_clients_tenant;
ALTER TABLE oauth_clients DROP COLUMN tenant_id;
ALTER TABLE oauth_authorizations DROP COLUMN tenant_id;
