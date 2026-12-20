-- agentsam-engine: d1
-- Targets D1 email tables created by the root migrations/d1 chain — Postgres appliers skip it.
--
-- email_addresses is account-owned: tenant/client/team/org scoping columns are removed.
-- email_events no longer carries a legacy email id.
ALTER TABLE email_addresses DROP COLUMN client_id;
ALTER TABLE email_addresses DROP COLUMN team_id;
ALTER TABLE email_addresses DROP COLUMN org_id;
ALTER TABLE email_addresses DROP COLUMN legacy_tenant_id;
ALTER TABLE email_events DROP COLUMN legacy_email_id;
