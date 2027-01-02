-- agentsam-engine: d1
-- Canonical Wave 1 financial kernel. Identical to the packaged migration.
-- An existing non-empty legacy ledger requires an explicit, reconciled cutover.
CREATE TABLE _financial_wave1_cutover_guard (row_count INTEGER NOT NULL CHECK(row_count=0));
INSERT INTO _financial_wave1_cutover_guard SELECT COUNT(*) FROM agentsam_credit_ledger;
DROP TABLE _financial_wave1_cutover_guard;

CREATE TABLE financial_ledger_accounts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  code TEXT NOT NULL CHECK(length(code) BETWEEN 1 AND 100),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  category TEXT NOT NULL CHECK(category IN ('asset','liability','equity','revenue','expense')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id,environment,currency,code),
  UNIQUE(account_id,environment,currency,id)
);
CREATE TABLE financial_journal_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 200),
  source_kind TEXT NOT NULL CHECK(length(source_kind) BETWEEN 1 AND 100),
  source_ref TEXT NOT NULL CHECK(length(source_ref) BETWEEN 1 AND 250),
  request_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','posted')),
  occurred_at INTEGER NOT NULL CHECK(typeof(occurred_at)='integer' AND occurred_at>0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  posted_at INTEGER,
  UNIQUE(account_id,environment,idempotency_key),
  UNIQUE(account_id,environment,currency,source_kind,source_ref),
  UNIQUE(account_id,environment,currency,id),
  CHECK((state='draft' AND posted_at IS NULL) OR (state='posted' AND posted_at IS NOT NULL))
);
CREATE TABLE financial_journal_postings (
  entry_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  currency TEXT NOT NULL,
  line INTEGER NOT NULL CHECK(typeof(line)='integer' AND line>=0),
  ledger_account_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK(side IN ('debit','credit')),
  amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor>0 AND amount_minor<=1000000000000),
  PRIMARY KEY(entry_id,line),
  FOREIGN KEY(account_id,environment,currency,entry_id) REFERENCES financial_journal_entries(account_id,environment,currency,id) ON DELETE RESTRICT,
  FOREIGN KEY(account_id,environment,currency,ledger_account_id) REFERENCES financial_ledger_accounts(account_id,environment,currency,id) ON DELETE RESTRICT
);
CREATE INDEX financial_postings_account ON financial_journal_postings(account_id,ledger_account_id,entry_id);
CREATE INDEX financial_journal_account_time ON financial_journal_entries(account_id,occurred_at,id);
CREATE TRIGGER financial_journal_insert_draft BEFORE INSERT ON financial_journal_entries
WHEN NEW.state<>'draft' BEGIN SELECT RAISE(ABORT,'journal_must_begin_draft'); END;
CREATE TRIGGER financial_journal_post_guard BEFORE UPDATE ON financial_journal_entries
WHEN OLD.state='draft' AND NEW.state='posted'
BEGIN
  SELECT CASE WHEN (SELECT COUNT(*) FROM financial_journal_postings WHERE entry_id=OLD.id)<2
    OR (SELECT COALESCE(SUM(CASE side WHEN 'debit' THEN amount_minor ELSE -amount_minor END),0)
        FROM financial_journal_postings WHERE entry_id=OLD.id)<>0
  THEN RAISE(ABORT,'journal_unbalanced') END;
  SELECT CASE WHEN NEW.id<>OLD.id OR NEW.account_id<>OLD.account_id OR NEW.environment<>OLD.environment OR NEW.currency<>OLD.currency
    OR NEW.idempotency_key<>OLD.idempotency_key OR NEW.source_kind<>OLD.source_kind
    OR NEW.source_ref<>OLD.source_ref OR NEW.request_fingerprint<>OLD.request_fingerprint OR NEW.occurred_at<>OLD.occurred_at
  THEN RAISE(ABORT,'journal_identity_immutable') END;
