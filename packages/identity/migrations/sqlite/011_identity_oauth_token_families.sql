-- identity.oauth-server 011 — refresh-token families for rotation and replay handling.
--
-- A family is every token descended from one authorization-code redemption.
-- Rotating a refresh token stamps rotated_at; presenting a rotated token again is a
-- replay and revokes the whole family (refresh tokens and the access tokens issued
-- from them). Rows that predate this migration keep NULL family_id and are never
-- rotated or trusted: the authorization service refuses NULL-family and NULL-bound rows.
-- Additive, no triggers (D1-safe).

ALTER TABLE identity_oauth_refresh_tokens ADD COLUMN family_id TEXT;
ALTER TABLE identity_oauth_refresh_tokens ADD COLUMN rotated_at INTEGER;
ALTER TABLE identity_oauth_access_tokens ADD COLUMN family_id TEXT;

CREATE INDEX IF NOT EXISTS idx_identity_oauth_refresh_tokens_family
  ON identity_oauth_refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS idx_identity_oauth_access_tokens_family
  ON identity_oauth_access_tokens(family_id);

UPDATE identity_schema_meta SET value = '3' WHERE key = 'pack_oauth_server';
