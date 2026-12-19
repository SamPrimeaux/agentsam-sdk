-- agentsam-engine: d1
-- 1458_oauth_authorizations_expand.sql
-- EXPAND phase only. Additive: no DROP, no table rebuild, no row deleted, no existing column changed.
--
-- Contract:
--   external protocol identifier : oauth_clients.client_id  (oauth_authorizations.client_id keeps this meaning)
--   internal FK identifier       : oauth_clients.id         (new oauth_authorizations.client_pk)
--   ownership                    : accounts.id              (new oauth_authorizations.account_id)
--   protected resource           : identity_oauth_resources.id (new oauth_authorizations.resource_id)
--
-- Ownership is NOT inferred from string equality alone. user_id is the approving auth_users.id.
-- It becomes account_id only when the identity registry proves the account relationship:
--   * an ACTIVE account_memberships row (account_id = user_id AND user_id = user_id), and
--   * auth_users.default_account_id = that account.
-- Anything else stays NULL and is reported, never guessed.
--
-- Unresolved rows keep NULL in the new columns; their original client_id, user_id, tenant_id and
-- metadata_json evidence is untouched:
--   * client_id with no oauth_clients row           -> client_pk NULL
--   * audience/resource disagree, or the audience is not a registered resource -> resource_id NULL
--
-- Transition triggers keep deployed writers consistent until the contract phase removes them.
-- They only ever write the three new columns, so they cannot re-fire themselves.

ALTER TABLE oauth_authorizations ADD COLUMN account_id  TEXT REFERENCES accounts(id);
ALTER TABLE oauth_authorizations ADD COLUMN client_pk   TEXT REFERENCES oauth_clients(id);
ALTER TABLE oauth_authorizations ADD COLUMN resource_id TEXT REFERENCES identity_oauth_resources(id);

UPDATE oauth_authorizations
   SET account_id = user_id
 WHERE account_id IS NULL
   AND EXISTS (SELECT 1 FROM account_memberships m
                WHERE m.account_id = oauth_authorizations.user_id
                  AND m.user_id    = oauth_authorizations.user_id
                  AND m.status     = 'active')
   AND EXISTS (SELECT 1 FROM auth_users u
                WHERE u.id = oauth_authorizations.user_id
                  AND u.default_account_id = oauth_authorizations.user_id)
   AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = oauth_authorizations.user_id);

UPDATE oauth_authorizations
   SET client_pk = (SELECT c.id FROM oauth_clients c WHERE c.client_id = oauth_authorizations.client_id)
 WHERE client_pk IS NULL;

UPDATE oauth_authorizations
   SET resource_id = (
         SELECT r.id FROM identity_oauth_resources r
          WHERE r.audience = COALESCE(json_extract(oauth_authorizations.metadata_json, '$.audience'),
                                      json_extract(oauth_authorizations.metadata_json, '$.resource')))
 WHERE resource_id IS NULL
   AND NOT (json_extract(metadata_json, '$.audience') IS NOT NULL
        AND json_extract(metadata_json, '$.resource') IS NOT NULL
        AND json_extract(metadata_json, '$.audience') <> json_extract(metadata_json, '$.resource'));

CREATE INDEX IF NOT EXISTS idx_oauth_authorizations_account_status ON oauth_authorizations (account_id, status);
CREATE INDEX IF NOT EXISTS idx_oauth_authorizations_client_pk      ON oauth_authorizations (client_pk, status);
CREATE INDEX IF NOT EXISTS idx_oauth_authorizations_resource       ON oauth_authorizations (resource_id);

-- New rows from deployed (legacy) writers: derive the three new columns, never overwrite explicit values.
CREATE TRIGGER IF NOT EXISTS oauth_authorizations_expand_compat_insert
AFTER INSERT ON oauth_authorizations
WHEN NEW.account_id IS NULL OR NEW.client_pk IS NULL OR NEW.resource_id IS NULL
BEGIN
  UPDATE oauth_authorizations
     SET account_id = COALESCE(account_id, (
           SELECT a.id FROM accounts a
            WHERE a.id = NEW.user_id
              AND EXISTS (SELECT 1 FROM account_memberships m
                           WHERE m.account_id = NEW.user_id AND m.user_id = NEW.user_id AND m.status = 'active')
              AND EXISTS (SELECT 1 FROM auth_users u WHERE u.id = NEW.user_id AND u.default_account_id = NEW.user_id))),
         client_pk = COALESCE(client_pk, (SELECT c.id FROM oauth_clients c WHERE c.client_id = NEW.client_id)),
         resource_id = COALESCE(resource_id, (
           SELECT r.id FROM identity_oauth_resources r
            WHERE r.audience = CASE
              WHEN json_extract(NEW.metadata_json, '$.audience') IS NOT NULL
               AND json_extract(NEW.metadata_json, '$.resource') IS NOT NULL
               AND json_extract(NEW.metadata_json, '$.audience') <> json_extract(NEW.metadata_json, '$.resource')
              THEN NULL
              ELSE COALESCE(json_extract(NEW.metadata_json, '$.audience'), json_extract(NEW.metadata_json, '$.resource'))
            END))
   WHERE id = NEW.id;
END;

-- A deployed writer that changes the legacy actor or public client identifier: re-derive, never leave stale.
CREATE TRIGGER IF NOT EXISTS oauth_authorizations_expand_compat_identity_update
AFTER UPDATE OF user_id, client_id ON oauth_authorizations
WHEN NEW.user_id IS NOT OLD.user_id OR NEW.client_id IS NOT OLD.client_id
BEGIN
  UPDATE oauth_authorizations
     SET account_id = CASE WHEN NEW.user_id IS OLD.user_id THEN account_id ELSE (
           SELECT a.id FROM accounts a
            WHERE a.id = NEW.user_id
              AND EXISTS (SELECT 1 FROM account_memberships m
                           WHERE m.account_id = NEW.user_id AND m.user_id = NEW.user_id AND m.status = 'active')
              AND EXISTS (SELECT 1 FROM auth_users u WHERE u.id = NEW.user_id AND u.default_account_id = NEW.user_id)) END,
         client_pk = CASE WHEN NEW.client_id IS OLD.client_id THEN client_pk
                          ELSE (SELECT c.id FROM oauth_clients c WHERE c.client_id = NEW.client_id) END
   WHERE id = NEW.id;
END;

-- Resource metadata arriving after insert (consent step): fill only an empty resource_id, with the same conflict rule.
CREATE TRIGGER IF NOT EXISTS oauth_authorizations_expand_compat_resource_update
AFTER UPDATE OF metadata_json ON oauth_authorizations
WHEN NEW.resource_id IS NULL
BEGIN
  UPDATE oauth_authorizations
     SET resource_id = (
           SELECT r.id FROM identity_oauth_resources r
            WHERE r.audience = CASE
              WHEN json_extract(NEW.metadata_json, '$.audience') IS NOT NULL
               AND json_extract(NEW.metadata_json, '$.resource') IS NOT NULL
               AND json_extract(NEW.metadata_json, '$.audience') <> json_extract(NEW.metadata_json, '$.resource')
              THEN NULL
              ELSE COALESCE(json_extract(NEW.metadata_json, '$.audience'), json_extract(NEW.metadata_json, '$.resource'))
            END)
   WHERE id = NEW.id;
END;
