/**
 * Portable OAuth persistence over the existing identity.oauth-server tables.
 * Targets the D1 binding shape (prepare().bind().first()/all()/run()); SQLite hosts wrap their
 * driver in that shape. No application, tenant or deployment knowledge lives here.
 *
 * Single-use and rotation invariants are enforced by ONE conditional UPDATE ... RETURNING each,
 * so concurrent redemptions cannot both win.
 */
const q = (db, sql, ...params) => db.prepare(sql).bind(...params);

/**
 * Methods required by the provider-neutral OAuth 2.1 authorization-server core.
 * Every storage adapter must implement the same semantics, including atomic code
 * redemption, refresh rotation and durable family revocation.
 */
export const OAUTH_STORE_METHODS = Object.freeze([
  'getClient',
  'insertClient',
  'refreshCimdClient',
  'getResourceByAudience',
  'getResourceById',
  'listResourceScopes',
  'insertGrant',
  'insertCode',
  'redeemCode',
  'insertAccessToken',
  'getAccessToken',
  'insertRefreshToken',
  'getRefreshToken',
  'rotateRefreshToken',
  'isFamilyRevoked',
  'revokeFamily',
]);

export function assertOAuthStoreContract(store) {
  if (!store || (typeof store !== 'object' && typeof store !== 'function')) {
    throw new Error('authorization_server_requires_store');
  }
  const missing = OAUTH_STORE_METHODS.filter((method) => typeof store[method] !== 'function');
  if (missing.length) throw new Error(`oauth_store_contract_incomplete:${missing.join(',')}`);
  return store;
}

