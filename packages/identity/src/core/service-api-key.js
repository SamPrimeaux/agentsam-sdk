import { sha256Hex } from './account-api-key.js';
export { sha256Hex };

/**
 * Resolve a brk_* service credential from the account-owned credential
 * registry. Service keys never resolve as human/account API keys.
 *
 * @param {{ prepare: Function }} db
 * @param {string} bearer
 * @param {{ nowUnix?: number }} [options]
 * @returns {Promise<{
 *   id: string,
 *   accountId: string,
 *   clientType: string,
 *   subjectType: string,
 *   subjectId: string,
 *   scopes: string[]
 * } | null>}
 */
export async function lookupServiceApiKey(db, bearer, options = {}) {
  const key = String(bearer || '').trim();
  if (!key.startsWith('brk_') || !db?.prepare) return null;

  const row = await db.prepare(
    `SELECT id, account_id, prefix, authority_type, client_type, subject_type, subject_id,
            scopes_json, expires_at_unix, revoked_at_unix
       FROM agentsam_api_credentials
      WHERE credential_hash = ?
      LIMIT 1`,
  ).bind(await sha256Hex(key)).first();

  if (!row || row.authority_type !== 'service' || row.prefix !== 'brk_' || row.revoked_at_unix) return null;

  const expires = Number(row.expires_at_unix || 0);
  const now = options.nowUnix ?? Math.floor(Date.now() / 1000);
  if (expires > 0 && expires <= now) return null;

  const accountId = String(row.account_id || '').trim();
  const subjectType = String(row.subject_type || 'account').trim();
  const subjectId = String(row.subject_id || accountId).trim();
  if (!accountId || subjectType !== 'account' || subjectId !== accountId) return null;

  let scopes = [];
  try {
    const parsed = JSON.parse(row.scopes_json || '[]');
    if (Array.isArray(parsed)) scopes = parsed.map((scope) => String(scope).trim()).filter(Boolean);
  } catch {
    return null;
  }

  // Service credentials are explicitly scoped. Legacy wildcard service rows
  // fail closed rather than silently receiving account-wide authority.
  if (!scopes.length || scopes.includes('*')) return null;

  return {
    id: String(row.id),
    accountId,
    clientType: String(row.client_type || 'integration'),
    subjectType,
    subjectId,
    scopes: [...new Set(scopes)],
  };
}
