-- agentsam-engine: d1
-- Host-owned billing schema. Existing billing/account and invoice tables remain for audited backfill.
CREATE TABLE financial_billing_products (
 product_key TEXT PRIMARY KEY CHECK(length(product_key) BETWEEN 1 AND 120),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
 kind TEXT NOT NULL CHECK(kind IN ('credit_pack','subscription','service')),
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE financial_billing_prices (
 price_key TEXT PRIMARY KEY CHECK(length(price_key) BETWEEN 1 AND 120),
 product_key TEXT NOT NULL REFERENCES financial_billing_products(product_key) ON DELETE RESTRICT,
 currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 0 AND 1000000000),
 interval_unit TEXT NOT NULL CHECK(interval_unit IN ('once','day','week','month','year')),
 interval_count INTEGER NOT NULL DEFAULT 1 CHECK(typeof(interval_count)='integer' AND interval_count BETWEEN 1 AND 365),
 credit_units INTEGER CHECK(credit_units IS NULL OR (typeof(credit_units)='integer' AND credit_units BETWEEN 1 AND 1000000000)),
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
 CHECK(interval_unit<>'once' OR interval_count=1)
);
CREATE TRIGGER billing_price_identity_immutable BEFORE UPDATE ON financial_billing_prices
WHEN NEW.price_key<>OLD.price_key OR NEW.product_key<>OLD.product_key OR NEW.currency<>OLD.currency OR NEW.amount_minor<>OLD.amount_minor OR NEW.interval_unit<>OLD.interval_unit OR NEW.interval_count<>OLD.interval_count OR NEW.credit_units IS NOT OLD.credit_units
BEGIN SELECT RAISE(ABORT,'billing_price_terms_immutable'); END;
CREATE TRIGGER billing_price_no_delete BEFORE DELETE ON financial_billing_prices BEGIN SELECT RAISE(ABORT,'billing_price_terms_immutable'); END;
CREATE TRIGGER billing_product_identity_immutable BEFORE UPDATE ON financial_billing_products WHEN NEW.product_key<>OLD.product_key OR NEW.kind<>OLD.kind BEGIN SELECT RAISE(ABORT,'billing_product_identity_immutable'); END;
CREATE TABLE financial_billing_price_links (
 provider TEXT NOT NULL, provider_account_ref TEXT NOT NULL, environment TEXT NOT NULL CHECK(environment IN ('live','test')),
 provider_price_ref TEXT NOT NULL, price_key TEXT NOT NULL REFERENCES financial_billing_prices(price_key) ON DELETE RESTRICT,
 PRIMARY KEY(provider,provider_account_ref,environment,provider_price_ref)
);
CREATE TRIGGER billing_price_link_no_update BEFORE UPDATE ON financial_billing_price_links BEGIN SELECT RAISE(ABORT,'billing_price_link_immutable'); END;
CREATE TRIGGER billing_price_link_no_delete BEFORE DELETE ON financial_billing_price_links BEGIN SELECT RAISE(ABORT,'billing_price_link_immutable'); END;
CREATE TABLE financial_billing_customer_links (
 id TEXT PRIMARY KEY DEFAULT ('bcu_'||lower(hex(randomblob(16)))),
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
 provider TEXT NOT NULL, provider_account_ref TEXT NOT NULL, environment TEXT NOT NULL CHECK(environment IN ('live','test')),
 customer_ref TEXT NOT NULL CHECK(length(customer_ref) BETWEEN 1 AND 250),
 created_at INTEGER NOT NULL DEFAULT(unixepoch()),
 UNIQUE(account_id,provider,provider_account_ref,environment),
 UNIQUE(provider,provider_account_ref,environment,customer_ref)
);
CREATE TRIGGER billing_customer_link_no_update BEFORE UPDATE ON financial_billing_customer_links BEGIN SELECT RAISE(ABORT,'billing_customer_link_immutable'); END;
CREATE TRIGGER billing_customer_link_no_delete BEFORE DELETE ON financial_billing_customer_links BEGIN SELECT RAISE(ABORT,'billing_customer_link_immutable'); END;

