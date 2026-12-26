/**
 * Account-owned D1 adapter for the shared OAuthStore contract.
 *
 * The authorization-server implementation and persistence contract live in the identity package.
 * This adapter maps that contract onto the existing account-owned hosted tables; the portable
 * adapter maps the same contract onto identity_oauth_* tables. Both use the same resource/scope
 * registry and authorization-server policy. No OAuth logic belongs in the Local Studio host.
 *
 * Hosted mapping:
 *   code + consent record   -> oauth_authorizations (authorization_code_hash, account_id, client_pk, resource_id)
 *   consent grant           -> oauth_client_grants
 *   refresh token (+family) -> oauth_refresh_tokens (scope/resource/actor come from its authorization)
 *   access token            -> oauth_access_tokens  (family comes from its refresh token)
 * Public client_id (oauth_clients.client_id) and internal id (oauth_clients.id) are never mixed:
 * the AS speaks public ids, foreign keys use internal ids.
 */
import { createPortableOAuthStore } from './oauth-store.js';

const q = (db, sql, ...params) => db.prepare(sql).bind(...params);
const rand = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
const split = (s) => String(s || '').split(/\s+/).filter(Boolean);

export function createAccountOwnedD1OAuthStore(db, {
  dcrOwner, dcrClientIdPrefix,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('hosted_oauth_store_requires_d1');
  if (!dcrOwner?.accountId) throw new Error('hosted_oauth_store_requires_dcrOwnerAccount');
  if (!dcrClientIdPrefix) throw new Error('hosted_oauth_store_requires_dcrClientIdPrefix');
  const registry = createPortableOAuthStore(db); // resource + scope registry are the same canonical tables

  // Hosted oauth_clients has no registration_method/metadata_expires_at columns
  // (no schema change in this slice). CIMD rows carry an explicit marker in
  // description — the one free-text column no hosted flow reads — encoding the
  // metadata expiry the registry computed from Cache-Control. A pre-existing
  // static client whose id happens to be an https URL has no marker and stays
  // static; only rows this adapter inserted as CIMD are ever refreshed.
  const CIMD_MARKER = /^agentsam:cimd:v1:expires=(\d+)$/;
  const cimdMarker = (expiresAt) => `agentsam:cimd:v1:expires=${Math.floor(Number(expiresAt) || 0)}`;
  const clientRow = (r) => {
    if (!r) return r;
    const cimd = CIMD_MARKER.exec(String(r.description || ''));
    return {
      id: r.id, client_id: r.client_id, name: r.display_name || r.name,
      redirect_uris_json: r.redirect_uris, grant_types_json: r.grant_types,
      registered_scope: split((() => { try { return JSON.parse(r.allowed_scopes || '[]').join(' '); } catch { return ''; } })()).join(' ') || null,
      registration_method: cimd ? 'cimd' : (r.client_id.startsWith(dcrClientIdPrefix) ? 'dcr' : 'static'),
      metadata_expires_at: cimd ? Number(cimd[1]) : null,
      token_endpoint_auth_method: r.token_endpoint_auth_method,
      cimd_auth_metadata_json: r.cimd_auth_metadata_json,
      client_secret_hash: r.client_secret_hash || null, owner_account_id: r.owner_account_id || null,
    };
  };

  const refreshRowSql = `
    SELECT rt.id AS id, rt.token_hash, c.client_id AS client_id, a.user_id AS user_id, a.scope AS scope,
           rt.account_id AS account_id, a.resource_id AS resource_id, rt.family_id AS family_id,
           rt.expires_at_unix AS expires_at, rt.used_at_unix AS rotated_at, rt.revoked_at_unix AS revoked_at,
           rt.authorization_id AS authorization_id
      FROM oauth_refresh_tokens rt
      JOIN oauth_authorizations a ON a.id = rt.authorization_id
      JOIN oauth_clients c ON c.id = rt.client_id`;
  const withScopes = (r) => r && ({ ...r, scopes_json: JSON.stringify(split(r.scope)) });

  return Object.freeze({
    getResourceByAudience: registry.getResourceByAudience,
    getResourceById: registry.getResourceById,
    listResourceScopes: registry.listResourceScopes,

    async getClient(clientId) {
      return clientRow(await q(db, 'SELECT * FROM oauth_clients WHERE client_id = ? AND is_active = 1', clientId).first());
    },

    /**
     * Dynamic registration (DCR) and first-sight CIMD persistence: public,
     * PKCE-only, owned by the configured system registrant. CIMD inserts are
     * idempotent under concurrent first sight (conflict updates only a row
     * already marked CIMD, never a static/DCR client).
     */
    insertClient: (c) => q(db,
      `INSERT INTO oauth_clients
         (id, client_id, client_secret_hash, name, display_name, description, owner_account_id, redirect_uris,
          allowed_scopes, grant_types, token_endpoint_auth_method, client_type, is_active, is_first_party,
          requires_pkce, created_at, updated_at, cimd_auth_metadata_json)
       VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 1, ?, ?, ?)
       ON CONFLICT(client_id) DO UPDATE SET
         name = excluded.name, display_name = excluded.display_name,
         description = excluded.description, redirect_uris = excluded.redirect_uris,
         allowed_scopes = excluded.allowed_scopes, grant_types = excluded.grant_types,
         updated_at = excluded.updated_at, token_endpoint_auth_method = excluded.token_endpoint_auth_method,
         client_type = excluded.client_type, cimd_auth_metadata_json = excluded.cimd_auth_metadata_json
       WHERE oauth_clients.description LIKE 'agentsam:cimd:v1:%'`,
      c.id, c.client_id, c.name, c.name,
      c.registration_method === 'cimd' ? cimdMarker(c.metadata_expires_at) : null,
      dcrOwner.accountId, c.redirect_uris_json,
      JSON.stringify(split(c.registered_scope)), c.grant_types_json, c.token_endpoint_auth_method || 'none',
      c.token_endpoint_auth_method === 'private_key_jwt' && !JSON.parse(c.cimd_auth_metadata_json || '{}').methods?.includes('none') ? 'confidential' : 'public',
      c.now, c.now, c.cimd_auth_metadata_json ?? null).run(),

    /** Refresh a CIMD client in place. Never touches static or DCR clients. */
    refreshCimdClient: (c) => q(db,
      `UPDATE oauth_clients
          SET name = ?, display_name = ?, description = ?, redirect_uris = ?,
              allowed_scopes = ?, grant_types = ?, updated_at = ?, token_endpoint_auth_method = ?, client_type = ?, cimd_auth_metadata_json = ?
        WHERE client_id = ? AND description LIKE 'agentsam:cimd:v1:%'`,
      c.name, c.name, cimdMarker(c.metadata_expires_at), c.redirect_uris_json,
      JSON.stringify(split(c.registered_scope)), c.grant_types_json, c.now, c.token_endpoint_auth_method,
      c.token_endpoint_auth_method === 'private_key_jwt' && !JSON.parse(c.cimd_auth_metadata_json || '{}').methods?.includes('none') ? 'confidential' : 'public',
      c.cimd_auth_metadata_json, c.client_id).run(),

    /** Atomic assertion replay protection in the existing hosted OAuth nonce authority. */
    async consumeClientAssertion({ digest, issuer, expiresAt, now }) {
      const provider = 'identity.client-assertion.v1';
      await q(db, 'DELETE FROM oauth_state_nonces WHERE provider=? AND expires_at<=?', provider, now).run();
      return Boolean(await q(db,
        `INSERT INTO oauth_state_nonces (id,provider,state_hash,metadata_json,expires_at,created_at,consumed_at)
         VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING id`,
        'assertion_' + digest, provider, digest, JSON.stringify({ issuer }), expiresAt, now, now).first());
    },

    async insertGrant(g) {
      await q(db,
        `INSERT INTO oauth_client_grants (account_id, client_id, status, granted_scopes_json, authorized_at_unix, last_authorized_at_unix)
         SELECT ?, c.id, 'active', ?, ?, ? FROM oauth_clients c WHERE c.client_id = ?
         ON CONFLICT(account_id, client_id) DO UPDATE SET
           status = 'active', granted_scopes_json = excluded.granted_scopes_json,
           last_authorized_at_unix = excluded.last_authorized_at_unix, revoked_at_unix = NULL`,
        g.account_id, g.scopes_json, g.now, g.now, g.client_id).run();
    },

    async insertCode(c) {
      const meta = JSON.stringify({ ...(c.nonce ? { nonce: c.nonce } : {}), ...(c.auth_time ? { auth_time: c.auth_time } : {}) });
      const r = await q(db,
        `INSERT INTO oauth_authorizations
           (id, client_id, user_id, redirect_uri, scope, state, code_challenge, code_challenge_method, status,
            expires_at, approved_at, authorization_code_hash, metadata_json, created_at, updated_at, account_id, client_pk, resource_id)
         SELECT ?, c.client_id, ?, ?, ?, '', ?, 'S256', 'approved', ?, ?, ?, ?, ?, ?, ?, c.id, ?
           FROM oauth_clients c WHERE c.client_id = ?`,
        `oaa_${rand()}`, c.user_id, c.redirect_uri, JSON.parse(c.scopes_json).join(' '),
        c.code_challenge, c.expires_at, c.now, c.code_hash, meta, c.now, c.now, c.account_id, c.resource_id, c.client_id).run();
      if (!(r.meta?.changes > 0)) throw new Error('hosted_oauth_store_unknown_client');
    },

    /** Single-use: clearing the hash is the consume step, conditional on a live approved row. */
    async redeemCode(codeHash, now) {
      const hit = await q(db,
        `UPDATE oauth_authorizations SET authorization_code_hash = NULL, updated_at = ?
          WHERE authorization_code_hash = ? AND status = 'approved' AND expires_at > ?
          RETURNING id`, now, codeHash, now).first();
      if (!hit) return null;
      const a = await q(db, 'SELECT * FROM oauth_authorizations WHERE id = ?', hit.id).first();
      const meta = (() => { try { return JSON.parse(a.metadata_json || '{}'); } catch { return {}; } })();
      return {
        code_hash: codeHash, authorization_id: a.id, client_id: a.client_id, user_id: a.user_id, redirect_uri: a.redirect_uri,
        scopes_json: JSON.stringify(split(a.scope)), code_challenge: a.code_challenge, expires_at: a.expires_at,
        account_id: a.account_id, resource_id: a.resource_id, nonce: meta.nonce ?? null, auth_time: meta.auth_time ?? null,
      };
    },

    insertRefreshToken: (t) => q(db,
      `INSERT INTO oauth_refresh_tokens (id, account_id, client_id, authorization_id, family_id, token_hash, issued_at_unix, expires_at_unix)
       SELECT ?, ?, c.id, ?, ?, ?, ?, ? FROM oauth_clients c WHERE c.client_id = ?`,
      t.id, t.account_id, t.authorization_id, t.family_id, t.token_hash, t.now, t.expires_at, t.client_id).run(),

    insertAccessToken: (t) => db.batch([q(db,
      `INSERT INTO oauth_access_tokens
         (id, account_id, client_id, authorization_id, audience, token_hash, prefix, scopes_json, refresh_token_id, issued_at_unix, expires_at_unix)
       SELECT ?, ?, c.id, ?, r.audience, ?, ?, ?, ?, ?, ? FROM oauth_clients c, identity_oauth_resources r
        WHERE c.client_id = ? AND r.id = ?`,
      t.id, t.account_id, t.authorization_id, t.token_hash, t.token_hash.slice(0, 8), t.scopes_json, t.refresh_token_id ?? null,
      t.now, t.expires_at, t.client_id, t.resource_id),
      // Only a persisted token advances the client usage receipt, never a
      // failed authentication or code exchange. Avoid timestamp regression.
      q(db, `UPDATE oauth_clients SET last_used_at = MAX(COALESCE(last_used_at, 0), ?)
        WHERE client_id = ? AND EXISTS (SELECT 1 FROM oauth_access_tokens t WHERE t.id = ? AND t.client_id = oauth_clients.id)`,
        t.now, t.client_id, t.id),
    ]),

    async getAccessToken(hash) {
      return q(db,
        `SELECT t.token_hash, c.client_id AS client_id, a.user_id AS user_id, t.scopes_json AS scopes_json,
                t.expires_at_unix AS expires_at, t.revoked_at_unix AS revoked_at, t.account_id AS account_id,
                res.id AS resource_id, COALESCE(rt.family_id, 'fam_acc_' || t.id) AS family_id, t.authorization_id AS authorization_id
           FROM oauth_access_tokens t
           JOIN oauth_authorizations a ON a.id = t.authorization_id
           JOIN oauth_clients c ON c.id = t.client_id
           JOIN identity_oauth_resources res ON res.audience = t.audience
           LEFT JOIN oauth_refresh_tokens rt ON rt.id = t.refresh_token_id
          WHERE t.token_hash = ?`, hash).first();
    },

    async getRefreshToken(hash) {
      return withScopes(await q(db, `${refreshRowSql} WHERE rt.token_hash = ?`, hash).first());
    },

    /** Atomic rotation: only a live, never-used refresh token can be rotated, exactly once. */
    async rotateRefreshToken(hash, now) {
      const hit = await q(db,
        `UPDATE oauth_refresh_tokens SET used_at_unix = ?
          WHERE token_hash = ? AND used_at_unix IS NULL AND revoked_at_unix IS NULL AND expires_at_unix > ?
          RETURNING id`, now, hash, now).first();
      if (!hit) return null;
      return withScopes(await q(db, `${refreshRowSql} WHERE rt.id = ?`, hit.id).first());
    },

    /** Undo a rotation whose replacement could not be issued. */
    releaseRefreshToken: (hash, rotatedAt) => q(db,
      `UPDATE oauth_refresh_tokens SET used_at_unix = NULL
        WHERE token_hash = ? AND used_at_unix = ? AND revoked_at_unix IS NULL`, hash, rotatedAt).run(),

    async isFamilyRevoked(familyId) {
      const row = await q(db,
        `SELECT 1 AS revoked FROM oauth_refresh_tokens WHERE family_id = ? AND revoked_at_unix IS NOT NULL
         UNION ALL SELECT 1 FROM oauth_access_tokens t JOIN oauth_refresh_tokens rt ON rt.id = t.refresh_token_id
          WHERE rt.family_id = ? AND t.revoked_at_unix IS NOT NULL LIMIT 1`, familyId, familyId).first();
      return !!row;
    },

    async revokeFamily(familyId, now) {
      await q(db, `UPDATE oauth_access_tokens SET revoked_at_unix = ?, revoked_reason = 'family_revoked'
                    WHERE revoked_at_unix IS NULL AND (
                      refresh_token_id IN (SELECT id FROM oauth_refresh_tokens WHERE family_id = ?)
                      OR ('fam_acc_' || id) = ?)`, now, familyId, familyId).run();
      await q(db, `UPDATE oauth_refresh_tokens SET revoked_at_unix = ?, revoked_reason = 'family_revoked'
                    WHERE family_id = ? AND revoked_at_unix IS NULL`, now, familyId).run();
    },
  });
}

/** Hosted compatibility adapter for the existing one-use OAuth state table. */
export function createAccountOwnedD1ConsentStateStore(db) {
  const provider = 'identity.consent.v1';
  return Object.freeze({
    issue: ({ digest, issuer, actorId, expiresAt, now }) => q(db,
      `INSERT INTO oauth_state_nonces (id,user_id,provider,state_hash,metadata_json,expires_at,created_at)
       VALUES (?,?,?,?,?,?,?)`,
      'consent_' + digest, actorId, provider, digest, JSON.stringify({ issuer }), expiresAt, now).run(),
    async consume({ digest, issuer, actorId, now }) {
      return Boolean(await q(db,
        `UPDATE oauth_state_nonces SET consumed_at = ?
          WHERE id = ? AND provider = ? AND state_hash = ? AND user_id = ?
            AND metadata_json = ? AND consumed_at IS NULL AND expires_at > ?
          RETURNING id`,
        now, 'consent_' + digest, provider, digest, actorId, JSON.stringify({ issuer }), now).first());
    },
  });
}


/** Backwards-compatible names for existing Local Studio callers. */
export const createHostedOAuthStore = createAccountOwnedD1OAuthStore;
export const createHostedConsentStateStore = createAccountOwnedD1ConsentStateStore;
