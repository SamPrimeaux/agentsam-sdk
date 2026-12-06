import { sha256Hex } from './account-security.js';

export { sha256Hex };

/**
 * Resolve an `aak_*` delegated account credential against the host-owned
 * agentsam_api_credentials registry. AAKs are account subjects only; resource
 * subjects must use a service credential and a consumer that binds that exact
 * resource before authorizing an operation.
 *
 * @param {{ prepare: Function }} db
 * @param {string} bearer
 * @param {{ nowUnix?: number }} [options]
 * @returns {Promise<{ id: string, accountId: string, clientType: string, scopes: string[] } | null>}
 */
export async function lookupAccountApiKey(db, bearer, options = {}) {
  const key = String(bearer || '').trim();
  if (!key.startsWith('aak_') || !db?.prepare) return null;
  const row = await db.prepare(
    'SELECT id, account_id, prefix, authority_type, client_type, subject_type, subject_id, scopes_json, expires_at_unix, revoked_at_unix FROM agentsam_api_credentials WHERE credential_hash=? LIMIT 1',
  ).bind(await sha256Hex(key)).first();
  if (!row || row.authority_type !== 'delegated' || !String(row.prefix || '').startsWith('aak_') || row.revoked_at_unix) return null;
  const accountId = String(row.account_id || '').trim();
  if (!accountId || row.subject_type !== 'account' || String(row.subject_id || '').trim() !== accountId) return null;
  const expires = Number(row.expires_at_unix || 0);
  const now = options.nowUnix ?? Math.floor(Date.now() / 1000);
  if (expires > 0 && expires <= now) return null;
  let scopes = [];
  try { scopes = JSON.parse(row.scopes_json || '[]'); } catch { /* malformed scopes grant nothing */ }
  return { id: String(row.id || ''), accountId, clientType: String(row.client_type || 'cli'), scopes: Array.isArray(scopes) ? scopes.map((scope) => String(scope).trim()).filter(Boolean) : [] };
}
