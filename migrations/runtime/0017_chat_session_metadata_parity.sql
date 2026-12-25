-- Add the remaining columns of the canonical hosted session contract (D1 1377).
-- Existing local-only columns and nullable account_id support offline sessions.
-- Never replay the historical D1 conversion/destructive migration on a project DB.
ALTER TABLE agentsam_chat_sessions ADD COLUMN latest_digest_r2_key TEXT;
ALTER TABLE agentsam_chat_sessions ADD COLUMN digest_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agentsam_chat_sessions ADD COLUMN last_compacted_at INTEGER;
ALTER TABLE agentsam_chat_sessions ADD COLUMN is_starred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agentsam_chat_sessions ADD COLUMN r2_messages_key TEXT;
ALTER TABLE agentsam_chat_sessions ADD COLUMN r2_meta_key TEXT;
ALTER TABLE agentsam_chat_sessions ADD COLUMN total_tokens_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agentsam_chat_sessions ADD COLUMN total_tokens_out INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agentsam_chat_sessions ADD COLUMN last_turn_error TEXT;
ALTER TABLE agentsam_chat_sessions ADD COLUMN artifact_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agentsam_chat_sessions ADD COLUMN expires_at INTEGER;
ALTER TABLE agentsam_chat_sessions ADD COLUMN state_changed_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agentsam_chat_sessions ADD COLUMN storage_bytes INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_chat_sessions_account_updated ON agentsam_chat_sessions(account_id, state, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_sessions_conversation_account ON agentsam_chat_sessions(conversation_id, account_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_parent ON agentsam_chat_sessions(parent_conversation_id) WHERE parent_conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_chat_sessions_expires ON agentsam_chat_sessions(expires_at) WHERE expires_at IS NOT NULL;
UPDATE agentsam_chat_sessions SET session_kind='chat' WHERE session_kind='cli';