-- Every observation batch is a complete provider customer snapshot. Increasing
-- sequence assigned before retrieval prevents slower old requests overwriting new ones.
CREATE TABLE financial_billing_syncs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id TEXT NOT NULL REFERENCES financial_billing_customer_links(id) ON DELETE RESTRICT,
 started_at INTEGER NOT NULL DEFAULT(unixepoch()),
 completed_at INTEGER CHECK(completed_at IS NULL OR completed_at>=started_at),
 snapshot_digest TEXT CHECK(snapshot_digest IS NULL OR length(snapshot_digest)=64),
 content_sync_id INTEGER REFERENCES financial_billing_syncs(id) ON DELETE RESTRICT,
 CHECK((completed_at IS NULL AND snapshot_digest IS NULL AND content_sync_id IS NULL) OR (completed_at IS NOT NULL AND snapshot_digest IS NOT NULL))
);
CREATE INDEX billing_syncs_customer ON financial_billing_syncs(customer_id,id DESC);
CREATE INDEX billing_sync_content ON financial_billing_syncs(customer_id,snapshot_digest);
CREATE TRIGGER billing_sync_insert_pending BEFORE INSERT ON financial_billing_syncs WHEN NEW.completed_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'billing_sync_must_begin_pending'); END;
CREATE TRIGGER billing_sync_complete_once BEFORE UPDATE ON financial_billing_syncs WHEN OLD.completed_at IS NOT NULL OR NEW.completed_at IS NULL OR NEW.id<>OLD.id OR NEW.customer_id<>OLD.customer_id OR NEW.started_at<>OLD.started_at BEGIN SELECT RAISE(ABORT,'billing_sync_immutable'); END;
CREATE TRIGGER billing_sync_content_guard BEFORE UPDATE ON financial_billing_syncs WHEN NEW.content_sync_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM financial_billing_syncs prior WHERE prior.id=NEW.content_sync_id AND prior.customer_id=NEW.customer_id AND prior.completed_at IS NOT NULL AND prior.content_sync_id IS NULL AND prior.snapshot_digest=NEW.snapshot_digest) BEGIN SELECT RAISE(ABORT,'billing_snapshot_content_mismatch'); END;
CREATE TRIGGER billing_sync_no_delete BEFORE DELETE ON financial_billing_syncs BEGIN SELECT RAISE(ABORT,'billing_sync_immutable'); END;
CREATE TABLE financial_billing_subscription_observations (
 sync_id INTEGER NOT NULL REFERENCES financial_billing_syncs(id) ON DELETE RESTRICT,
 subscription_ref TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('incomplete','trialing','active','past_due','paused','canceled','unpaid','expired','unknown')),
 cancel_at_period_end INTEGER NOT NULL CHECK(cancel_at_period_end IN (0,1)),
 trial_end INTEGER,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(sync_id,subscription_ref)
);
CREATE TABLE financial_billing_subscription_items (
 sync_id INTEGER NOT NULL, subscription_ref TEXT NOT NULL, item_ref TEXT NOT NULL, provider_price_ref TEXT NOT NULL,
 name TEXT NOT NULL, currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
 amount_minor INTEGER CHECK(amount_minor IS NULL OR (typeof(amount_minor)='integer' AND amount_minor BETWEEN 0 AND 1000000000)),
 interval_unit TEXT NOT NULL CHECK(interval_unit IN ('day','week','month','year','unknown')),
 interval_count INTEGER NOT NULL CHECK(typeof(interval_count)='integer' AND interval_count>=1),
 quantity INTEGER NOT NULL CHECK(typeof(quantity)='integer' AND quantity BETWEEN 1 AND 1000000),
 period_start INTEGER, period_end INTEGER,
 PRIMARY KEY(sync_id,subscription_ref,item_ref),
 FOREIGN KEY(sync_id,subscription_ref) REFERENCES financial_billing_subscription_observations(sync_id,subscription_ref) ON DELETE RESTRICT,
 CHECK(period_start IS NULL OR period_end IS NULL OR period_start<period_end)
);
CREATE TABLE financial_billing_invoice_observations (
 sync_id INTEGER NOT NULL REFERENCES financial_billing_syncs(id) ON DELETE RESTRICT,
 invoice_ref TEXT NOT NULL, subscription_ref TEXT, status TEXT NOT NULL CHECK(status IN ('draft','open','paid','void','uncollectible','unknown')),
 currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
 total_minor INTEGER NOT NULL CHECK(typeof(total_minor)='integer' AND abs(total_minor)<=1000000000000),
 amount_due_minor INTEGER NOT NULL CHECK(typeof(amount_due_minor)='integer' AND amount_due_minor BETWEEN 0 AND 1000000000000),
 amount_paid_minor INTEGER NOT NULL CHECK(typeof(amount_paid_minor)='integer' AND amount_paid_minor BETWEEN 0 AND 1000000000000),
 amount_remaining_minor INTEGER NOT NULL CHECK(typeof(amount_remaining_minor)='integer' AND amount_remaining_minor BETWEEN 0 AND 1000000000000),
 period_start INTEGER, period_end INTEGER, created_at INTEGER NOT NULL,
 pdf_url TEXT, hosted_url TEXT,
 PRIMARY KEY(sync_id,invoice_ref),
 CHECK(period_start IS NULL OR period_end IS NULL OR period_start<=period_end)
);
CREATE TABLE financial_billing_invoice_lines (
 sync_id INTEGER NOT NULL, invoice_ref TEXT NOT NULL, line_ref TEXT NOT NULL, provider_price_ref TEXT, subscription_ref TEXT, subscription_item_ref TEXT,
 currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND abs(amount_minor)<=1000000000000),
 quantity INTEGER CHECK(quantity IS NULL OR (typeof(quantity)='integer' AND quantity>=0)),
 period_start INTEGER, period_end INTEGER,
 PRIMARY KEY(sync_id,invoice_ref,line_ref),
 FOREIGN KEY(sync_id,invoice_ref) REFERENCES financial_billing_invoice_observations(sync_id,invoice_ref) ON DELETE RESTRICT,
 CHECK(period_start IS NULL OR period_end IS NULL OR period_start<=period_end)
);
CREATE TABLE financial_billing_entitlement_rules (
 product_key TEXT NOT NULL REFERENCES financial_billing_products(product_key) ON DELETE RESTRICT,
 capability TEXT NOT NULL CHECK(length(capability) BETWEEN 1 AND 160),
 allow_trial INTEGER NOT NULL DEFAULT 0 CHECK(allow_trial IN (0,1)),
 PRIMARY KEY(product_key,capability)
);
CREATE VIEW financial_billing_current_syncs AS
SELECT COALESCE(s.content_sync_id,s.id) id,s.id observation_id,s.customer_id,s.started_at,s.completed_at,s.snapshot_digest FROM financial_billing_syncs s WHERE s.completed_at IS NOT NULL AND s.id=(SELECT MAX(s2.id) FROM financial_billing_syncs s2 WHERE s2.customer_id=s.customer_id AND s2.completed_at IS NOT NULL);
CREATE VIEW financial_billing_entitlements AS
SELECT DISTINCT c.account_id,c.environment,c.provider,c.provider_account_ref,r.capability,i.subscription_ref,i.item_ref,i.period_end,s.completed_at
 FROM financial_billing_current_syncs s JOIN financial_billing_customer_links c ON c.id=s.customer_id
 JOIN financial_billing_subscription_observations sub ON sub.sync_id=s.id
 JOIN financial_billing_subscription_items i ON i.sync_id=s.id AND i.subscription_ref=sub.subscription_ref
 JOIN financial_billing_price_links link ON link.provider=c.provider AND link.provider_account_ref=c.provider_account_ref AND link.environment=c.environment AND link.provider_price_ref=i.provider_price_ref
 JOIN financial_billing_prices price ON price.price_key=link.price_key AND price.currency=i.currency AND price.amount_minor=i.amount_minor AND price.interval_unit=i.interval_unit AND price.interval_count=i.interval_count
 JOIN financial_billing_products p ON p.product_key=price.product_key AND p.kind='subscription'
 JOIN financial_billing_entitlement_rules r ON r.product_key=p.product_key
 WHERE s.completed_at>=unixepoch()-3600 AND i.period_start<=unixepoch() AND i.period_end>unixepoch()
 AND ((sub.status='trialing' AND r.allow_trial=1 AND sub.trial_end>unixepoch())
 OR (sub.status='active' AND EXISTS(SELECT 1 FROM financial_billing_invoice_observations inv JOIN financial_billing_invoice_lines l ON l.sync_id=inv.sync_id AND l.invoice_ref=inv.invoice_ref
 WHERE inv.sync_id=s.id AND inv.status='paid' AND inv.amount_remaining_minor=0 AND inv.currency=i.currency AND inv.subscription_ref=sub.subscription_ref AND l.subscription_ref=sub.subscription_ref AND l.subscription_item_ref=i.item_ref AND l.provider_price_ref=i.provider_price_ref AND l.currency=i.currency AND l.period_start<=i.period_start AND l.period_end>=i.period_end AND l.amount_minor>=0)));
