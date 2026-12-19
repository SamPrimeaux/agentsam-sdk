-- agentsam-engine: d1
-- GitHub's installed App permissions and AgentSam's tool capabilities are
-- different authorities. Bind the existing GitHub tools to their plugin and
-- keep write/approval metadata consistent with the operation they perform.
UPDATE agentsam_tools
   SET plugin_key = 'github',
       plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'github' LIMIT 1),
       capability_key = CASE
         WHEN tool_name IN (
           'agentsam_github_comment_create',
           'agentsam_github_commit_status_set',
           'agentsam_github_commit_tree',
           'agentsam_github_create_branch',
           'agentsam_github_create_repo',
           'agentsam_github_delete',
           'agentsam_github_delete_branch',
           'agentsam_github_issue',
           'agentsam_github_patch',
           'agentsam_github_pr',
           'agentsam_github_pr_create',
           'agentsam_github_pr_merge',
           'agentsam_github_pr_update',
           'agentsam_github_write'
         ) THEN 'github.write'
         ELSE 'github.read'
       END,
       connector_access_class = CASE
         WHEN tool_name IN (
           'agentsam_github_comment_create',
           'agentsam_github_commit_status_set',
           'agentsam_github_commit_tree',
           'agentsam_github_create_branch',
           'agentsam_github_create_repo',
           'agentsam_github_delete',
           'agentsam_github_delete_branch',
           'agentsam_github_issue',
           'agentsam_github_patch',
           'agentsam_github_pr',
           'agentsam_github_pr_create',
           'agentsam_github_pr_merge',
           'agentsam_github_pr_update',
           'agentsam_github_write'
         ) THEN 'write'
         ELSE 'read'
       END,
       risk_level = CASE
         WHEN tool_name IN (
           'agentsam_github_comment_create',
           'agentsam_github_commit_status_set',
           'agentsam_github_commit_tree',
           'agentsam_github_create_branch',
           'agentsam_github_create_repo',
           'agentsam_github_delete',
           'agentsam_github_delete_branch',
           'agentsam_github_issue',
           'agentsam_github_patch',
           'agentsam_github_pr',
           'agentsam_github_pr_create',
           'agentsam_github_pr_merge',
           'agentsam_github_pr_update',
           'agentsam_github_write'
         ) THEN 'high'
         ELSE 'low'
       END,
       requires_approval = CASE
         WHEN tool_name IN (
           'agentsam_github_comment_create',
           'agentsam_github_commit_status_set',
           'agentsam_github_commit_tree',
           'agentsam_github_create_branch',
           'agentsam_github_create_repo',
           'agentsam_github_delete',
           'agentsam_github_delete_branch',
           'agentsam_github_issue',
           'agentsam_github_patch',
           'agentsam_github_pr',
           'agentsam_github_pr_create',
           'agentsam_github_pr_merge',
           'agentsam_github_pr_update',
           'agentsam_github_write'
         ) THEN 1
         ELSE 0
       END,
       updated_at = unixepoch(),
       updated_at_unix = unixepoch()
 WHERE tool_name LIKE 'agentsam_github_%'
   AND is_active = 1
   AND EXISTS (SELECT 1 FROM agentsam_plugins WHERE plugin_key = 'github');

-- These are AgentSam capability lanes, not the GitHub App's granted
-- repository permissions. The actual provider permissions are synchronized
-- from GitHub into the installation snapshot.
UPDATE agentsam_plugins
   SET capabilities_json = '["github.read","github.write"]',
       updated_at = unixepoch()
 WHERE plugin_key = 'github';

-- Correct only the active AgentSam Local Studio GitHub grant. Do not rewrite
-- grants for another account, the separate InnerAnimalMedia GitHub App, or the
-- disabled legacy Local Studio installation. App permissions come from
-- installation snapshots, never from the user's OAuth scopes.
UPDATE agentsam_plugin_oauth_grants
   SET metadata_json = json_set(
         CASE WHEN json_valid(metadata_json) = 1 AND json_type(metadata_json) = 'object'
              THEN metadata_json ELSE '{}' END,
         '$.identity_source', 'github_user_oauth',
         '$.scope_provenance', 'legacy_unverified',
         '$.app_permissions_source', 'github_app_installation_api'
       ),
       updated_at = unixepoch()
 WHERE provider_key = 'github'
   AND account_id = 'au_871d920d1233cbd1'
   AND installation_id = 'pinst_320042539e52b02b'
   AND client_id = 'Iv23likfrsHDFXHiiXAK'
   AND revoked_at IS NULL
   AND json_valid(metadata_json) = 1
   AND json_extract(metadata_json, '$.scope_provenance') = 'github_installation_permissions';

-- The provider webhook registration is the account-owned configuration
-- record. Delivery history remains in agentsam_webhook_events.
CREATE INDEX IF NOT EXISTS idx_agentsam_webhooks_github_app_registration
  ON agentsam_webhooks(provider, provider_resource_id, provider_webhook_id);

