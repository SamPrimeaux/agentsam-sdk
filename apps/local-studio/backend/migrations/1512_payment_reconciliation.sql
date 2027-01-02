-- agentsam-engine: d1
-- Capture/refund recognition and processor settlement evidence. Wave 1 remains authoritative for entitlements.
CREATE TABLE financial_payment_transactions (
 id TEXT PRIMARY KEY DEFAULT ('fpt_'||lower(hex(randomblob(16)))),
 grant_id TEXT NOT NULL REFERENCES agentsam_credit_grants(id) ON DELETE RESTRICT,
 kind TEXT NOT NULL CHECK(kind IN ('capture','refund')),
 source_ref TEXT NOT NULL CHECK(length(source_ref) BETWEEN 1 AND 250),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 1 AND 1000000000),
 occurred_at INTEGER NOT NULL CHECK(typeof(occurred_at)='integer' AND occurred_at>0),
 UNIQUE(grant_id,kind,source_ref)
);
CREATE INDEX financial_payment_transactions_grant ON financial_payment_transactions(grant_id,kind);
CREATE TRIGGER financial_payment_transaction_guard BEFORE INSERT ON financial_payment_transactions
WHEN NOT EXISTS (
 SELECT 1 FROM agentsam_credit_grants g WHERE g.id=NEW.grant_id AND
 ((NEW.kind='capture' AND NEW.amount_minor=g.paid_minor AND NOT EXISTS(SELECT 1 FROM financial_payment_transactions t WHERE t.grant_id=g.id AND t.kind='capture'))
 OR (NEW.kind='refund' AND NEW.amount_minor + COALESCE((SELECT SUM(amount_minor) FROM financial_payment_transactions WHERE grant_id=g.id AND kind='refund'),0)
 = COALESCE((SELECT MAX(f.amount_minor) FROM agentsam_credit_payment_facts f WHERE f.provider=g.provider AND f.provider_account_ref=g.provider_account_ref AND f.environment=g.environment AND f.payment_ref=g.payment_ref AND f.currency=g.currency AND f.kind='refund_total'),0))))
BEGIN SELECT RAISE(ABORT,'payment_transaction_evidence_mismatch'); END;
CREATE TRIGGER financial_payment_transaction_no_update BEFORE UPDATE ON financial_payment_transactions BEGIN SELECT RAISE(ABORT,'payment_transaction_immutable'); END;
CREATE TRIGGER financial_payment_transaction_no_delete BEFORE DELETE ON financial_payment_transactions BEGIN SELECT RAISE(ABORT,'payment_transaction_immutable'); END;
CREATE TRIGGER financial_recognize_credit_transaction AFTER INSERT ON financial_payment_transactions
BEGIN
 INSERT OR IGNORE INTO financial_ledger_accounts(id,account_id,environment,currency,code,category)
 SELECT 'fla_'||lower(hex(randomblob(16))),account_id,environment,currency,'processor_clearing','asset' FROM agentsam_credit_grants WHERE id=NEW.grant_id;
 INSERT OR IGNORE INTO financial_ledger_accounts(id,account_id,environment,currency,code,category)
 SELECT 'fla_'||lower(hex(randomblob(16))),account_id,environment,currency,'credit_purchase_liability','liability' FROM agentsam_credit_grants WHERE id=NEW.grant_id;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM agentsam_credit_grants g JOIN financial_ledger_accounts a USING(account_id,environment,currency) WHERE g.id=NEW.grant_id AND ((a.code='processor_clearing' AND a.category<>'asset') OR (a.code='credit_purchase_liability' AND a.category<>'liability'))) THEN RAISE(ABORT,'financial_chart_category_conflict') END;
 INSERT INTO financial_journal_entries(id,account_id,environment,currency,idempotency_key,source_kind,source_ref,request_fingerprint,occurred_at)
 SELECT 'fje_'||NEW.id,account_id,environment,currency,'payment:'||NEW.id,'payment_'||NEW.kind,NEW.id,json_array(NEW.grant_id,NEW.kind,NEW.source_ref,NEW.amount_minor),NEW.occurred_at FROM agentsam_credit_grants WHERE id=NEW.grant_id;
 INSERT INTO financial_journal_postings(entry_id,account_id,environment,currency,line,ledger_account_id,side,amount_minor)
 SELECT 'fje_'||NEW.id,g.account_id,g.environment,g.currency,CASE a.code WHEN 'processor_clearing' THEN 0 ELSE 1 END,a.id,
 CASE WHEN (a.code='processor_clearing')=(NEW.kind='capture') THEN 'debit' ELSE 'credit' END,NEW.amount_minor
 FROM agentsam_credit_grants g JOIN financial_ledger_accounts a USING(account_id,environment,currency)
 WHERE g.id=NEW.grant_id AND a.code IN ('processor_clearing','credit_purchase_liability');
 UPDATE financial_journal_entries SET state='posted',posted_at=unixepoch() WHERE id='fje_'||NEW.id;
