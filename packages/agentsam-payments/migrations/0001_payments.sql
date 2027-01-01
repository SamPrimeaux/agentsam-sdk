-- Payments v2. Additive only: creates new tables, touches nothing existing.
CREATE TABLE IF NOT EXISTS agentsam_payment_events (
  provider     TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  received_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  processed_at INTEGER,
  PRIMARY KEY (provider, event_id)
);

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
