-- agentsam-engine: d1
-- Completes Google's 30-tool Gmail MCP set in the EXISTING registry (12 rows already present).
-- Adds the 18 missing provider tools, their policies and capabilities, one settings capability for
-- filters (gmail.settings.basic), and the per-connection endpoint catalog on the plugin config.
-- Descriptions/schemas are placeholders that syncGoogleGmailMcpTools overwrites from Google's tools/list.
-- Approval is provider-driven (input_required -> approval_required -> ALLOW_ONCE); policy rows stay at 0
-- exactly like 1485.

INSERT INTO agentsam_capabilities (capability_key, domain, verb, description, is_mutating, is_active)
VALUES ('email.settings', 'email', 'settings', 'Read or change mailbox settings such as filters.', 1, 1)
ON CONFLICT(capability_key) DO UPDATE SET is_active = 1, updated_at = unixepoch();

WITH v(remote_tool, description, risk_level, capability_key, requires_approval, access_class) AS (VALUES
  ('get_draft','Gets a single Gmail draft by id.','low','email.read',0,'read'),
  ('get_message','Gets a single Gmail message by id.','low','email.read',0,'read'),
  ('list_filters','Lists the Gmail filters of the mailbox.','low','email.settings',0,'read'),
  ('create_filter','Creates a Gmail filter.','high','email.settings',1,'write'),
  ('update_draft','Replaces the content of an existing Gmail draft.','high','email.draft',1,'write'),
  ('send_message','Sends an email message.','high','email.send',1,'write'),
  ('reply','Replies to an existing message.','high','email.send',1,'write'),
  ('forward','Forwards an existing message.','high','email.send',1,'write'),
  ('update_label','Updates an existing Gmail label.','high','email.modify',1,'write'),
  ('update_message_labels','Adds and removes labels on a message in one call.','medium','email.modify',0,'write'),
  ('mark_message_spam','Marks a message as spam.','high','email.modify',1,'write'),
  ('mark_thread_spam','Marks a thread as spam.','high','email.modify',1,'write'),
  ('unmark_message_spam','Removes the spam mark from a message.','high','email.modify',1,'write'),
  ('unmark_thread_spam','Removes the spam mark from a thread.','high','email.modify',1,'write'),
  ('trash_message','Moves a message to Trash.','high','email.modify',1,'write'),
  ('trash_thread','Moves a thread to Trash.','high','email.modify',1,'write'),
  ('untrash_message','Restores a message from Trash.','high','email.modify',1,'write'),
  ('untrash_thread','Restores a thread from Trash.','high','email.modify',1,'write')
)
INSERT INTO agentsam_tools (
  tool_name, display_name, tool_category, handler_type, description, input_schema,
  mcp_service_url, handler_config, intent_tags, modes_json, risk_level, requires_approval,
  requires_confirmation, is_global, tool_key, capability_key, handler_key, task_type, domain,
  capability_tier, oauth_visible, dispatch_target, caller_policy, sort_priority,
  connector_visible, connector_priority, connector_access_class, plugin_key, plugin_id
)
SELECT
  'agentsam_gmail_mcp_' || remote_tool,
  'Gmail ' || replace(remote_tool, '_', ' '),
  'gmail.official', 'mcp', description,
  '{"type":"object","properties":{}}',
  'https://gmailmcp.googleapis.com/mcp/v1',
  json_object('provider','google_gmail','remote_tool',remote_tool,'operation',remote_tool,'dispatch_target_override','mcp'),
  '[]', '["agent","multitask"]', risk_level, requires_approval,
  0, 1, 'agentsam_gmail_mcp_' || remote_tool, capability_key, remote_tool, 'tool_use', 'email',
  'common', 1, 'mcp', '["direct"]', 50,
  1, 50, access_class, 'google-gmail', (SELECT id FROM agentsam_plugins WHERE plugin_key = 'google-gmail')
FROM v
WHERE true
ON CONFLICT(tool_name) DO UPDATE SET
  handler_key = excluded.handler_key,
  capability_key = excluded.capability_key,
  plugin_id = excluded.plugin_id,
  plugin_key = excluded.plugin_key,
  updated_at = unixepoch();

