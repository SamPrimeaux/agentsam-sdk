-- agentsam-engine: d1
-- Rollback for 1484: restore the previous short aliases (exact canonical values only).
UPDATE agentsam_tool_capabilities SET operations_json='["read"]'   WHERE tool_id='ast_rc_fs_read'  AND operations_json='["filesystem.read"]';
UPDATE agentsam_tool_capabilities SET operations_json='["write"]'  WHERE tool_id='ast_rc_fs_write' AND operations_json='["filesystem.write"]';
UPDATE agentsam_tool_capabilities SET operations_json='["patch"]'  WHERE tool_id='ast_rc_fs_edit'  AND operations_json='["filesystem.patch"]';
UPDATE agentsam_tool_capabilities SET operations_json='["list"]'   WHERE tool_id='ast_rc_fs_list'  AND operations_json='["filesystem.list"]';
UPDATE agentsam_tool_capabilities SET operations_json='["mkdir"]'  WHERE tool_id='ast_rc_fs_mkdir' AND operations_json='["filesystem.mkdir"]';
UPDATE agentsam_tool_capabilities SET operations_json='["rename"]' WHERE tool_id='ast_rc_fs_move'  AND operations_json='["filesystem.rename"]';
