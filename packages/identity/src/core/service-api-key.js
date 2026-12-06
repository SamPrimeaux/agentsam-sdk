import { sha256Hex } from './account-api-key.js';
export { sha256Hex };

/**
 * Resolve a `brk_*` service credential from the account-owned credential
 * registry. The account is the owner; subject_type/subject_id bind the key to
 * an account, repository, machine instance, or machine connection. Resource
 * subjects are verified against their canonical owner tables here and must
 * still be matched by the consuming route before it grants resource access.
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

  if (!row || row.authority_type !== 'service' || !String(row.prefix || '').startsWith('brk_') || row.revoked_at_unix) return null;

  const accountId = String(row.account_id || '').trim();
  const subjectType = String(row.subject_type || '').trim();
  const subjectId = String(row.subject_id || '').trim();
  if (!accountId || !subjectId || !['account', 'repo', 'instance', 'connection'].includes(subjectType)) return null;
  if (subjectType === 'account') {
    if (subjectId !== accountId) return null;
  } else {
    const subjectQueries = {
      repo: `SELECT id FROM code_repositories WHERE id = ? AND account_id = ? AND is_active = 1 LIMIT 1`,
      instance: `SELECT id FROM terminal_instances WHERE id = ? AND account_id = ? LIMIT 1`,
      connection: `SELECT c.id FROM terminal_connections c
        JOIN terminal_instances i ON i.id = c.instance_id AND i.account_id = c.account_id
        WHERE c.id = ? AND c.account_id = ? LIMIT 1`,
    };
    const owned = await db.prepare(subjectQueries[subjectType]).bind(subjectId, accountId).first();
    if (!owned?.id) return null;
  }

  const expires = Number(row.expires_at_unix || 0);
  const now = options.nowUnix ?? Math.floor(Date.now() / 1000);
  if (expires > 0 && expires <= now) return null;

  let scopes = [];
  try {
    const parsed = JSON.parse(row.scopes_json || '[]');
    if (Array.isArray(parsed)) scopes = parsed.map((scope) => String(scope).trim()).filter(Boolean);
  } catch {
    return null;
  }

  // Service credentials are explicitly scoped. Wildcards never widen a
  // machine/repository/connection principal into account-wide authority.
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