export function createPortableOAuthStore(db) {
  if (!db || typeof db.prepare !== 'function') throw new Error('oauth_store_requires_d1_shaped_db');
  return Object.freeze({
    getClient: (clientId) => q(db, 'SELECT * FROM identity_oauth_clients WHERE client_id = ?', clientId).first(),

    insertClient: (c) => q(db,
      `INSERT INTO identity_oauth_clients
         (id, client_id, name, redirect_uris_json, grant_types_json, token_endpoint_auth_method, client_secret_hash,
          registration_method, registered_scope, metadata_expires_at, created_at, updated_at, cimd_auth_metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      c.id, c.client_id, c.name, c.redirect_uris_json, c.grant_types_json,
      c.token_endpoint_auth_method || 'none', c.client_secret_hash ?? null,
      c.registration_method, c.registered_scope ?? null, c.metadata_expires_at ?? null, c.now, c.now, c.cimd_auth_metadata_json ?? null).run(),

    /** Refresh a CIMD client in place. Never touches static or DCR clients. */
    refreshCimdClient: (c) => q(db,
      `UPDATE identity_oauth_clients
          SET name = ?, redirect_uris_json = ?, grant_types_json = ?, registered_scope = ?,
              metadata_expires_at = ?, updated_at = ?, token_endpoint_auth_method = ?, cimd_auth_metadata_json = ?
        WHERE client_id = ? AND registration_method = 'cimd'`,
      c.name, c.redirect_uris_json, c.grant_types_json, c.registered_scope ?? null,
      c.metadata_expires_at, c.now, c.token_endpoint_auth_method, c.cimd_auth_metadata_json, c.client_id).run(),

    /** Atomic across instances; reuse existing expiring Identity transaction store. */
    async consumeClientAssertion({ digest, issuer, expiresAt, now }) {
      const kind = 'identity.client-assertion.v1';
      await q(db, 'DELETE FROM identity_oauth_transactions WHERE provider=? AND expires_at<=?', kind, now).run();
      return Boolean(await q(db,
        `INSERT INTO identity_oauth_transactions (state,provider,code_verifier,app_id,expires_at,created_at,consumed_at)
         VALUES (?,?,'',?,?,?,?) ON CONFLICT(state) DO NOTHING RETURNING state`,
        digest, kind, issuer, expiresAt, now, now).first());
    },

    getResourceByAudience: (audience) => q(db, 'SELECT id, audience, is_active FROM identity_oauth_resources WHERE audience = ?', audience).first(),
    getResourceById: (id) => q(db, 'SELECT id, audience, is_active FROM identity_oauth_resources WHERE id = ?', id).first(),
    async listResourceScopes(resourceId) {
      const r = await q(db,
        `SELECT rs.scope AS scope, rs.required AS required, rs.sort_order AS sort_order,
                s.label AS label, s.description AS description, s.category AS category, s.sensitivity AS sensitivity
           FROM identity_oauth_resource_scopes rs
           JOIN identity_oauth_scopes s ON s.scope = rs.scope AND s.is_active = 1
          WHERE rs.resource_id = ? ORDER BY rs.sort_order, rs.scope`, resourceId).all();
      return r.results || [];
    },

    insertGrant: (g) => q(db,
      `INSERT INTO identity_oauth_grants (id, client_id, user_id, scopes_json, created_at, account_id, resource_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, g.id, g.client_id, g.user_id, g.scopes_json, g.now, g.account_id, g.resource_id).run(),

    insertCode: (c) => q(db,
      `INSERT INTO identity_oauth_authorization_codes
         (code_hash, client_id, user_id, redirect_uri, scopes_json, code_challenge, code_challenge_method,
          expires_at, created_at, account_id, resource_id, nonce, auth_time)
       VALUES (?, ?, ?, ?, ?, ?, 'S256', ?, ?, ?, ?, ?, ?)`,
      c.code_hash, c.client_id, c.user_id, c.redirect_uri, c.scopes_json, c.code_challenge,
      c.expires_at, c.now, c.account_id, c.resource_id, c.nonce ?? null, c.auth_time ?? null).run(),

    /** Atomic single-use redemption: exactly one caller gets the row. */
    redeemCode: (codeHash, now) => q(db,
      `UPDATE identity_oauth_authorization_codes
          SET consumed_at = ?
        WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?
        RETURNING *`, now, codeHash, now).first(),

    insertAccessToken: (t) => q(db,
      `INSERT INTO identity_oauth_access_tokens
         (token_hash, client_id, user_id, scopes_json, expires_at, created_at, account_id, resource_id, family_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      t.token_hash, t.client_id, t.user_id, t.scopes_json, t.expires_at, t.now, t.account_id, t.resource_id, t.family_id).run(),
    getAccessToken: (hash) => q(db, 'SELECT * FROM identity_oauth_access_tokens WHERE token_hash = ?', hash).first(),

    insertRefreshToken: (t) => q(db,
      `INSERT INTO identity_oauth_refresh_tokens
         (token_hash, client_id, user_id, scopes_json, expires_at, created_at, account_id, resource_id, family_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      t.token_hash, t.client_id, t.user_id, t.scopes_json, t.expires_at, t.now, t.account_id, t.resource_id, t.family_id).run(),
    getRefreshToken: (hash) => q(db, 'SELECT * FROM identity_oauth_refresh_tokens WHERE token_hash = ?', hash).first(),

    /** Atomic rotation: only a live, never-rotated token can be rotated, once. */
    rotateRefreshToken: (hash, now) => q(db,
      `UPDATE identity_oauth_refresh_tokens
          SET rotated_at = ?
        WHERE token_hash = ? AND rotated_at IS NULL AND revoked_at IS NULL AND expires_at > ?
        RETURNING *`, now, hash, now).first(),

    releaseRefreshToken: (hash, rotatedAt) => q(db,
      `UPDATE identity_oauth_refresh_tokens SET rotated_at = NULL
        WHERE token_hash = ? AND rotated_at = ? AND revoked_at IS NULL`, hash, rotatedAt).run(),

    // A revoked ancestor is a durable family tombstone, including tokens
    // minted concurrently with revocation. Do not rely on updating only the
    // rows that existed when the revocation request ran.
    async isFamilyRevoked(familyId) {
      const row = await q(db,
        `SELECT 1 AS revoked FROM identity_oauth_refresh_tokens
           WHERE family_id = ? AND revoked_at IS NOT NULL
         UNION ALL SELECT 1 FROM identity_oauth_access_tokens
           WHERE family_id = ? AND revoked_at IS NOT NULL LIMIT 1`,
        familyId, familyId).first();
      return !!row;
    },

    async revokeFamily(familyId, now) {
      await q(db, 'UPDATE identity_oauth_refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL', now, familyId).run();
      await q(db, 'UPDATE identity_oauth_access_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL', now, familyId).run();
    },
  });
}
