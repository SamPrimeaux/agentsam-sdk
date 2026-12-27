import { sha256Hex } from './account-api-key.js';
import { scopeCovers } from './scope-coverage.js';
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
/** Run states after which no credential issued for that run may be used (shared with ACP delegation). */
export const AGENT_RUN_TERMINAL_STATUSES = Object.freeze(['completed', 'failed', 'cancelled', 'timed_out']);

export async function lookupServiceApiKey(db, bearer, options = {}) {
  const key = String(bearer || '').trim();
  if (!key.startsWith('brk_') || !db?.prepare) return null;

  const keyHash = await sha256Hex(key);
  const columns = `id, account_id, prefix, authority_type, client_type, subject_type, subject_id,
            scopes_json, expires_at_unix, revoked_at_unix`;
  let row;
  try {
    row = await db.prepare(
      `SELECT ${columns}, parent_credential_id, agent_run_id
         FROM agentsam_api_credentials
        WHERE credential_hash = ?
        LIMIT 1`,
    ).bind(keyHash).first();
  } catch (error) {
    // Delegation columns arrive with a D1 migration. Until it is applied no
    // credential can be a delegated child, so credential lookup must keep
    // working rather than fail every service request during a rollout.
    if (!/no such column:?\s*(parent_credential_id|agent_run_id)/i.test(String(error?.message || error))) throw error;
    row = await db.prepare(
      `SELECT ${columns}
         FROM agentsam_api_credentials
        WHERE credential_hash = ?
        LIMIT 1`,
    ).bind(keyHash).first();
  }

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

  // A delegated credential is valid only while its delegation root is: revoking
  // or expiring the root ends every credential issued from it immediately.
  if (row.parent_credential_id) {
    const root = await db.prepare(
      `SELECT account_id, authority_type, parent_credential_id, delegation_max_ttl_seconds, expires_at_unix, revoked_at_unix, scopes_json
         FROM agentsam_api_credentials WHERE id = ? LIMIT 1`,
    ).bind(row.parent_credential_id).first();
    const rootExpires = Number(root?.expires_at_unix || 0);
    if (!root || root.revoked_at_unix || root.account_id !== accountId || root.authority_type !== 'service'
      || root.parent_credential_id || root.delegation_max_ttl_seconds == null
      || (rootExpires > 0 && rootExpires <= now)) return null;
    // Match ASRust's exact KMS ceiling at use time, including existing rows.
    // A previously stored domain wildcard must never authorize a KMS child.
    const kmsScopes = scopes.filter(scope => scope.startsWith('kms.'));
    if (kmsScopes.length) {
      let rootScopes;
      try { rootScopes = JSON.parse(root.scopes_json || '[]'); } catch { return null; }
      if (!Array.isArray(rootScopes) || !rootScopes.every(scope => typeof scope === 'string')
        || kmsScopes.some(scope => !scopeCovers(rootScopes, scope))) return null;
    }
  }

  // A credential issued for an ACP run lives only as long as that run: once the
  // run is terminal, cancel-requested or gone, the credential is dead.
  if (row.agent_run_id) {
    const run = await db.prepare(
      `SELECT status, cancel_requested FROM agentsam_agent_run WHERE id = ? AND account_id = ? LIMIT 1`,
    ).bind(row.agent_run_id, accountId).first();
    if (!run || run.cancel_requested || AGENT_RUN_TERMINAL_STATUSES.includes(run.status)) return null;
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
