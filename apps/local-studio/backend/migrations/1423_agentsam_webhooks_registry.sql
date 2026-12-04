-- agentsam-engine: d1
-- Canonical, provider-agnostic registry for outbound webhook subscriptions.
-- Ownership is the authenticated account. Provider credentials and signing
-- secrets remain encrypted in user_secrets; this table stores opaque refs only.
CREATE TABLE IF NOT EXISTS agentsam_webhooks (
  id TEXT PRIMARY KEY DEFAULT ('awh_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  workspace_id TEXT,
  provider TEXT NOT NULL,
  provider_webhook_id TEXT,
  provider_resource_id TEXT,
  endpoint_url TEXT NOT NULL,
  events_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(events_json) AND json_type(events_json) = 'array'),
  connection_ref TEXT REFERENCES user_secrets(id) ON DELETE SET NULL,
  secret_ref TEXT REFERENCES user_secrets(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'disabled', 'failed', 'retired')),
  signature_header TEXT,
  signature_algorithm TEXT,
  last_verified_at_unix INTEGER,
  last_event_at_unix INTEGER,
  last_error_code TEXT,
  last_error_message TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at_unix INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Provider IDs are unique only within an account/provider pair. A provider may
-- legitimately issue the same opaque ID to two different customer accounts.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_webhooks_account_provider_external_id
  ON agentsam_webhooks(account_id, provider, provider_webhook_id)
  WHERE provider_webhook_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agentsam_webhooks_account_provider_status
  ON agentsam_webhooks(account_id, provider, status, updated_at_unix DESC);

CREATE INDEX IF NOT EXISTS idx_agentsam_webhooks_provider_resource_status
  ON agentsam_webhooks(provider, provider_resource_id, status);

CREATE INDEX IF NOT EXISTS idx_agentsam_webhooks_account_updated
  ON agentsam_webhooks(account_id, updated_at_unix DESC);
