-- agentsam-engine: d1
-- Google Gmail MCP is the provider-managed toolset for the existing Google Gmail plugin.
-- Keep the plugin OAuth-owned; Google hosts the stateless MCP endpoint.
-- Capabilities remain sourced from agentsam_capabilities and policies from agentsam_tool_policy.

UPDATE agentsam_plugins
SET
  endpoint_url = 'https://gmailmcp.googleapis.com/mcp/v1',
  transport = 'remote_jsonrpc',
  oauth_connect_url = '/api/work/gmail/oauth/start',
  capabilities_json = (
    SELECT json_group_array(capability_key)
    FROM agentsam_capabilities
    WHERE domain = 'email' AND is_active = 1
  ),
  tool_lanes_json = json('["mcp"]'),
  health_strategy = 'oauth_probe',
  config_json = json_set(
    CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
    '$.provider_toolset', 'google_gmail_mcp',
    '$.mcp', json('{"protocol_version":"2026-07-28","transport":"stateless_streamable_http","elicitation":"form"}'),
    '$.oauth_permissions.default_scopes', json('["openid","email","profile","https://www.googleapis.com/auth/gmail.readonly","https://www.googleapis.com/auth/gmail.compose","https://www.googleapis.com/auth/gmail.modify","https://www.googleapis.com/auth/gmail.send","https://www.googleapis.com/auth/gmail.settings.basic"]'),
    '$.oauth_permissions.required_scopes', json('["openid","email","https://www.googleapis.com/auth/gmail.readonly","https://www.googleapis.com/auth/gmail.compose","https://www.googleapis.com/auth/gmail.modify","https://www.googleapis.com/auth/gmail.send","https://www.googleapis.com/auth/gmail.settings.basic"]'),
    '$.oauth_permissions.available_scopes', json('["https://www.googleapis.com/auth/gmail.readonly","https://www.googleapis.com/auth/gmail.compose","https://www.googleapis.com/auth/gmail.modify","https://www.googleapis.com/auth/gmail.send","https://www.googleapis.com/auth/gmail.settings.basic","https://mail.google.com/"]')
  ),
  metadata_json = json_set(
    CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
    '$.provider_managed_toolset', 'google_gmail_mcp',
    '$.mcp_protocol_version', '2026-07-28',
    '$.mcp_elicitation', 'form'
  ),
  updated_at = unixepoch()
WHERE plugin_key = 'google-gmail'
  AND provider_key = 'google_gmail'
  AND plugin_kind = 'oauth';

UPDATE agentsam_tools
SET
  handler_key = substr(tool_name, length('agentsam_gmail_mcp_') + 1),
  handler_config = json_set(
    CASE WHEN json_valid(handler_config) THEN handler_config ELSE '{}' END,
    '$.provider', 'google_gmail',
    '$.remote_tool', substr(tool_name, length('agentsam_gmail_mcp_') + 1),
    '$.dispatch_target_override', 'mcp'
  ),
  mcp_service_url = 'https://gmailmcp.googleapis.com/mcp/v1',
  updated_at = unixepoch()
WHERE plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'google-gmail')
  AND tool_name LIKE 'agentsam_gmail_mcp_%';

UPDATE agentsam_tool_policy
SET
  dispatch_target = 'mcp',
  connector_access_class = CASE
    WHEN tool_id IN (
      SELECT id FROM agentsam_tools
      WHERE plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'google-gmail')
        AND tool_name IN (
          'agentsam_gmail_mcp_apply_sensitive_message_label',
          'agentsam_gmail_mcp_apply_sensitive_thread_label',
          'agentsam_gmail_mcp_create_draft',
          'agentsam_gmail_mcp_create_filter',
          'agentsam_gmail_mcp_create_label',
          'agentsam_gmail_mcp_forward',
          'agentsam_gmail_mcp_label_message',
          'agentsam_gmail_mcp_label_thread',
          'agentsam_gmail_mcp_mark_message_spam',
          'agentsam_gmail_mcp_mark_thread_spam',
          'agentsam_gmail_mcp_reply',
          'agentsam_gmail_mcp_send_message',
          'agentsam_gmail_mcp_trash_message',
          'agentsam_gmail_mcp_trash_thread',
          'agentsam_gmail_mcp_unlabel_message',
          'agentsam_gmail_mcp_unlabel_thread',
          'agentsam_gmail_mcp_unmark_message_spam',
          'agentsam_gmail_mcp_unmark_thread_spam',
          'agentsam_gmail_mcp_untrash_message',
          'agentsam_gmail_mcp_untrash_thread',
          'agentsam_gmail_mcp_update_draft',
          'agentsam_gmail_mcp_update_label',
          'agentsam_gmail_mcp_update_message_labels'
        )
    ) THEN 'write'
    ELSE 'read'
  END,
  requires_approval = 0,
  requires_confirmation = 0,
  oauth_visible = 1,
  connector_visible = 1,
  updated_at = unixepoch()
WHERE tool_id IN (
  SELECT id FROM agentsam_tools
  WHERE plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'google-gmail')
    AND tool_name LIKE 'agentsam_gmail_mcp_%'
);

UPDATE agentsam_tools
SET capability_key = 'email.modify', updated_at = unixepoch()
WHERE plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'google-gmail')
  AND tool_name = 'agentsam_gmail_mcp_create_label';

UPDATE agentsam_tool_capabilities
SET capability_key = 'email.modify'
WHERE tool_id = (
  SELECT id FROM agentsam_tools
  WHERE plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'google-gmail')
    AND tool_name = 'agentsam_gmail_mcp_create_label'
)
AND capability_key = 'email.draft';
