-- pty_slot multiplexes PTY tabs on one connection/daemon (slot_0, slot_1, ...).
-- It was dropped in the prod-only terminal_sessions revision; empty table
-- was not evidence of no intent. Restore it so code and schema agree.
ALTER TABLE terminal_sessions ADD COLUMN pty_slot TEXT NOT NULL DEFAULT 'primary';