END;
CREATE TRIGGER financial_journal_no_update BEFORE UPDATE ON financial_journal_entries
WHEN OLD.state='posted' OR NEW.state='draft' BEGIN SELECT RAISE(ABORT,'journal_immutable'); END;
CREATE TRIGGER financial_journal_no_delete BEFORE DELETE ON financial_journal_entries
BEGIN SELECT RAISE(ABORT,'journal_immutable'); END;
CREATE TRIGGER financial_posting_draft_only BEFORE INSERT ON financial_journal_postings
WHEN NOT EXISTS(SELECT 1 FROM financial_journal_entries WHERE id=NEW.entry_id AND account_id=NEW.account_id AND environment=NEW.environment AND currency=NEW.currency AND state='draft')
BEGIN SELECT RAISE(ABORT,'journal_not_draft'); END;
CREATE TRIGGER financial_posting_no_update BEFORE UPDATE ON financial_journal_postings BEGIN SELECT RAISE(ABORT,'posting_immutable'); END;
CREATE TRIGGER financial_posting_no_delete BEFORE DELETE ON financial_journal_postings BEGIN SELECT RAISE(ABORT,'posting_immutable'); END;
CREATE TRIGGER financial_account_no_delete BEFORE DELETE ON financial_ledger_accounts BEGIN SELECT RAISE(ABORT,'ledger_account_immutable'); END;
CREATE TRIGGER financial_account_no_update BEFORE UPDATE ON financial_ledger_accounts BEGIN SELECT RAISE(ABORT,'ledger_account_immutable'); END;

-- Credits are service entitlements, never a real-money wallet. Processor
-- identity is a triple (provider, merchant binding, environment); a payment
-- method such as Apple Pay or Google Pay is not a processor identity.
CREATE TABLE agentsam_credit_purchase_intents (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  request_key TEXT NOT NULL CHECK(length(request_key) BETWEEN 1 AND 200),
  provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 80),
  provider_account_ref TEXT NOT NULL CHECK(length(provider_account_ref) BETWEEN 1 AND 200),
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  pack_ref TEXT NOT NULL CHECK(length(pack_ref) BETWEEN 1 AND 120),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 1 AND 1000000000),
  credit_units INTEGER NOT NULL CHECK(typeof(credit_units)='integer' AND credit_units BETWEEN 1 AND 1000000000),
  checkout_ref TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id,environment,request_key),
  UNIQUE(account_id,id),
  UNIQUE(provider,provider_account_ref,environment,checkout_ref)
);
CREATE TRIGGER credit_intent_bind_once BEFORE UPDATE ON agentsam_credit_purchase_intents
WHEN OLD.checkout_ref IS NOT NULL OR NEW.checkout_ref IS NULL OR NEW.id<>OLD.id OR NEW.account_id<>OLD.account_id
  OR NEW.request_key<>OLD.request_key OR NEW.provider<>OLD.provider OR NEW.provider_account_ref<>OLD.provider_account_ref
  OR NEW.environment<>OLD.environment OR NEW.pack_ref<>OLD.pack_ref OR NEW.currency<>OLD.currency
  OR NEW.amount_minor<>OLD.amount_minor OR NEW.credit_units<>OLD.credit_units OR NEW.created_at<>OLD.created_at
BEGIN SELECT RAISE(ABORT,'credit_intent_immutable'); END;
CREATE TRIGGER credit_intent_no_delete BEFORE DELETE ON agentsam_credit_purchase_intents BEGIN SELECT RAISE(ABORT,'credit_intent_immutable'); END;