END;
CREATE TRIGGER financial_recognize_credit_grant AFTER INSERT ON agentsam_credit_grants
BEGIN
 INSERT INTO financial_payment_transactions(grant_id,kind,source_ref,amount_minor,occurred_at) VALUES(NEW.id,'capture',NEW.payment_ref,NEW.paid_minor,NEW.created_at);
 INSERT INTO financial_payment_transactions(grant_id,kind,source_ref,amount_minor,occurred_at)
 SELECT NEW.id,'refund',f.event_ref,f.amount_minor,f.created_at FROM agentsam_credit_payment_facts f
 WHERE f.provider=NEW.provider AND f.provider_account_ref=NEW.provider_account_ref AND f.environment=NEW.environment AND f.payment_ref=NEW.payment_ref AND f.currency=NEW.currency AND f.kind='refund_total' AND f.amount_minor>0
 ORDER BY f.amount_minor DESC,f.event_ref LIMIT 1;
END;
CREATE TRIGGER financial_recognize_credit_refund AFTER INSERT ON agentsam_credit_payment_facts WHEN NEW.kind='refund_total'
BEGIN
 INSERT INTO financial_payment_transactions(grant_id,kind,source_ref,amount_minor,occurred_at)
 SELECT g.id,'refund',NEW.event_ref,NEW.amount_minor-COALESCE((SELECT SUM(amount_minor) FROM financial_payment_transactions WHERE grant_id=g.id AND kind='refund'),0),NEW.created_at
 FROM agentsam_credit_grants g WHERE g.provider=NEW.provider AND g.provider_account_ref=NEW.provider_account_ref AND g.environment=NEW.environment AND g.payment_ref=NEW.payment_ref AND g.currency=NEW.currency
 AND NEW.amount_minor>COALESCE((SELECT SUM(amount_minor) FROM financial_payment_transactions WHERE grant_id=g.id AND kind='refund'),0);
END;
-- Backfill safely if a host already ran Wave 1: never infer cash settlement.
INSERT INTO financial_payment_transactions(grant_id,kind,source_ref,amount_minor,occurred_at)
 SELECT id,'capture',payment_ref,paid_minor,created_at FROM agentsam_credit_grants;
INSERT INTO financial_payment_transactions(grant_id,kind,source_ref,amount_minor,occurred_at)
 SELECT g.id,'refund',f.event_ref,f.amount_minor,f.created_at FROM agentsam_credit_grants g JOIN agentsam_credit_payment_facts f USING(provider,provider_account_ref,environment,payment_ref,currency)
 WHERE f.kind='refund_total' AND f.amount_minor>0 AND f.event_ref=(SELECT f2.event_ref FROM agentsam_credit_payment_facts f2 WHERE f2.provider=g.provider AND f2.provider_account_ref=g.provider_account_ref AND f2.environment=g.environment AND f2.payment_ref=g.payment_ref AND f2.currency=g.currency AND f2.kind='refund_total' ORDER BY f2.amount_minor DESC,f2.event_ref LIMIT 1);

