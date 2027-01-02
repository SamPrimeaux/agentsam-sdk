-- Payments v2. Additive only: every statement is a no-op where the table exists.

-- Provider delivery log. Hosts that already keep one (AgentSam does) reuse it.
CREATE TABLE IF NOT EXISTS agentsam_webhook_events (
  id TEXT PRIMARY KEY DEFAULT ('whe_' || lower(hex(randomblob(8)))),
  account_id TEXT,
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  provider_event_id TEXT,
  provider_object_id TEXT,
  dedupe_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','processed','failed','ignored','no_consumer')),
  signature_valid INTEGER NOT NULL DEFAULT 0 CHECK (signature_valid IN (0, 1)),
  attempt_count INTEGER NOT NULL DEFAULT 1,
  error_code TEXT,
  provider_created_at_unix INTEGER,
  received_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  processed_at_unix INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_webhook_events_dedupe
  ON agentsam_webhook_events (account_id, provider, dedupe_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_webhook_events_unassigned_dedupe
  ON agentsam_webhook_events (provider, dedupe_key) WHERE account_id IS NULL;

-- Append-only. A balance is always SUM(amount_cents).
CREATE TABLE IF NOT EXISTS agentsam_credit_ledger (
  id           INTEGER PRIMARY KEY,
  account_id   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('purchase', 'reversal', 'usage')),
  ref          TEXT NOT NULL,
  payment_id   TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (kind, ref)
);

CREATE INDEX IF NOT EXISTS agentsam_credit_ledger_account ON agentsam_credit_ledger (account_id);
CREATE INDEX IF NOT EXISTS agentsam_credit_ledger_payment ON agentsam_credit_ledger (payment_id);