-- Backfill the already verified GitHub App subscription from the exact signed
-- installation payload and the webhook registration shown in GitHub settings.
UPDATE agentsam_webhooks
   SET events_json = COALESCE((
         SELECT json_extract(e.payload_json, '$.installation.events')
           FROM agentsam_webhook_events e
          WHERE e.provider = 'github'
            AND e.signature_valid = 1
            AND e.event_type = 'installation'
            AND json_valid(e.payload_json) = 1
            AND CAST(json_extract(e.payload_json, '$.installation.app_id') AS TEXT) = agentsam_webhooks.provider_resource_id
          ORDER BY e.received_at_unix DESC
          LIMIT 1
       ), events_json),
       status = CASE WHEN EXISTS (
         SELECT 1 FROM agentsam_webhook_events e
          WHERE e.provider = 'github' AND e.signature_valid = 1
            AND e.event_type = 'installation'
            AND json_valid(e.payload_json) = 1
            AND CAST(json_extract(e.payload_json, '$.installation.app_id') AS TEXT) = agentsam_webhooks.provider_resource_id
       ) THEN 'active' ELSE status END,
       last_verified_at_unix = COALESCE((
         SELECT MAX(e.received_at_unix)
           FROM agentsam_webhook_events e
          WHERE e.provider = 'github' AND e.signature_valid = 1
            AND e.event_type = 'installation'
            AND json_valid(e.payload_json) = 1
            AND CAST(json_extract(e.payload_json, '$.installation.app_id') AS TEXT) = agentsam_webhooks.provider_resource_id
       ), last_verified_at_unix),
       last_event_at_unix = COALESCE((
         SELECT MAX(e.received_at_unix)
           FROM agentsam_webhook_events e
          WHERE e.provider = 'github' AND e.signature_valid = 1
            AND json_valid(e.payload_json) = 1
            AND (
              CAST(json_extract(e.payload_json, '$.installation.app_id') AS TEXT) = agentsam_webhooks.provider_resource_id
              OR CAST(json_extract(e.payload_json, '$.installation.id') AS TEXT) = '179512083'
            )
       ), last_event_at_unix),
       last_error_code = NULL,
       last_error_message = NULL,
       metadata_json = json_set(
         CASE WHEN json_valid(metadata_json) = 1 AND json_type(metadata_json) = 'object'
              THEN metadata_json ELSE '{}' END,
         '$.direction', 'inbound',
         '$.app_id', 5151862,
         '$.hook_id', '690520449',
         '$.subscription_verification', 'signed_delivery_verified',
         '$.installation_mapping', 'registration_backfilled_pending_replay'
       ),
       updated_at_unix = unixepoch()
 WHERE provider = 'github'
   AND provider_resource_id = '5151862'
   AND provider_webhook_id = '690520449'
   AND endpoint_url = 'https://agentsam.inneranimalmedia.com/api/webhooks/github'
   AND account_id IS NOT NULL;

-- Four signed deliveries can be tied to the confirmed AgentSam App
-- installation (app 5151862 / installation 179512083). The security-advisory
-- event has no App or installation identity and must remain unassigned.
UPDATE agentsam_webhook_events
   SET account_id = (
         SELECT h.account_id FROM agentsam_webhooks h
          WHERE h.provider = 'github'
            AND h.provider_resource_id = '5151862'
            AND h.provider_webhook_id = '690520449'
            AND h.endpoint_url = 'https://agentsam.inneranimalmedia.com/api/webhooks/github'
          LIMIT 1
       ),
       tenant_id = (
         SELECT h.account_id FROM agentsam_webhooks h
          WHERE h.provider = 'github'
            AND h.provider_resource_id = '5151862'
            AND h.provider_webhook_id = '690520449'
            AND h.endpoint_url = 'https://agentsam.inneranimalmedia.com/api/webhooks/github'
          LIMIT 1
       ),
       webhook_id = (
         SELECT h.id FROM agentsam_webhooks h
          WHERE h.provider = 'github'
            AND h.provider_resource_id = '5151862'
            AND h.provider_webhook_id = '690520449'
            AND h.endpoint_url = 'https://agentsam.inneranimalmedia.com/api/webhooks/github'
          LIMIT 1
       ),
       headers_json = json_set(
         CASE WHEN json_valid(headers_json) = 1 AND json_type(headers_json) = 'object'
              THEN headers_json ELSE '{}' END,
         '$."x-github-hook-id"', '690520449'
       ),
       metadata_json = json_set(
         CASE WHEN json_valid(metadata_json) = 1 AND json_type(metadata_json) = 'object'
              THEN metadata_json ELSE '{}' END,
         '$.hook_id', '690520449',
         '$.app_id', 5151862,
         '$.account_resolution', 'webhook_registration_backfill',
         '$.recovered_from_unassigned', 1
       )
 WHERE provider = 'github'
   AND account_id IS NULL
   AND json_valid(metadata_json) = 1
   AND json_extract(metadata_json, '$.receiver') = 'github-app'
   AND json_valid(payload_json) = 1
   AND (
     CAST(json_extract(payload_json, '$.installation.app_id') AS TEXT) = '5151862'
     OR CAST(json_extract(payload_json, '$.installation.id') AS TEXT) = '179512083'
   )
   AND EXISTS (
     SELECT 1 FROM agentsam_webhooks h
      WHERE h.provider = 'github'
        AND h.provider_resource_id = '5151862'
        AND h.provider_webhook_id = '690520449'
        AND h.endpoint_url = 'https://agentsam.inneranimalmedia.com/api/webhooks/github'
        AND h.account_id IS NOT NULL
   );