-- Signed gross/fee/net reflect the processor statement, not checkout amounts.
CREATE TABLE financial_provider_movements (
 id TEXT PRIMARY KEY DEFAULT ('fpm_'||lower(hex(randomblob(16)))),
 provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 80),
 provider_account_ref TEXT NOT NULL CHECK(length(provider_account_ref) BETWEEN 1 AND 200),
 environment TEXT NOT NULL CHECK(environment IN ('live','test')),
 movement_ref TEXT NOT NULL CHECK(length(movement_ref) BETWEEN 1 AND 250),
 payment_ref TEXT CHECK(payment_ref IS NULL OR length(payment_ref) BETWEEN 1 AND 250),
 kind TEXT NOT NULL CHECK(kind IN ('capture','refund','dispute_debit','dispute_credit','payout','adjustment')),
 currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
 gross_minor INTEGER NOT NULL CHECK(typeof(gross_minor)='integer' AND abs(gross_minor)<=1000000000000),
 fee_minor INTEGER NOT NULL CHECK(typeof(fee_minor)='integer' AND abs(fee_minor)<=1000000000000),
 net_minor INTEGER NOT NULL CHECK(typeof(net_minor)='integer' AND abs(net_minor)<=1000000000000 AND net_minor=gross_minor-fee_minor),
 occurred_at INTEGER NOT NULL CHECK(typeof(occurred_at)='integer' AND occurred_at>0),
 recorded_at INTEGER NOT NULL DEFAULT(unixepoch()),
 CHECK(kind NOT IN ('capture','refund') OR (payment_ref IS NOT NULL AND ((kind='capture' AND gross_minor>0) OR (kind='refund' AND gross_minor<0)))),
 UNIQUE(provider,provider_account_ref,environment,movement_ref)
);
CREATE INDEX financial_provider_movements_payment ON financial_provider_movements(provider,provider_account_ref,environment,payment_ref,currency,kind);
CREATE TRIGGER financial_provider_movement_no_update BEFORE UPDATE ON financial_provider_movements BEGIN SELECT RAISE(ABORT,'provider_movement_immutable'); END;
CREATE TRIGGER financial_provider_movement_no_delete BEFORE DELETE ON financial_provider_movements BEGIN SELECT RAISE(ABORT,'provider_movement_immutable'); END;
CREATE TABLE financial_settlement_recognitions (
 movement_id TEXT PRIMARY KEY REFERENCES financial_provider_movements(id) ON DELETE RESTRICT,
 grant_id TEXT NOT NULL REFERENCES agentsam_credit_grants(id) ON DELETE RESTRICT,
 recorded_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX financial_settlement_recognitions_grant ON financial_settlement_recognitions(grant_id);
CREATE TRIGGER financial_settlement_guard BEFORE INSERT ON financial_settlement_recognitions
WHEN NOT EXISTS(SELECT 1 FROM financial_provider_movements m JOIN agentsam_credit_grants g USING(provider,provider_account_ref,environment,payment_ref,currency)
 WHERE m.id=NEW.movement_id AND g.id=NEW.grant_id AND m.kind IN ('capture','refund')
 AND abs(m.gross_minor)+COALESCE((SELECT SUM(abs(m2.gross_minor)) FROM financial_settlement_recognitions r JOIN financial_provider_movements m2 ON m2.id=r.movement_id WHERE r.grant_id=g.id AND m2.kind=m.kind),0)
 <=COALESCE((SELECT SUM(t.amount_minor) FROM financial_payment_transactions t WHERE t.grant_id=g.id AND t.kind=m.kind),0))
BEGIN SELECT RAISE(ABORT,'settlement_unmatched_or_excess'); END;
CREATE TRIGGER financial_settlement_no_update BEFORE UPDATE ON financial_settlement_recognitions BEGIN SELECT RAISE(ABORT,'settlement_immutable'); END;
CREATE TRIGGER financial_settlement_no_delete BEFORE DELETE ON financial_settlement_recognitions BEGIN SELECT RAISE(ABORT,'settlement_immutable'); END;
CREATE TRIGGER financial_recognize_settlement AFTER INSERT ON financial_settlement_recognitions
BEGIN
 INSERT OR IGNORE INTO financial_ledger_accounts(id,account_id,environment,currency,code,category)
 SELECT 'fla_'||lower(hex(randomblob(16))),account_id,environment,currency,'processor_balance','asset' FROM agentsam_credit_grants WHERE id=NEW.grant_id;
 INSERT OR IGNORE INTO financial_ledger_accounts(id,account_id,environment,currency,code,category)
 SELECT 'fla_'||lower(hex(randomblob(16))),account_id,environment,currency,'processor_fees','expense' FROM agentsam_credit_grants WHERE id=NEW.grant_id;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM agentsam_credit_grants g JOIN financial_ledger_accounts a USING(account_id,environment,currency) WHERE g.id=NEW.grant_id AND ((a.code IN ('processor_balance','processor_clearing') AND a.category<>'asset') OR (a.code='processor_fees' AND a.category<>'expense'))) THEN RAISE(ABORT,'financial_chart_category_conflict') END;
 INSERT INTO financial_journal_entries(id,account_id,environment,currency,idempotency_key,source_kind,source_ref,request_fingerprint,occurred_at)
 SELECT 'fje_'||m.id,g.account_id,g.environment,g.currency,'settlement:'||m.id,'processor_settlement',m.id,json_array(m.id,g.id,m.gross_minor,m.fee_minor,m.net_minor),m.occurred_at FROM financial_provider_movements m JOIN agentsam_credit_grants g ON g.id=NEW.grant_id WHERE m.id=NEW.movement_id;
 INSERT INTO financial_journal_postings(entry_id,account_id,environment,currency,line,ledger_account_id,side,amount_minor)
 SELECT 'fje_'||m.id,g.account_id,g.environment,g.currency,CASE a.code WHEN 'processor_clearing' THEN 0 WHEN 'processor_balance' THEN 1 ELSE 2 END,a.id,
 CASE WHEN (CASE a.code WHEN 'processor_clearing' THEN -m.gross_minor WHEN 'processor_balance' THEN m.net_minor ELSE m.fee_minor END)>0 THEN 'debit' ELSE 'credit' END,
 abs(CASE a.code WHEN 'processor_clearing' THEN -m.gross_minor WHEN 'processor_balance' THEN m.net_minor ELSE m.fee_minor END)
 FROM financial_provider_movements m JOIN agentsam_credit_grants g ON g.id=NEW.grant_id JOIN financial_ledger_accounts a ON a.account_id=g.account_id AND a.environment=g.environment AND a.currency=g.currency
 WHERE m.id=NEW.movement_id AND a.code IN ('processor_clearing','processor_balance','processor_fees') AND (CASE a.code WHEN 'processor_clearing' THEN m.gross_minor WHEN 'processor_balance' THEN m.net_minor ELSE m.fee_minor END)<>0;
 UPDATE financial_journal_entries SET state='posted',posted_at=unixepoch() WHERE id='fje_'||NEW.movement_id;
