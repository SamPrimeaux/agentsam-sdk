-- agentsam-engine: d1
-- Rollback for 1486_google_gmail_mcp_all_tools.sql.
-- Prod pre-state (captured 2026-12-18): 12 agentsam_gmail_mcp_* tools+policies, no email.settings capability,
-- plugin capabilities_json = ["email.read","email.draft","email.modify","email.send"], mcp config without "endpoints".
DELETE FROM agentsam_tool_capabilities
WHERE tool_id IN (SELECT id FROM agentsam_tools WHERE tool_name IN ('agentsam_gmail_mcp_get_draft','agentsam_gmail_mcp_get_message','agentsam_gmail_mcp_list_filters','agentsam_gmail_mcp_create_filter','agentsam_gmail_mcp_update_draft','agentsam_gmail_mcp_send_message','agentsam_gmail_mcp_reply','agentsam_gmail_mcp_forward','agentsam_gmail_mcp_update_label','agentsam_gmail_mcp_update_message_labels','agentsam_gmail_mcp_mark_message_spam','agentsam_gmail_mcp_mark_thread_spam','agentsam_gmail_mcp_unmark_message_spam','agentsam_gmail_mcp_unmark_thread_spam','agentsam_gmail_mcp_trash_message','agentsam_gmail_mcp_trash_thread','agentsam_gmail_mcp_untrash_message','agentsam_gmail_mcp_untrash_thread'));
DELETE FROM agentsam_tool_policy
WHERE tool_id IN (SELECT id FROM agentsam_tools WHERE tool_name IN ('agentsam_gmail_mcp_get_draft','agentsam_gmail_mcp_get_message','agentsam_gmail_mcp_list_filters','agentsam_gmail_mcp_create_filter','agentsam_gmail_mcp_update_draft','agentsam_gmail_mcp_send_message','agentsam_gmail_mcp_reply','agentsam_gmail_mcp_forward','agentsam_gmail_mcp_update_label','agentsam_gmail_mcp_update_message_labels','agentsam_gmail_mcp_mark_message_spam','agentsam_gmail_mcp_mark_thread_spam','agentsam_gmail_mcp_unmark_message_spam','agentsam_gmail_mcp_unmark_thread_spam','agentsam_gmail_mcp_trash_message','agentsam_gmail_mcp_trash_thread','agentsam_gmail_mcp_untrash_message','agentsam_gmail_mcp_untrash_thread'));
DELETE FROM agentsam_tools WHERE tool_name IN ('agentsam_gmail_mcp_get_draft','agentsam_gmail_mcp_get_message','agentsam_gmail_mcp_list_filters','agentsam_gmail_mcp_create_filter','agentsam_gmail_mcp_update_draft','agentsam_gmail_mcp_send_message','agentsam_gmail_mcp_reply','agentsam_gmail_mcp_forward','agentsam_gmail_mcp_update_label','agentsam_gmail_mcp_update_message_labels','agentsam_gmail_mcp_mark_message_spam','agentsam_gmail_mcp_mark_thread_spam','agentsam_gmail_mcp_unmark_message_spam','agentsam_gmail_mcp_unmark_thread_spam','agentsam_gmail_mcp_trash_message','agentsam_gmail_mcp_trash_thread','agentsam_gmail_mcp_untrash_message','agentsam_gmail_mcp_untrash_thread');
DELETE FROM agentsam_capabilities WHERE capability_key = 'email.settings';
UPDATE agentsam_plugins
SET capabilities_json = '["email.read","email.draft","email.modify","email.send"]',
    config_json = json_remove(config_json, '$.mcp.endpoints'),
    updated_at = unixepoch()
WHERE plugin_key = 'google-gmail' AND provider_key = 'google_gmail' AND plugin_kind = 'oauth';