-- Existing approved prepaid pack rates; no speculative recurring prices.
INSERT INTO financial_billing_products(product_key,name,kind) VALUES ('api_credits','AgentSam API credits','credit_pack');
INSERT INTO financial_billing_prices(price_key,product_key,currency,amount_minor,interval_unit,credit_units) VALUES
 ('topup-8','api_credits','USD',800,'once',800),('topup-20','api_credits','USD',2000,'once',2000),('topup-40','api_credits','USD',4000,'once',4000),('topup-80','api_credits','USD',8000,'once',8000);

CREATE TRIGGER billing_subscription_observations_pending_only BEFORE INSERT ON financial_billing_subscription_observations WHEN NOT EXISTS(SELECT 1 FROM financial_billing_syncs WHERE id=NEW.sync_id AND completed_at IS NULL) BEGIN SELECT RAISE(ABORT,'billing_sync_not_pending'); END;
CREATE TRIGGER billing_subscription_observations_no_update BEFORE UPDATE ON financial_billing_subscription_observations BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;
CREATE TRIGGER billing_subscription_observations_no_delete BEFORE DELETE ON financial_billing_subscription_observations BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;

CREATE TRIGGER billing_subscription_items_pending_only BEFORE INSERT ON financial_billing_subscription_items WHEN NOT EXISTS(SELECT 1 FROM financial_billing_syncs WHERE id=NEW.sync_id AND completed_at IS NULL) BEGIN SELECT RAISE(ABORT,'billing_sync_not_pending'); END;
CREATE TRIGGER billing_subscription_items_no_update BEFORE UPDATE ON financial_billing_subscription_items BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;
CREATE TRIGGER billing_subscription_items_no_delete BEFORE DELETE ON financial_billing_subscription_items BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;

