-- agentsam-engine: d1
-- Capture Workers AI cache evidence and neuron-rate estimates in the existing
-- account-owned model usage ledger. Cloudflare's binding does not expose an
-- invoice-confirmed per-request charge; cost_usd remains explicitly estimated
-- through cost_basis and neuron_estimate_status.

CREATE TABLE IF NOT EXISTS agentsam_usage_events (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  agent_run_id TEXT,
  conversation_id TEXT,
  session_id TEXT,
  repository_id TEXT,
  source_client TEXT,
  usage_kind TEXT NOT NULL DEFAULT 'model',
  provider TEXT NOT NULL,
  model_key TEXT NOT NULL,
  model_call_index INTEGER,
  provider_request_id TEXT,
  requested_service_tier TEXT,
  actual_service_tier TEXT,
  mode TEXT,
  event_type TEXT NOT NULL DEFAULT 'model',
  routing_arm_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  cached_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cached_input_tokens >= 0),
  cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  reasoning_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reasoning_tokens >= 0),
  total_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  cost_usd REAL NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  cost_basis TEXT,
  duration_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'ok',
  error_code TEXT,
  reason TEXT,
  ref_table TEXT,
  ref_id TEXT,
  created_at_unix INTEGER NOT NULL DEFAULT (unixepoch())
);

ALTER TABLE agentsam_usage_events ADD COLUMN input_neurons REAL NOT NULL DEFAULT 0;
ALTER TABLE agentsam_usage_events ADD COLUMN cached_input_neurons REAL NOT NULL DEFAULT 0;
ALTER TABLE agentsam_usage_events ADD COLUMN output_neurons REAL NOT NULL DEFAULT 0;
ALTER TABLE agentsam_usage_events ADD COLUMN cache_savings_neurons REAL NOT NULL DEFAULT 0;
ALTER TABLE agentsam_usage_events ADD COLUMN total_neurons REAL NOT NULL DEFAULT 0;
ALTER TABLE agentsam_usage_events ADD COLUMN conversion_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agentsam_usage_events ADD COLUMN neuron_estimate_status TEXT NOT NULL DEFAULT 'unreported';
ALTER TABLE agentsam_usage_events ADD COLUMN neuron_pricing_source TEXT;
ALTER TABLE agentsam_usage_events ADD COLUMN neuron_pricing_as_of TEXT;
ALTER TABLE agentsam_usage_events ADD COLUMN session_affinity_hash TEXT;
ALTER TABLE agentsam_usage_events ADD COLUMN requires_paid_billing_method INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_agentsam_usage_events_workers_ai_account_time
  ON agentsam_usage_events(account_id, provider, created_at_unix);
CREATE INDEX IF NOT EXISTS idx_agentsam_usage_events_workers_ai_model_time
  ON agentsam_usage_events(account_id, provider, model_key, created_at_unix);