END;

CREATE VIEW financial_payment_reconciliation AS
WITH expected AS (SELECT grant_id,SUM(CASE WHEN kind='capture' THEN amount_minor ELSE 0 END) capture_minor,SUM(CASE WHEN kind='refund' THEN amount_minor ELSE 0 END) refund_minor FROM financial_payment_transactions GROUP BY grant_id),
observed AS (SELECT r.grant_id,SUM(CASE WHEN m.kind='capture' THEN m.gross_minor ELSE 0 END) capture_minor,SUM(CASE WHEN m.kind='refund' THEN -m.gross_minor ELSE 0 END) refund_minor,SUM(m.fee_minor) fee_minor,SUM(m.net_minor) net_minor FROM financial_settlement_recognitions r JOIN financial_provider_movements m ON m.id=r.movement_id GROUP BY r.grant_id)
SELECT g.id grant_id,g.account_id,g.provider,g.provider_account_ref,g.environment,g.payment_ref,g.currency,
 e.capture_minor,e.refund_minor,COALESCE(o.capture_minor,0) settled_capture_minor,COALESCE(o.refund_minor,0) settled_refund_minor,COALESCE(o.fee_minor,0) fee_minor,COALESCE(o.net_minor,0) net_minor,
 CASE WHEN EXISTS(SELECT 1 FROM financial_provider_movements m LEFT JOIN financial_settlement_recognitions r ON r.movement_id=m.id WHERE m.provider=g.provider AND m.provider_account_ref=g.provider_account_ref AND m.environment=g.environment AND m.payment_ref=g.payment_ref AND r.movement_id IS NULL) THEN 'review'
 WHEN e.capture_minor=COALESCE(o.capture_minor,0) AND e.refund_minor=COALESCE(o.refund_minor,0) THEN 'matched' ELSE 'pending' END status
 FROM agentsam_credit_grants g JOIN expected e ON e.grant_id=g.id LEFT JOIN observed o ON o.grant_id=g.id;