CREATE TRIGGER billing_invoice_observations_pending_only BEFORE INSERT ON financial_billing_invoice_observations WHEN NOT EXISTS(SELECT 1 FROM financial_billing_syncs WHERE id=NEW.sync_id AND completed_at IS NULL) BEGIN SELECT RAISE(ABORT,'billing_sync_not_pending'); END;
CREATE TRIGGER billing_invoice_observations_no_update BEFORE UPDATE ON financial_billing_invoice_observations BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;
CREATE TRIGGER billing_invoice_observations_no_delete BEFORE DELETE ON financial_billing_invoice_observations BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;

CREATE TRIGGER billing_invoice_lines_pending_only BEFORE INSERT ON financial_billing_invoice_lines WHEN NOT EXISTS(SELECT 1 FROM financial_billing_syncs WHERE id=NEW.sync_id AND completed_at IS NULL) BEGIN SELECT RAISE(ABORT,'billing_sync_not_pending'); END;
CREATE TRIGGER billing_invoice_lines_no_update BEFORE UPDATE ON financial_billing_invoice_lines BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;
CREATE TRIGGER billing_invoice_lines_no_delete BEFORE DELETE ON financial_billing_invoice_lines BEGIN SELECT RAISE(ABORT,'billing_observation_immutable'); END;


