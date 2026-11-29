import { sha256Hex } from './account-security.js';

export { sha256Hex };

/**
 * Resolve an `aak_*` account API key against `agentsam_api_credentials`.
 * Keys are stored hash-only (sha256 hex of the full key). Revoked, expired and
 * service-authority keys never resolve to an account.
 *
 * @param {{ prepare: Function }} db  D1-compatible database
 * @param {string} bearer             the raw key
 * @param {{ nowUnix?: number }} [options]
 * @returns {Promise<{ accountId: string, scopes: string[] } | null>}
 */
export async function lookupAccountApiKey(db, bearer, options = {}) {
  const key = String(bearer || '').trim();
  if (!key || !db?.prepare) return null;
  const row = await db.prepare(
    'SELECT account_id,authority_type,scopes_json,expires_at_unix,revoked_at_unix FROM agentsam_api_credentials WHERE credential_hash=? LIMIT 1',
  ).bind(await sha256Hex(key)).first();
  if (!row || row.revoked_at_unix || row.authority_type === 'service') return null;
  const expires = Number(row.expires_at_unix || 0);
  const now = options.nowUnix ?? Math.floor(Date.now() / 1000);
  if (expires > 0 && expires < now) return null;
  let scopes = [];
  try { scopes = JSON.parse(row.scopes_json || '[]'); } catch { /* malformed scopes grant nothing */ }
  return { accountId: String(row.account_id), scopes: Array.isArray(scopes) ? scopes : [] };
}
