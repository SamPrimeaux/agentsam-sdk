-- agentsam-engine: d1
-- Rollback for ../migrations/1458_oauth_authorizations_expand.sql.
-- Lives outside migrations/ on purpose: wrangler applies every .sql in migrations/ forward.
-- The expand never touched an original column, so this loses no original data.
DROP TRIGGER IF EXISTS oauth_authorizations_expand_compat_insert;
DROP TRIGGER IF EXISTS oauth_authorizations_expand_compat_identity_update;
DROP TRIGGER IF EXISTS oauth_authorizations_expand_compat_resource_update;
DROP INDEX IF EXISTS idx_oauth_authorizations_account_status;
DROP INDEX IF EXISTS idx_oauth_authorizations_client_pk;
DROP INDEX IF EXISTS idx_oauth_authorizations_resource;
ALTER TABLE oauth_authorizations DROP COLUMN resource_id;
ALTER TABLE oauth_authorizations DROP COLUMN client_pk;
ALTER TABLE oauth_authorizations DROP COLUMN account_id;