CREATE TABLE financial_billing_refresh_queue (
 customer_id TEXT PRIMARY KEY REFERENCES financial_billing_customer_links(id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL DEFAULT 1, due_at INTEGER NOT NULL DEFAULT(unixepoch()), attempts INTEGER NOT NULL DEFAULT 0,
 lease_token TEXT, lease_until INTEGER, last_error TEXT
);
CREATE INDEX billing_refresh_due ON financial_billing_refresh_queue(due_at,lease_until);
CREATE TRIGGER billing_link_enqueue AFTER INSERT ON financial_billing_customer_links
BEGIN INSERT INTO financial_billing_refresh_queue(customer_id) VALUES(NEW.id); END;

CREATE TABLE financial_billing_subscription_checkout_intents (
 id TEXT PRIMARY KEY DEFAULT ('bsi_'||lower(hex(randomblob(16)))),
 customer_id TEXT NOT NULL REFERENCES financial_billing_customer_links(id) ON DELETE RESTRICT,
 request_key TEXT NOT NULL CHECK(length(request_key) BETWEEN 8 AND 128),
 price_key TEXT NOT NULL REFERENCES financial_billing_prices(price_key) ON DELETE RESTRICT,
 provider_price_ref TEXT NOT NULL,
 checkout_ref TEXT,
 state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','completed','expired')),
 created_at INTEGER NOT NULL DEFAULT(unixepoch()),
 UNIQUE(customer_id,request_key), UNIQUE(customer_id,checkout_ref)
);
CREATE UNIQUE INDEX billing_one_open_subscription_checkout ON financial_billing_subscription_checkout_intents(customer_id) WHERE state='open';
CREATE TRIGGER billing_checkout_intent_guard BEFORE INSERT ON financial_billing_subscription_checkout_intents
WHEN NOT EXISTS(SELECT 1 FROM financial_billing_customer_links c JOIN financial_billing_price_links l USING(provider,provider_account_ref,environment) JOIN financial_billing_prices p ON p.price_key=l.price_key JOIN financial_billing_products g USING(product_key)
 WHERE c.id=NEW.customer_id AND l.provider_price_ref=NEW.provider_price_ref AND l.price_key=NEW.price_key AND p.active=1 AND g.active=1 AND g.kind='subscription' AND p.interval_unit<>'once')
BEGIN SELECT RAISE(ABORT,'billing_checkout_price_mismatch'); END;
CREATE TRIGGER billing_checkout_intent_immutable BEFORE UPDATE ON financial_billing_subscription_checkout_intents
WHEN OLD.state<>'open' OR NEW.customer_id<>OLD.customer_id OR NEW.id<>OLD.id OR NEW.request_key<>OLD.request_key OR NEW.price_key<>OLD.price_key OR NEW.provider_price_ref<>OLD.provider_price_ref OR NEW.created_at<>OLD.created_at
 OR (OLD.checkout_ref IS NOT NULL AND NEW.checkout_ref IS NOT OLD.checkout_ref) OR (NEW.state<>'open' AND OLD.checkout_ref IS NULL)
BEGIN SELECT RAISE(ABORT,'billing_checkout_immutable'); END;
CREATE TRIGGER billing_checkout_intent_no_delete BEFORE DELETE ON financial_billing_subscription_checkout_intents BEGIN SELECT RAISE(ABORT,'billing_checkout_immutable'); END;
