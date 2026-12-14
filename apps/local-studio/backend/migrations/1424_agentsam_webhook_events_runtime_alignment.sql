-- agentsam-engine: d1
-- The webhook event writer already uses this durable, account-scoped ledger
-- contract. Add its newer delivery/idempotency fields without replacing the
-- historic event rows or their workflow/endpoint metadata.
ALTER TABLE agentsam_webhook_events ADD COLUMN webhook_id TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN provider_event_id TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN provider_object_id TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN dedupe_key TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE agentsam_webhook_events ADD COLUMN payload_json TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN headers_json TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN error_code TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN error_message TEXT;
ALTER TABLE agentsam_webhook_events ADD COLUMN provider_created_at_unix INTEGER;
ALTER TABLE agentsam_webhook_events ADD COLUMN payload_expires_at_unix INTEGER;
ALTER TABLE agentsam_webhook_events ADD COLUMN expires_at_unix INTEGER;

-- The original global provider/event index would collide when separate
-- accounts receive the same provider event identifier. New writes are unique
-- within their owning account. Existing unowned historical rows are preserved.
DROP INDEX IF EXISTS idx_webhook_events_provider_event_id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_events_account_provider_event_id
  ON agentsam_webhook_events(account_id, provider, event_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_webhook_events_dedupe
  ON agentsam_webhook_events(account_id, provider, dedupe_key);

CREATE INDEX IF NOT EXISTS idx_agentsam_webhook_events_webhook_received
  ON agentsam_webhook_events(account_id, webhook_id, received_at_unix DESC);
