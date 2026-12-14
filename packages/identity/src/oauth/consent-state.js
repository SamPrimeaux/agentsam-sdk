/**
 * One-use consent receipt persistence. The portable identity transaction store
 * already has expiration and atomic consumption. Reserve a distinct provider
 * namespace; no PKCE verifier or outbound redirect is stored for consent.
 * Hosts with a different schema supply the same issue/consume contract.
 */
const KIND = 'identity.consent.v1';
export function createPortableConsentStateStore(db) {
  if (!db?.prepare) throw new Error('consent_state_requires_db');
  return Object.freeze({
    async issue({ digest, issuer, expiresAt, now }) {
      await db.prepare(`INSERT INTO identity_oauth_transactions
        (state, provider, code_verifier, app_id, expires_at, created_at)
        VALUES (?, ?, '', ?, ?, ?)`).bind(digest, KIND, issuer, expiresAt, now).run();
    },
    async consume({ digest, issuer, now }) {
      return Boolean(await db.prepare(`UPDATE identity_oauth_transactions
        SET consumed_at = ? WHERE state = ? AND provider = ? AND app_id = ?
        AND consumed_at IS NULL AND expires_at > ? RETURNING state`)
        .bind(now, digest, KIND, issuer, now).first());
    },
  });
}
