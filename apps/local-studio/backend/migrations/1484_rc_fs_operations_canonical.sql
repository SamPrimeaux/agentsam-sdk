-- agentsam-engine: d1
-- AgentSam RC filesystem tools: persist canonical filesystem.* operation ids.
-- Six records still carry short aliases in agentsam_tool_capabilities.operations_json;
-- the other three (remove/search/stat) are already canonical. Handlers are already
-- canonical (handler_type=filesystem). This touches operations_json only: capability_key
-- (file.read / file.write) is the grant vocabulary and is NOT changed, no scope is widened.
-- Idempotent: each UPDATE matches only the exact legacy value.

UPDATE agentsam_tool_capabilities SET operations_json='["filesystem.read"]'   WHERE tool_id='ast_rc_fs_read'  AND operations_json='["read"]';
UPDATE agentsam_tool_capabilities SET operations_json='["filesystem.write"]'  WHERE tool_id='ast_rc_fs_write' AND operations_json='["write"]';
UPDATE agentsam_tool_capabilities SET operations_json='["filesystem.patch"]'  WHERE tool_id='ast_rc_fs_edit'  AND operations_json='["patch"]';
UPDATE agentsam_tool_capabilities SET operations_json='["filesystem.list"]'   WHERE tool_id='ast_rc_fs_list'  AND operations_json='["list"]';
UPDATE agentsam_tool_capabilities SET operations_json='["filesystem.mkdir"]'  WHERE tool_id='ast_rc_fs_mkdir' AND operations_json='["mkdir"]';
UPDATE agentsam_tool_capabilities SET operations_json='["filesystem.rename"]' WHERE tool_id='ast_rc_fs_move'  AND operations_json='["rename"]';

-- Verify (read-only): expect 9 rows, every operations_json a single filesystem.* id.
-- SELECT tool_id, capability_key, operations_json FROM agentsam_tool_capabilities WHERE tool_id LIKE 'ast_rc_fs_%' ORDER BY tool_id;
