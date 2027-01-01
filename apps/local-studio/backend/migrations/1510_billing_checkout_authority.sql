-- agentsam-engine: d1
-- Merchant billing identities and durable checkout attempts. Does not duplicate
-- Stripe subscriptions, invoices, usage or the existing prepaid credit ledger.
CREATE TABLE IF NOT EXISTS agentsam_billing_customer_links (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  provider TEXT NOT NULL CHECK(provider='stripe'),
  provider_account_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('test','live')),
  customer_id TEXT,
  customer_create_started INTEGER,
  attempt_id TEXT,
  attempt_quote TEXT,
  attempt_created INTEGER,
  checkout_session_id TEXT,
  subscription_id TEXT,
  subscription_status TEXT,
  entitlement_state TEXT CHECK(entitlement_state IN ('trial','paid','payment_required','inactive','risk_review')),
  risk_hold INTEGER NOT NULL DEFAULT 0 CHECK(risk_hold IN (0,1)),
  reconciliation_revision INTEGER NOT NULL DEFAULT 0,
  reconciled_at INTEGER,
  PRIMARY KEY(account_id,provider,provider_account_id,mode),
  UNIQUE(provider,provider_account_id,mode,customer_id)
);