CREATE VIEW financial_unmatched_provider_movements AS SELECT m.* FROM financial_provider_movements m LEFT JOIN financial_settlement_recognitions r ON r.movement_id=m.id WHERE r.movement_id IS NULL;


-- Durable work queue, separate from immutable money/evidence.
CREATE TABLE financial_reconciliation_queue (
 grant_id TEXT PRIMARY KEY REFERENCES agentsam_credit_grants(id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL DEFAULT 1,
 attempts INTEGER NOT NULL DEFAULT 0,
 due_at INTEGER NOT NULL DEFAULT(unixepoch()),
 lease_token TEXT,
 lease_until INTEGER,
 last_error TEXT
);
CREATE INDEX financial_reconciliation_due ON financial_reconciliation_queue(due_at,lease_until);
CREATE TRIGGER financial_queue_grant AFTER INSERT ON agentsam_credit_grants
BEGIN INSERT INTO financial_reconciliation_queue(grant_id) VALUES(NEW.id); END;
CREATE TRIGGER financial_queue_fact AFTER INSERT ON agentsam_credit_payment_facts
BEGIN
 INSERT INTO financial_reconciliation_queue(grant_id)
 SELECT g.id FROM agentsam_credit_grants g WHERE g.provider=NEW.provider AND g.provider_account_ref=NEW.provider_account_ref AND g.environment=NEW.environment AND g.payment_ref=NEW.payment_ref
 ON CONFLICT(grant_id) DO UPDATE SET revision=revision+1,due_at=unixepoch(),attempts=0,last_error=NULL;
END;
INSERT INTO financial_reconciliation_queue(grant_id) SELECT id FROM agentsam_credit_grants;


-- Payouts are merchant-level observations, not customer-level sales or bank receipts.
CREATE TABLE financial_provider_payout_facts (
 provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 80),
 provider_account_ref TEXT NOT NULL CHECK(length(provider_account_ref) BETWEEN 1 AND 200),
 environment TEXT NOT NULL CHECK(environment IN ('live','test')),
 event_ref TEXT NOT NULL CHECK(length(event_ref) BETWEEN 1 AND 250),
 payout_ref TEXT NOT NULL CHECK(length(payout_ref) BETWEEN 1 AND 250),
 currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor>0 AND amount_minor<=1000000000000),
 status TEXT NOT NULL CHECK(status IN ('pending','in_transit','paid','failed','canceled')),
 occurred_at INTEGER NOT NULL CHECK(typeof(occurred_at)='integer' AND occurred_at>0),
 PRIMARY KEY(provider,provider_account_ref,environment,event_ref)
);
CREATE INDEX financial_payout_identity ON financial_provider_payout_facts(provider,provider_account_ref,environment,payout_ref,occurred_at);
CREATE TRIGGER financial_payout_fact_no_update BEFORE UPDATE ON financial_provider_payout_facts BEGIN SELECT RAISE(ABORT,'payout_fact_immutable'); END;
CREATE TRIGGER financial_payout_fact_no_delete BEFORE DELETE ON financial_provider_payout_facts BEGIN SELECT RAISE(ABORT,'payout_fact_immutable'); END;
CREATE VIEW financial_provider_payout_positions AS
WITH payout AS (SELECT provider,provider_account_ref,environment,payout_ref,MIN(currency) currency,MIN(amount_minor) amount_minor,MAX(occurred_at) last_at,
 COUNT(DISTINCT currency)>1 OR COUNT(DISTINCT amount_minor)>1 AS inconsistent
 FROM financial_provider_payout_facts GROUP BY provider,provider_account_ref,environment,payout_ref),
latest AS (SELECT p.*,MIN(f.status) latest_status,COUNT(DISTINCT f.status) status_count FROM payout p JOIN financial_provider_payout_facts f USING(provider,provider_account_ref,environment,payout_ref) WHERE f.occurred_at=p.last_at GROUP BY p.provider,p.provider_account_ref,p.environment,p.payout_ref)
SELECT provider,provider_account_ref,environment,payout_ref,currency,amount_minor,last_at,
 CASE WHEN inconsistent OR status_count>1 THEN 'review' ELSE latest_status END processor_status,
 'unverified' bank_status FROM latest;