INSERT INTO agentsam_tool_policy (
  tool_id, risk_level, requires_approval, requires_confirmation, dispatch_target,
  oauth_visible, connector_visible, connector_priority, connector_access_class
)
SELECT id, risk_level, 0, 0, 'mcp', 1, 1, 50, connector_access_class
FROM agentsam_tools
WHERE tool_name IN ('agentsam_gmail_mcp_get_draft','agentsam_gmail_mcp_get_message','agentsam_gmail_mcp_list_filters','agentsam_gmail_mcp_create_filter','agentsam_gmail_mcp_update_draft','agentsam_gmail_mcp_send_message','agentsam_gmail_mcp_reply','agentsam_gmail_mcp_forward','agentsam_gmail_mcp_update_label','agentsam_gmail_mcp_update_message_labels','agentsam_gmail_mcp_mark_message_spam','agentsam_gmail_mcp_mark_thread_spam','agentsam_gmail_mcp_unmark_message_spam','agentsam_gmail_mcp_unmark_thread_spam','agentsam_gmail_mcp_trash_message','agentsam_gmail_mcp_trash_thread','agentsam_gmail_mcp_untrash_message','agentsam_gmail_mcp_untrash_thread')
ON CONFLICT(tool_id) DO UPDATE SET
  dispatch_target = 'mcp', requires_approval = 0, requires_confirmation = 0,
  connector_access_class = excluded.connector_access_class, updated_at = unixepoch();

DELETE FROM agentsam_tool_capabilities
WHERE tool_id IN (SELECT id FROM agentsam_tools WHERE tool_name IN ('agentsam_gmail_mcp_get_draft','agentsam_gmail_mcp_get_message','agentsam_gmail_mcp_list_filters','agentsam_gmail_mcp_create_filter','agentsam_gmail_mcp_update_draft','agentsam_gmail_mcp_send_message','agentsam_gmail_mcp_reply','agentsam_gmail_mcp_forward','agentsam_gmail_mcp_update_label','agentsam_gmail_mcp_update_message_labels','agentsam_gmail_mcp_mark_message_spam','agentsam_gmail_mcp_mark_thread_spam','agentsam_gmail_mcp_unmark_message_spam','agentsam_gmail_mcp_unmark_thread_spam','agentsam_gmail_mcp_trash_message','agentsam_gmail_mcp_trash_thread','agentsam_gmail_mcp_untrash_message','agentsam_gmail_mcp_untrash_thread'));
INSERT INTO agentsam_tool_capabilities (tool_id, capability_key, requirement_type, is_primary)
SELECT id, capability_key, 'required', 1 FROM agentsam_tools WHERE tool_name IN ('agentsam_gmail_mcp_get_draft','agentsam_gmail_mcp_get_message','agentsam_gmail_mcp_list_filters','agentsam_gmail_mcp_create_filter','agentsam_gmail_mcp_update_draft','agentsam_gmail_mcp_send_message','agentsam_gmail_mcp_reply','agentsam_gmail_mcp_forward','agentsam_gmail_mcp_update_label','agentsam_gmail_mcp_update_message_labels','agentsam_gmail_mcp_mark_message_spam','agentsam_gmail_mcp_mark_thread_spam','agentsam_gmail_mcp_unmark_message_spam','agentsam_gmail_mcp_unmark_thread_spam','agentsam_gmail_mcp_trash_message','agentsam_gmail_mcp_trash_thread','agentsam_gmail_mcp_untrash_message','agentsam_gmail_mcp_untrash_thread');

UPDATE agentsam_plugins
SET
  capabilities_json = (
    SELECT json_group_array(capability_key) FROM agentsam_capabilities WHERE domain = 'email' AND is_active = 1
  ),
  config_json = json_set(
    CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
    '$.mcp.endpoints', json('{"default":"https://gmailmcp.googleapis.com/mcp/v1","unattended":"https://gmailmcp.googleapis.com/mcp/v1self"}')
  ),
  updated_at = unixepoch()
WHERE plugin_key = 'google-gmail' AND provider_key = 'google_gmail' AND plugin_kind = 'oauth';
