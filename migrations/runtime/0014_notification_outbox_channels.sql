-- Align hosts whose notification_outbox predates the imessage/push channels.
-- Fresh installs already get the right CHECK from 0010; this rebuild is only for
-- hosts that applied an older shape (the table is rebuilt, rows are preserved).
PRAGMA foreign_keys = OFF;
DROP INDEX IF EXISTS idx_notification_outbox_account_status_created;
DROP INDEX IF EXISTS idx_notification_outbox_recipient_status_created;
DROP INDEX IF EXISTS idx_notification_outbox_status_priority;
DROP INDEX IF EXISTS idx_notification_outbox_event_type;
ALTER TABLE notification_outbox RENAME TO notification_outbox_old;
CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY DEFAULT ('nox_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL,
  recipient_account_id TEXT,
  channel TEXT NOT NULL
    CHECK (channel IN ('email','system','push','imessage','sms','webhook')),
  to_address TEXT,
  subject TEXT,
  body_text TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','queued','sent','failed','cancelled')),
  priority INTEGER NOT NULL DEFAULT 3,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  last_error TEXT,
  source_table TEXT,
  source_id TEXT,
  event_type TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  cicd_run_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
INSERT INTO notification_outbox SELECT * FROM notification_outbox_old;
DROP TABLE notification_outbox_old;
CREATE INDEX idx_notification_outbox_account_status_created ON notification_outbox (account_id, status, created_at DESC);
CREATE INDEX idx_notification_outbox_recipient_status_created ON notification_outbox (recipient_account_id, status, created_at DESC);
CREATE INDEX idx_notification_outbox_status_priority ON notification_outbox (status, priority, created_at);
CREATE INDEX idx_notification_outbox_event_type ON notification_outbox (event_type) WHERE event_type IS NOT NULL;
PRAGMA foreign_keys = ON;