CREATE TABLE agentsam_credit_grants (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  intent_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  provider_account_ref TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  payment_ref TEXT NOT NULL CHECK(length(payment_ref) BETWEEN 1 AND 250),
  checkout_ref TEXT NOT NULL CHECK(length(checkout_ref) BETWEEN 1 AND 250),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  paid_minor INTEGER NOT NULL CHECK(typeof(paid_minor)='integer' AND paid_minor BETWEEN 1 AND 1000000000),
  credit_units INTEGER NOT NULL CHECK(typeof(credit_units)='integer' AND credit_units BETWEEN 1 AND 1000000000),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY(account_id,intent_id) REFERENCES agentsam_credit_purchase_intents(account_id,id) ON DELETE RESTRICT,
  UNIQUE(provider,provider_account_ref,environment,payment_ref),
  UNIQUE(provider,provider_account_ref,environment,checkout_ref)
);
CREATE INDEX credit_grants_account ON agentsam_credit_grants(account_id);
CREATE TRIGGER credit_grant_intent_guard BEFORE INSERT ON agentsam_credit_grants
WHEN NOT EXISTS(SELECT 1 FROM agentsam_credit_purchase_intents i WHERE i.id=NEW.intent_id AND i.account_id=NEW.account_id
  AND i.provider=NEW.provider AND i.provider_account_ref=NEW.provider_account_ref AND i.environment=NEW.environment
  AND i.currency=NEW.currency AND i.amount_minor=NEW.paid_minor AND i.credit_units=NEW.credit_units
  AND i.checkout_ref=NEW.checkout_ref)
BEGIN SELECT RAISE(ABORT,'credit_grant_intent_mismatch'); END;
CREATE TRIGGER credit_grant_no_update BEFORE UPDATE ON agentsam_credit_grants BEGIN SELECT RAISE(ABORT,'credit_grant_immutable'); END;
CREATE TRIGGER credit_grant_no_delete BEFORE DELETE ON agentsam_credit_grants BEGIN SELECT RAISE(ABORT,'credit_grant_immutable'); END;

-- Facts can arrive before the grant. They are immutable, processor-scoped
-- evidence; a late event cannot overwrite a terminal dispute outcome.
CREATE TABLE agentsam_credit_payment_facts (
  provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 80),
  provider_account_ref TEXT NOT NULL CHECK(length(provider_account_ref) BETWEEN 1 AND 200),
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  event_ref TEXT NOT NULL CHECK(length(event_ref) BETWEEN 1 AND 250),
  payment_ref TEXT NOT NULL CHECK(length(payment_ref) BETWEEN 1 AND 250),
  kind TEXT NOT NULL CHECK(kind IN ('refund_total','dispute_open','dispute_won','dispute_lost')),
  dispute_ref TEXT,
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 0 AND 1000000000),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK((kind='refund_total' AND dispute_ref IS NULL) OR (kind<>'refund_total' AND dispute_ref IS NOT NULL AND length(dispute_ref) BETWEEN 1 AND 250 AND amount_minor>0)),
  PRIMARY KEY(provider,provider_account_ref,environment,event_ref)
);
CREATE INDEX credit_payment_facts_payment ON agentsam_credit_payment_facts(provider,provider_account_ref,environment,payment_ref,currency);
CREATE TRIGGER credit_fact_no_update BEFORE UPDATE ON agentsam_credit_payment_facts BEGIN SELECT RAISE(ABORT,'credit_fact_immutable'); END;
CREATE TRIGGER credit_fact_no_delete BEFORE DELETE ON agentsam_credit_payment_facts BEGIN SELECT RAISE(ABORT,'credit_fact_immutable'); END;
CREATE TRIGGER credit_fact_grant_guard BEFORE INSERT ON agentsam_credit_payment_facts
WHEN EXISTS(SELECT 1 FROM agentsam_credit_grants g WHERE g.provider=NEW.provider AND g.provider_account_ref=NEW.provider_account_ref
  AND g.environment=NEW.environment AND g.payment_ref=NEW.payment_ref AND (g.currency<>NEW.currency OR NEW.amount_minor>g.paid_minor))
