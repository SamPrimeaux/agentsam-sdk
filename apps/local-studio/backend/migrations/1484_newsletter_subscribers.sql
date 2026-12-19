-- agentsam-engine: d1
-- Account-owned newsletter consent records.
CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  name TEXT,
  status TEXT NOT NULL CHECK (status IN ('subscribed','pending','unsubscribed','bounced','complained')),
  source TEXT NOT NULL,
  consent_evidence TEXT NOT NULL,
  consent_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  unsubscribed_at INTEGER,
  UNIQUE(account_id, email),
  CHECK (email = lower(trim(email))),
  CHECK (status != 'subscribed' OR consent_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS newsletter_subscribers_account_created
  ON newsletter_subscribers(account_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS newsletter_subscribers_account_status
  ON newsletter_subscribers(account_id, status);
