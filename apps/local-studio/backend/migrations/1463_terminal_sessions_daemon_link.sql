-- agentsam-engine: d1
-- 1463: Link account terminal sessions to their daemon PTY sessions.
-- terminal_sessions rows are created when the worker creates a daemon PTY
-- session (terminal-sessions.js); without the daemon session id the worker
-- cannot status, reattach, or close the right PTY. Nullable so pre-existing
-- rows stay valid; new rows always set it.

ALTER TABLE terminal_sessions ADD COLUMN daemon_session_id TEXT;

CREATE INDEX IF NOT EXISTS terminal_sessions_daemon_session_idx
  ON terminal_sessions(account_id,connection_id,daemon_session_id);
