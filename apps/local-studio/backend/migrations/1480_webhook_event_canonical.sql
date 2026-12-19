-- agentsam-engine: d1
-- Owner-approved clean slate; take a D1 Time Travel bookmark before applying.
-- Apply with coordinated deployment of the canonical event readers/writers.
DROP TABLE agentsam_webhook_events;
CREATE TABLE agentsam_webhook_events (
  id TEXT PRIMARY KEY DEFAULT ('whe_' || lower(hex(randomblob(8)))),
  account_id TEXT,
  user_id TEXT,
  webhook_id TEXT,
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  provider_event_id TEXT,
  provider_object_id TEXT,
  dedupe_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK(status IN ('received','processed','failed','ignored','no_consumer')),
  signature_valid INTEGER NOT NULL DEFAULT 0 CHECK(signature_valid IN (0, 1)),
  workflow_run_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT,
  headers_json TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  error_message TEXT,
  provider_created_at_unix INTEGER,
  received_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  processed_at_unix INTEGER,
  payload_expires_at_unix INTEGER,
  expires_at_unix INTEGER
);
CREATE UNIQUE INDEX idx_agentsam_webhook_events_dedupe ON agentsam_webhook_events(account_id, provider, dedupe_key);
CREATE UNIQUE INDEX idx_agentsam_webhook_events_unassigned_dedupe ON agentsam_webhook_events(provider, dedupe_key) WHERE account_id IS NULL;
CREATE INDEX idx_agentsam_webhook_events_account_provider_received ON agentsam_webhook_events(account_id, provider, received_at_unix DESC);
CREATE INDEX idx_agentsam_webhook_events_webhook_received ON agentsam_webhook_events(account_id, webhook_id, received_at_unix DESC);
CREATE INDEX idx_webhook_events_status_received ON agentsam_webhook_events(status, received_at_unix DESC);
CREATE INDEX idx_webhook_events_provider_type_received ON agentsam_webhook_events(provider, event_type, received_at_unix DESC);
CREATE INDEX idx_webhook_events_provider_event ON agentsam_webhook_events(account_id,provider,provider_event_id);
CREATE INDEX idx_webhook_events_payload_expiry ON agentsam_webhook_events(account_id,payload_expires_at_unix);
CREATE INDEX idx_webhook_events_expiry ON agentsam_webhook_events(account_id,expires_at_unix);

-- The webhook runtime already uses this service identity as the user_secrets FK.
INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES ('agentsam-webhooks','AgentSam Webhooks','other','{"credential_storage":"user_secrets","internal":true}',unixepoch())
ON CONFLICT(service_name) DO NOTHING;