BEGIN SELECT RAISE(ABORT,'credit_fact_grant_mismatch'); END;
CREATE TRIGGER credit_grant_fact_guard BEFORE INSERT ON agentsam_credit_grants
WHEN EXISTS(SELECT 1 FROM agentsam_credit_payment_facts f WHERE f.provider=NEW.provider AND f.provider_account_ref=NEW.provider_account_ref
  AND f.environment=NEW.environment AND f.payment_ref=NEW.payment_ref AND (f.currency<>NEW.currency OR f.amount_minor>NEW.paid_minor))
BEGIN SELECT RAISE(ABORT,'credit_grant_fact_mismatch'); END;

CREATE TABLE agentsam_credit_reservations (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  ref TEXT NOT NULL CHECK(length(ref) BETWEEN 1 AND 250),
  reserved_units INTEGER NOT NULL CHECK(typeof(reserved_units)='integer' AND reserved_units BETWEEN 1 AND 1000000000),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  review_after INTEGER NOT NULL CHECK(typeof(review_after)='integer'),
  PRIMARY KEY(account_id,environment,ref),
  CHECK(review_after>created_at)
);
CREATE TABLE agentsam_credit_settlements (
  account_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('live','test')),
  ref TEXT NOT NULL,
  used_units INTEGER NOT NULL CHECK(typeof(used_units)='integer' AND used_units BETWEEN 0 AND 1000000000),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(account_id,environment,ref),
  FOREIGN KEY(account_id,environment,ref) REFERENCES agentsam_credit_reservations(account_id,environment,ref) ON DELETE RESTRICT
);
CREATE TRIGGER credit_settlement_bound BEFORE INSERT ON agentsam_credit_settlements
WHEN NOT EXISTS(SELECT 1 FROM agentsam_credit_reservations r WHERE r.account_id=NEW.account_id AND r.environment=NEW.environment AND r.ref=NEW.ref AND r.reserved_units>=NEW.used_units)
BEGIN SELECT RAISE(ABORT,'credit_settlement_out_of_bounds'); END;
CREATE TRIGGER credit_reservation_no_update BEFORE UPDATE ON agentsam_credit_reservations BEGIN SELECT RAISE(ABORT,'credit_reservation_immutable'); END;
CREATE TRIGGER credit_reservation_no_delete BEFORE DELETE ON agentsam_credit_reservations BEGIN SELECT RAISE(ABORT,'credit_reservation_immutable'); END;
CREATE TRIGGER credit_settlement_no_update BEFORE UPDATE ON agentsam_credit_settlements BEGIN SELECT RAISE(ABORT,'credit_settlement_immutable'); END;
CREATE TRIGGER credit_settlement_no_delete BEFORE DELETE ON agentsam_credit_settlements BEGIN SELECT RAISE(ABORT,'credit_settlement_immutable'); END;

