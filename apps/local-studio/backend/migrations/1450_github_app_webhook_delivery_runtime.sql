-- agentsam-engine: d1
-- GitHub App deliveries that are correctly signed but cannot yet be mapped to
-- an account remain visible as unassigned events. Keep their delivery IDs
-- idempotent without assigning them to a fabricated account or tenant.

CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_webhook_events_unassigned_dedupe
  ON agentsam_webhook_events(provider, dedupe_key)
  WHERE account_id IS NULL AND dedupe_key IS NOT NULL;

-- Account-scoped provider delivery history is the current read authority.
-- The legacy webhook_endpoints counters are intentionally not updated.
CREATE INDEX IF NOT EXISTS idx_agentsam_webhook_events_account_provider_received
  ON agentsam_webhook_events(account_id, provider, received_at_unix DESC);