CREATE VIEW agentsam_credit_grant_positions AS
WITH refunds AS (
 SELECT provider,provider_account_ref,environment,payment_ref,currency,MAX(amount_minor) refunded
 FROM agentsam_credit_payment_facts WHERE kind='refund_total'
 GROUP BY provider,provider_account_ref,environment,payment_ref,currency
), dispute_state AS (
 SELECT provider,provider_account_ref,environment,payment_ref,currency,dispute_ref,
   MAX(amount_minor) amount,MAX(kind='dispute_open') opened,MAX(kind='dispute_won') won,MAX(kind='dispute_lost') lost
 FROM agentsam_credit_payment_facts WHERE kind<>'refund_total'
 GROUP BY provider,provider_account_ref,environment,payment_ref,currency,dispute_ref
), disputes AS (
 SELECT provider,provider_account_ref,environment,payment_ref,currency,
   SUM(CASE WHEN lost=1 THEN amount ELSE 0 END) lost_minor,
   SUM(CASE WHEN opened=1 AND won=0 AND lost=0 THEN amount ELSE 0 END) held_minor,
   SUM(CASE WHEN won=1 AND lost=1 THEN 1 ELSE 0 END) conflict_count
 FROM dispute_state GROUP BY provider,provider_account_ref,environment,payment_ref,currency
), amounts AS (
 SELECT g.*,MIN(g.paid_minor,COALESCE(r.refunded,0)+COALESCE(d.lost_minor,0)) permanent_minor,
 COALESCE(d.held_minor,0) held_minor,COALESCE(d.conflict_count,0) conflict_count
 FROM agentsam_credit_grants g LEFT JOIN refunds r USING(provider,provider_account_ref,environment,payment_ref,currency)
 LEFT JOIN disputes d USING(provider,provider_account_ref,environment,payment_ref,currency)
)
SELECT id,account_id,environment,credit_units,permanent_minor,MIN(paid_minor-permanent_minor,held_minor) held_minor,conflict_count,
 credit_units-((credit_units*permanent_minor+paid_minor-1)/paid_minor) net_units,
 credit_units-((credit_units*permanent_minor+paid_minor-1)/paid_minor)-MIN(credit_units-((credit_units*permanent_minor+paid_minor-1)/paid_minor),(credit_units*MIN(paid_minor-permanent_minor,held_minor)+paid_minor-1)/paid_minor) available_units
 FROM amounts;

CREATE VIEW agentsam_credit_account_balances AS
WITH grants AS (
 SELECT account_id,environment,SUM(net_units) net_units,SUM(available_units) available_units,SUM(conflict_count) conflict_count
 FROM agentsam_credit_grant_positions GROUP BY account_id,environment
), debits AS (
 SELECT r.account_id,r.environment,SUM(CASE WHEN s.ref IS NULL THEN r.reserved_units ELSE 0 END) reserved_units,
 SUM(COALESCE(s.used_units,0)) settled_units
 FROM agentsam_credit_reservations r LEFT JOIN agentsam_credit_settlements s ON s.account_id=r.account_id AND s.environment=r.environment AND s.ref=r.ref
 GROUP BY r.account_id,r.environment
)
SELECT a.id account_id,e.environment,COALESCE(g.net_units,0) granted_units,
 COALESCE(g.net_units,0)-COALESCE(g.available_units,0) held_units,
 COALESCE(d.reserved_units,0) reserved_units,COALESCE(d.settled_units,0) settled_units,
 COALESCE(g.available_units,0)-COALESCE(d.reserved_units,0)-COALESCE(d.settled_units,0) available_units,
 COALESCE(g.conflict_count,0) conflict_count
 FROM accounts a CROSS JOIN (SELECT 'live' environment UNION ALL SELECT 'test') e
 LEFT JOIN grants g ON g.account_id=a.id AND g.environment=e.environment
 LEFT JOIN debits d ON d.account_id=a.id AND d.environment=e.environment;

CREATE TRIGGER credit_reservation_funded BEFORE INSERT ON agentsam_credit_reservations
WHEN NOT EXISTS(SELECT 1 FROM agentsam_credit_account_balances WHERE account_id=NEW.account_id AND environment=NEW.environment AND available_units>=NEW.reserved_units AND conflict_count=0)
BEGIN SELECT RAISE(ABORT,'credit_insufficient_or_conflicted'); END;

-- Fail closed if an older worker is accidentally run after cutover.
CREATE TRIGGER legacy_credit_no_insert BEFORE INSERT ON agentsam_credit_ledger BEGIN SELECT RAISE(ABORT,'legacy_credit_ledger_retired'); END;
CREATE TRIGGER legacy_credit_no_update BEFORE UPDATE ON agentsam_credit_ledger BEGIN SELECT RAISE(ABORT,'legacy_credit_ledger_retired'); END;
CREATE TRIGGER legacy_credit_no_delete BEFORE DELETE ON agentsam_credit_ledger BEGIN SELECT RAISE(ABORT,'legacy_credit_ledger_retired'); END;
