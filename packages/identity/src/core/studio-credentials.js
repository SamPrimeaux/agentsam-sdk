/**
 * Mint AgentSam delegated account (aak_*) and service (brk_*) credentials.
 * Hash-only at rest in agentsam_api_credentials; plaintext returned once.
 *
 * Canonical credential authority. The Local Studio Worker and every other
 * host bind to this module instead of keeping a competing mint
 * implementation; hosts inject their own context through `env`:
 * - `env.AGENTSAM_VAULT_ACTOR`: minted_by identity for host-minted rows
 *   (defaults to 'agentsam').
 * - `env.assertRunLineage(db, policy, accountId, runId)`: host run-lineage
 *   check for run-bound issuance (defaults to the generic agent-run walk
 *   below, which carries the same terminal/cancel/depth semantics).
 */

import { AGENT_RUN_TERMINAL_STATUSES } from './service-api-key.js';
import { scopeCovers } from './scope-coverage.js';
export { scopeCovers };

const DEFAULT_VAULT_ACTOR = 'agentsam';

function vaultActor(env) {
  const actor = env && typeof env.AGENTSAM_VAULT_ACTOR !== 'undefined'
    ? String(env.AGENTSAM_VAULT_ACTOR).trim()
    : '';
  return actor || DEFAULT_VAULT_ACTOR;
}

function rejectRun(code, status = 403) {
  return Object.assign(new Error(code), { code, status });
}

/**
 * Generic run-lineage check used when the host does not inject its own:
 * a run anchors authority only while it and every ancestor belong to the
 * account, none is cancelled or finished, there is no cycle, and the chain
 * is within the account policy's spawn depth.
 */
async function defaultAssertRunLineage(db, policy, accountId, runId) {
  const seen = new Set();
  let id = runId;
  let depth = 0;
  while (id) {
    if (seen.has(id)) throw rejectRun('spawn_parent_cycle', 409);
    seen.add(id);
    const row = await db.prepare(
      'SELECT id,parent_run_id,status,cancel_requested FROM agentsam_agent_run WHERE id=? AND account_id=?',
    ).bind(id, accountId).first();
    if (!row) throw rejectRun('parent_run_not_found', 404);
    if (row.cancel_requested || AGENT_RUN_TERMINAL_STATUSES.includes(row.status)) {
      throw rejectRun('parent_run_terminal', 409);
    }
    depth += 1;
    if (!Number.isInteger(policy.max_spawn_depth) || depth > policy.max_spawn_depth) {
      throw rejectRun('spawn_depth_exceeded');
    }
    id = row.parent_run_id;
  }
  return { depth };
}

function runLineageHook(env) {
  return env && typeof env.assertRunLineage === 'function' ? env.assertRunLineage : defaultAssertRunLineage;
}
const CLIENT_TYPES = new Set(['cli', 'ci', 'agent', 'integration']);
const SUBJECT_TYPES = new Set(['account', 'repo', 'instance', 'connection']);
// Bound on simultaneously live credentials one delegation root may have issued.
export const MAX_ACTIVE_DELEGATED_CHILDREN = 64;

export class DelegationError extends Error {
  constructor(code, status = 403, detail = '') {
    super(detail ? `${code}:${detail}` : code);
    this.code = code;
    this.status = status;
  }
}

function trim(value) {
  return value == null ? '' : String(value).trim();
}

function requireDb(env) {
  return env?.DB && typeof env.DB.prepare === 'function' ? env.DB : null;
}

function idFor(prefix = 'aakcred') {
  const arr = new Uint8Array(10);
  crypto.getRandomValues(arr);
  const hex = Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

function randomToken(prefix, bytes = 24) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  const hex = Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

async function sha256Hex(value) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value || '')));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseScopes(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Scopes come exclusively from the active agentsam_capabilities registry.
 * Account credentials may use the account-wide wildcard; service credentials
 * must enumerate explicit capabilities. Read-only is derived from is_mutating.
 * KMS is a separate exact-scope authority; presets may not opt into it.
 */
export async function resolveCredentialScopes(db, kind, input = {}) {
  const requested = Array.isArray(input.scopes) ? input.scopes.map(trim).filter(Boolean) : [];
  const preset = trim(input.permissions).toLowerCase();

  if (kind === 'service') {
    if (requested.includes('*')) throw new Error('service_wildcard_forbidden');
    if (!requested.length && preset !== 'read-only') throw new Error('scopes_required');
  } else if (!requested.length && preset !== 'read-only') {
    if (preset === 'all' || !preset) return ['*'];
    throw new Error('scopes_required');
  }
  // Do not imply KMS access through a domain wildcard or silently discard
  // exact cryptographic scopes when normalizing account-wide grants.
  if (requested.some(scope => scope.startsWith('kms.') && scope.includes('*'))
      || (requested.includes('*') && requested.some(scope => scope.startsWith('kms.')))) {
    throw new Error('kms_exact_scopes_required');
  }
  if (kind === 'account' && requested.includes('*')) return ['*'];

  const { results } = await db
    .prepare('SELECT capability_key, domain, is_mutating FROM agentsam_capabilities WHERE is_active = 1')
    .all();
  const rows = results || [];
  if (!requested.length) {
    const readOnly = rows.filter((row) => !row.is_mutating && !String(row.capability_key).startsWith('kms.')).map((row) => row.capability_key).sort();
    if (!readOnly.length) throw new Error('no_read_only_capabilities');
    return readOnly;
  }

  const keys = new Set(rows.map((row) => row.capability_key));
  const domains = new Set();
  for (const row of rows) {
    const parts = String(row.domain).split('.');
    for (let i = 1; i <= parts.length; i += 1) domains.add(parts.slice(0, i).join('.'));
  }
  const unknown = requested.filter(
    (scope) => scope !== '*' && !keys.has(scope) && !(scope.endsWith('.*') && domains.has(scope.slice(0, -2))),
  );
  if (unknown.length) throw new Error('unknown_scopes:' + unknown.join(','));
  return [...new Set(requested)];
}

/** Verify a polymorphic subject against its canonical account-owned table. */
async function assertCredentialSubject(db, accountId, subjectType, subjectId) {
  if (!SUBJECT_TYPES.has(subjectType)) throw new Error('credential_subject_type_invalid');
  if (!subjectId) throw new Error('credential_subject_id_required');
  if (subjectType === 'account') {
    if (subjectId !== accountId) throw new Error('credential_subject_account_mismatch');
    return;
  }

  const queries = {
    repo: `SELECT id FROM code_repositories WHERE id = ? AND account_id = ? AND is_active = 1 LIMIT 1`,
    instance: `SELECT id FROM terminal_instances WHERE id = ? AND account_id = ? LIMIT 1`,
    connection: `SELECT c.id FROM terminal_connections c
      JOIN terminal_instances i ON i.id = c.instance_id AND i.account_id = c.account_id
      WHERE c.id = ? AND c.account_id = ? LIMIT 1`,
  };
  const row = await db.prepare(queries[subjectType]).bind(subjectId, accountId).first();
  if (!row?.id) throw new Error('credential_subject_not_found');
}

/**
 * @param {object} env
 * @param {{
 *   accountId: string,
 *   kind: 'account' | 'service',
 *   name?: string,
 *   clientType?: string,
 *   subjectType?: 'account' | 'repo' | 'instance' | 'connection',
 *   subjectId?: string,
 *   expiresAtUnix?: number | null,
 *   mintedBy?: string,
 *   scopes?: string[],
 *   permissions?: 'all' | 'read-only' | 'custom',
 *   rotatedFrom?: string | null,
 * }} input
 */
/**
 * Delegation columns ship in a D1 migration. Until it is applied, ordinary
 * (non-delegated) credential operations must keep working: a rollout that
 * lands the Worker before the migration must never break minting or listing.
 */
export function isMissingDelegationSchema(error) {
  return /(no such column|no column named)[:\s]+\w*\.?(parent_credential_id|delegation_max_ttl_seconds|agent_run_id)/i
    .test(String(error?.message || error));
}

export async function mintStudioCredential(env, input = {}) {
  const db = requireDb(env);
  if (!db) throw new Error('database_unavailable');

  const accountId = trim(input.accountId);
  if (!accountId) throw new Error('account_id_required');

  const rawKind = trim(input.kind).toLowerCase();
  if (rawKind && !['account', 'service'].includes(rawKind)) throw new Error('credential_kind_invalid');
  const kind = rawKind || 'account';
  const authorityType = kind === 'service' ? 'service' : 'delegated';
  const tokenPrefix = kind === 'service' ? 'brk' : 'aak';
  const envName = kind === 'service' ? 'AGENTSAM_BRIDGE_KEY' : 'AGENTSAM_API_KEY';
  const idPrefix = kind === 'service' ? 'brkcred' : 'aakcred';

  const label = trim(input.name) || (kind === 'service' ? 'AgentSam service credential' : 'AgentSam account credential');
  const suppliedClientType = trim(input.clientType);
  if (suppliedClientType && !CLIENT_TYPES.has(suppliedClientType)) throw new Error('credential_client_type_invalid');
  const clientType = suppliedClientType || (kind === 'service' ? 'integration' : 'cli');

  const subjectType = trim(input.subjectType).toLowerCase() || 'account';
  const subjectId = trim(input.subjectId) || accountId;
  if (kind === 'account' && subjectType !== 'account') throw new Error('account_credential_subject_must_be_account');
  await assertCredentialSubject(db, accountId, subjectType, subjectId);

  const scopes = await resolveCredentialScopes(db, kind, input);
  if (subjectType !== 'account' && scopes.some(scope => scope.startsWith('kms.'))) {
    throw new Error('kms_account_subject_required');
  }
  const rotatedFrom = trim(input.rotatedFrom) || null;

  const secret = randomToken(tokenPrefix, 24);
  if (!secret.startsWith(`${tokenPrefix}_`)) throw new Error('token_prefix_mismatch');
  const credentialHash = await sha256Hex(secret);
  const prefix = `${secret.slice(0, 10)}…`;
  const id = idFor(idPrefix);
  const now = Math.floor(Date.now() / 1000);
  const rawExp = input.expiresAtUnix;
  const expiresAt = rawExp == null ? null : Number(rawExp);
  if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now)) {
    throw new Error('credential_expiration_invalid');
  }

  const parentCredentialId = trim(input.parentCredentialId) || null;
  const delegationMaxTtl = input.delegationMaxTtlSeconds == null ? null : Math.floor(Number(input.delegationMaxTtlSeconds));
  if (delegationMaxTtl != null) {
    if (kind !== 'service') throw new Error('delegation_requires_service_credential');
    if (parentCredentialId) throw new Error('delegation_depth_exceeded');
    if (!Number.isFinite(delegationMaxTtl) || delegationMaxTtl < 60 || delegationMaxTtl > 86400) throw new Error('delegation_ttl_invalid');
  }
  const agentRunId = trim(input.agentRunId) || null;
  if (agentRunId && !parentCredentialId) throw new Error('agent_run_requires_delegation');
  const delegated = parentCredentialId != null || delegationMaxTtl != null;
  const columns = [
    id, accountId, credentialHash, prefix, label,
    authorityType, clientType, subjectType, subjectId,
    JSON.stringify(scopes), now, expiresAt, trim(input.mintedBy) || vaultActor(env), rotatedFrom,
    ...(delegated ? [parentCredentialId, delegationMaxTtl, agentRunId] : []),
  ];
  const insertColumns = `id, account_id, credential_hash, prefix, label,
        authority_type, client_type, subject_type, subject_id,
        scopes_json, created_at_unix, expires_at_unix, minted_by, rotated_from${delegated ? `,
        parent_credential_id, delegation_max_ttl_seconds, agent_run_id` : ''}`;
  if (!parentCredentialId) {
    if (rotatedFrom) {
      // Re-check the source at insertion time so concurrent revocation cannot
      // be bypassed by a rotation which read the old row just before revocation.
      const result=await db.prepare(`INSERT INTO agentsam_api_credentials (${insertColumns})
        SELECT ${columns.map(() => '?').join(', ')}
        WHERE EXISTS (SELECT 1 FROM agentsam_api_credentials p WHERE p.id=? AND p.account_id=?
          AND p.revoked_at_unix IS NULL AND (p.expires_at_unix IS NULL OR p.expires_at_unix=0 OR p.expires_at_unix>?))
        AND NOT EXISTS (SELECT 1 FROM agentsam_api_credentials c WHERE c.rotated_from=? AND c.account_id=?
          AND c.revoked_at_unix IS NULL AND (c.expires_at_unix IS NULL OR c.expires_at_unix=0 OR c.expires_at_unix>?))`)
        .bind(...columns,rotatedFrom,accountId,now,rotatedFrom,accountId,now).run();
      if ((result?.meta?.changes || 0)!==1) throw new Error('credential_rotation_conflict');
    } else {
      await db.prepare(`INSERT INTO agentsam_api_credentials (${insertColumns})
        VALUES (${columns.map(() => '?').join(', ')})`).bind(...columns).run();
    }
  } else {
    // A child is inserted only while its root is still a live delegation root
    // for the same account and below its active-child bound. Checking and
    // inserting in one statement closes the revoke-during-issue race.
    const maxActive = Math.max(1, Math.floor(Number(input.maxActiveChildren) || MAX_ACTIVE_DELEGATED_CHILDREN));
    const result = await db.prepare(`INSERT INTO agentsam_api_credentials (${insertColumns})
      SELECT ${columns.map(() => '?').join(', ')}
       WHERE EXISTS (
         SELECT 1 FROM agentsam_api_credentials p
          WHERE p.id = ? AND p.account_id = ? AND p.authority_type = 'service'
            AND p.parent_credential_id IS NULL AND p.delegation_max_ttl_seconds IS NOT NULL
            AND p.revoked_at_unix IS NULL
            AND (p.expires_at_unix IS NULL OR p.expires_at_unix = 0 OR p.expires_at_unix > ?))
         AND (SELECT COUNT(*) FROM agentsam_api_credentials c
               WHERE c.parent_credential_id = ? AND c.revoked_at_unix IS NULL
                 AND (c.expires_at_unix IS NULL OR c.expires_at_unix > ?)) < ?`)
      .bind(...columns, parentCredentialId, accountId, now, parentCredentialId, now, maxActive).run();
    if ((result?.meta?.changes || 0) < 1) throw new DelegationError('delegation_issuance_refused', 403);
  }

  return {
    id,
    account_id: accountId,
    name: label,
    kind,
    authority_type: authorityType,
    env: envName,
    prefix,
    client_type: clientType,
    subject_type: subjectType,
    subject_id: subjectId,
    minted_by: trim(input.mintedBy) || vaultActor(env),
    rotated_from: rotatedFrom,
    parent_credential_id: parentCredentialId,
    delegation_max_ttl_seconds: delegationMaxTtl,
    agent_run_id: agentRunId,
    created_at_unix: now,
    expires_at_unix: expiresAt,
    scopes,
    secret_once: secret,
  };
}

export async function listStudioCredentials(env, accountId) {
  const db = requireDb(env);
  if (!db) throw new Error('database_unavailable');
  const id = trim(accountId);
  if (!id) throw new Error('account_id_required');
  const now = Math.floor(Date.now() / 1000);
  const listSql = (delegation) => `SELECT id, account_id, prefix, label, authority_type, client_type, subject_type, subject_id, minted_by, rotated_from, scopes_json,
              created_at_unix, expires_at_unix, revoked_at_unix, last_used_at_unix${delegation ? ', parent_credential_id, delegation_max_ttl_seconds, agent_run_id' : ''}
         FROM agentsam_api_credentials
        WHERE account_id = ?
        ORDER BY created_at_unix DESC
        LIMIT 100`;
  let results;
  try {
    ({ results } = await db.prepare(listSql(true)).bind(id).all());
  } catch (error) {
    if (!isMissingDelegationSchema(error)) throw error;
    ({ results } = await db.prepare(listSql(false)).bind(id).all());
  }
  return (results || []).map((row) => {
    const kind = row.authority_type === 'service' ? 'service' : 'account';
    let status = 'active';
    const expiresNum = row.expires_at_unix == null ? null : Number(row.expires_at_unix);
    if (row.revoked_at_unix) status = 'revoked';
    else if (expiresNum != null && expiresNum > 0 && expiresNum <= now) status = 'expired';
    const created = Number(row.created_at_unix);
    return {
      id: row.id,
      account_id: row.account_id,
      name: row.label,
      kind,
      authority_type: row.authority_type,
      env: kind === 'service' ? 'AGENTSAM_BRIDGE_KEY' : 'AGENTSAM_API_KEY',
      prefix: row.prefix,
      client_type: row.client_type,
      subject_type: row.subject_type || 'account',
      subject_id: row.subject_id || row.account_id,
      minted_by: row.minted_by || null,
      rotated_from: row.rotated_from || null,
      parent_credential_id: row.parent_credential_id || null,
      delegation_max_ttl_seconds: row.delegation_max_ttl_seconds == null ? null : Number(row.delegation_max_ttl_seconds),
      agent_run_id: row.agent_run_id || null,
      status,
      created_at_unix: Number.isFinite(created) && created > 0 ? created : null,
      expires_at_unix: expiresNum != null && Number.isFinite(expiresNum) && expiresNum > 0 ? expiresNum : null,
      last_used_at_unix: row.last_used_at_unix == null ? null : Number(row.last_used_at_unix) || null,
      secret_preview: row.prefix || '••••',
      scopes: parseScopes(row.scopes_json),
    };
  });
}

export async function rotateStudioCredential(env, { accountId, credentialId, mintedBy, preservePrevious = false }) {
  const db = requireDb(env);
  if (!db) throw new Error('database_unavailable');
  const owner = trim(accountId);
  const id = trim(credentialId);
  if (!owner || !id) throw new Error('credential_not_found');

  const rotateSql = (delegation) => 'SELECT id, account_id, label, authority_type, client_type, subject_type, subject_id, ' +
    `scopes_json, expires_at_unix, revoked_at_unix${delegation ? ', parent_credential_id, delegation_max_ttl_seconds' : ''} FROM agentsam_api_credentials ` +
    'WHERE id = ? AND account_id = ? AND revoked_at_unix IS NULL LIMIT 1';
  let current;
  try {
    current = await db.prepare(rotateSql(true)).bind(id, owner).first();
  } catch (error) {
    if (!isMissingDelegationSchema(error)) throw error;
    current = await db.prepare(rotateSql(false)).bind(id, owner).first();
  }
  if (!current) throw new Error('credential_not_found');
  // Delegated children are renewed by their root, within its authority.
  if (current.parent_credential_id) throw new Error('delegated_credential_use_renewal');
  const now = Math.floor(Date.now() / 1000);
  const expiresAtUnix = current.expires_at_unix == null || Number(current.expires_at_unix) === 0 ? null : Number(current.expires_at_unix);
  if (expiresAtUnix && expiresAtUnix <= now) throw new Error('credential_expired');

  const priorScopes = parseScopes(current.scopes_json);
  if (!priorScopes.length) throw new Error('credential_scopes_invalid');

  const replacement = await mintStudioCredential(env, {
    accountId: owner,
    kind: current.authority_type === 'service' ? 'service' : 'account',
    name: current.label,
    clientType: current.client_type,
    subjectType: current.subject_type || 'account',
    subjectId: current.subject_id || owner,
    expiresAtUnix,
    scopes: priorScopes,
    permissions: 'custom',
    mintedBy: trim(mintedBy) || vaultActor(env),
    rotatedFrom: id,
    delegationMaxTtlSeconds: current.delegation_max_ttl_seconds ?? null,
  });

  if (preservePrevious) return replacement;

  try {
    const revoked = await revokeStudioCredential(env, { accountId: owner, credentialId: id });
    if (!revoked.ok) throw new Error('credential_rotation_conflict');
  } catch (error) {
    await revokeStudioCredential(env, { accountId: owner, credentialId: replacement.id }).catch(() => null);
    throw error;
  }
  return replacement;
}

export async function revokeStudioCredential(env, { accountId, credentialId }) {
  const db = requireDb(env);
  if (!db) throw new Error('database_unavailable');
  const now = Math.floor(Date.now() / 1000);
  const result = await db
    .prepare(
      `UPDATE agentsam_api_credentials
          SET revoked_at_unix = ?
        WHERE id = ? AND account_id = ? AND revoked_at_unix IS NULL`,
    )
    .bind(now, trim(credentialId), trim(accountId))
    .run();
  const ok = (result?.meta?.changes || 0) > 0;
  // Resolvers also refuse any child whose root is revoked, so this cascade is
  // for listings and audit; enforcement does not depend on it having run.
  if (ok) {
    await db
      .prepare(
        `UPDATE agentsam_api_credentials SET revoked_at_unix = ?
          WHERE parent_credential_id = ? AND account_id = ? AND revoked_at_unix IS NULL`,
      )
      .bind(now, trim(credentialId), trim(accountId))
      .run()
      .catch(() => null);
  }
  return { ok, revoked_at_unix: now };
}

// ---------------------------------------------------------------------------
// Delegated issuance. A delegation root is a human-minted service credential
// whose scopes are the permission ceiling. It requests short-lived children
// through the same registry; nothing a child holds can exceed the root.
// ---------------------------------------------------------------------------

const DEFAULT_DELEGATED_TTL_SECONDS = 900;
const POLICY_DOMAIN_FLAGS = { terminal: 'terminal_enabled', mcp: 'mcp_enabled' };

async function recordCredentialEvent(db, accountId, eventType, status, metadata) {
  // Append-only identity audit (auth_event_log). Observability never blocks
  // or fails issuance, and never records a credential value.
  try {
    await db
      .prepare('INSERT INTO auth_event_log (id, user_id, event_type, status, provider, metadata_json) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(idFor('authevt'), accountId, eventType, status, 'agentsam_credentials', JSON.stringify(metadata))
      .run();
  } catch (error) {
    console.error('credential_audit_write_failed', { event_type: eventType, code: error?.code || error?.name || 'unknown' });
  }
}

async function loadDelegationRoot(db, accountId, parentCredentialId, now) {
  const parent = await db.prepare(
    `SELECT id, account_id, label, authority_type, client_type, subject_type, subject_id, scopes_json,
            expires_at_unix, revoked_at_unix, parent_credential_id, delegation_max_ttl_seconds
       FROM agentsam_api_credentials WHERE id = ? AND account_id = ? LIMIT 1`,
  ).bind(parentCredentialId, accountId).first();
  if (!parent || parent.revoked_at_unix) throw new DelegationError('delegation_parent_revoked', 403);
  const expires = Number(parent.expires_at_unix || 0);
  if (expires > 0 && expires <= now) throw new DelegationError('delegation_parent_expired', 403);
  if (parent.authority_type !== 'service' || parent.parent_credential_id || parent.delegation_max_ttl_seconds == null) {
    throw new DelegationError('delegation_not_authorized', 403);
  }
  return parent;
}

async function enforceExecutionPolicy(db, accountId, scopes) {
  const policy = await db
    .prepare('SELECT subagents_enabled, terminal_enabled, mcp_enabled, max_spawn_depth FROM agentsam_account_policy WHERE account_id = ?')
    .bind(accountId).first();
  if (!policy || Number(policy.subagents_enabled) !== 1) throw new DelegationError('delegation_policy_disabled', 403);
  for (const scope of scopes) {
    const flag = POLICY_DOMAIN_FLAGS[scope.split('.')[0]];
    if (flag && Number(policy[flag]) !== 1) throw new DelegationError(`delegation_${scope.split('.')[0]}_disabled`, 403);
  }
  return policy;
}

/** The ACP run a credential is issued for must be live; the same lineage rules as spawning a child run. */
async function assertRunBound(env, db, policy, accountId, runId) {
  try { return await runLineageHook(env)(db, policy, accountId, runId); }
  catch (error) { throw new DelegationError(String(error?.code || 'agent_run_not_authorized'), Number(error?.status) || 403); }
}

function effectiveExpiry(parent, ttl, now) {
  const requested = now + ttl;
  const parentExpires = Number(parent.expires_at_unix || 0);
  return parentExpires > 0 ? Math.min(requested, parentExpires) : requested;
}

function resolveTtl(parent, rawTtl) {
  const ceiling = Number(parent.delegation_max_ttl_seconds);
  const ttl = rawTtl == null || rawTtl === '' ? Math.min(DEFAULT_DELEGATED_TTL_SECONDS, ceiling) : Math.floor(Number(rawTtl));
  if (!Number.isFinite(ttl) || ttl < 1) throw new DelegationError('delegation_ttl_invalid', 400);
  if (ttl > ceiling) throw new DelegationError('delegation_ttl_exceeds_ceiling', 403);
  return ttl;
}

/**
 * Issue a short-lived credential to a delegation root's agent.
 * `parentCredentialId` and `accountId` come from the verified bearer, never the body.
 */
export async function issueDelegatedCredential(env, input = {}) {
  const db = requireDb(env);
  if (!db) throw new DelegationError('database_unavailable', 503);
  const accountId = trim(input.accountId);
  const parentId = trim(input.parentCredentialId);
  if (!accountId || !parentId) throw new DelegationError('delegation_not_authorized', 403);
  const now = Math.floor(Date.now() / 1000);
  const audit = { parent_credential_id: parentId };
  try {
    const parent = await loadDelegationRoot(db, accountId, parentId, now);
    const ceiling = parseScopes(parent.scopes_json);
    const requested = Array.isArray(input.scopes) ? input.scopes.map(trim).filter(Boolean) : [];
    audit.requested_scopes = requested;
    if (!requested.length) throw new DelegationError('scopes_required', 400);
    if (requested.includes('*')) throw new DelegationError('service_wildcard_forbidden', 403);
    const excess = requested.filter((scope) => !scopeCovers(ceiling, scope));
    if (excess.length) throw new DelegationError('delegation_scope_exceeds_ceiling', 403, excess.join(','));
    let scopes;
    try { scopes = await resolveCredentialScopes(db, 'service', { scopes: requested }); }
    catch (error) { throw new DelegationError(String(error.message).split(':')[0], 400, String(error.message).split(':')[1] || ''); }
    const policy = await enforceExecutionPolicy(db, accountId, scopes);
    const agentRunId = trim(input.agentRunId) || null;
    if (agentRunId) { await assertRunBound(env, db, policy, accountId, agentRunId); audit.agent_run_id = agentRunId; }

    // Resource restriction: an account-bound root may narrow to any resource
    // it owns; a resource-bound root can only issue for that same resource.
    const subjectType = trim(input.subjectType).toLowerCase() || parent.subject_type;
    const subjectId = trim(input.subjectId) || (subjectType === parent.subject_type ? parent.subject_id : accountId);
    if (parent.subject_type !== 'account' && (subjectType !== parent.subject_type || subjectId !== parent.subject_id)) {
      throw new DelegationError('delegation_subject_exceeds_ceiling', 403);
    }
    try { await assertCredentialSubject(db, accountId, subjectType, subjectId); }
    catch (error) { throw new DelegationError(String(error.message), 403); }
    if (subjectType !== 'account' && scopes.some(scope => scope.startsWith('kms.'))) {
      throw new DelegationError('kms_account_subject_required', 403);
    }
    audit.subject = { type: subjectType, id: subjectId };

    const ttl = resolveTtl(parent, input.ttlSeconds);
    const minted = await mintStudioCredential(env, {
      accountId, kind: 'service',
      name: trim(input.name) || `${parent.label} (delegated)`.slice(0, 120),
      clientType: parent.client_type, subjectType, subjectId, scopes,
      expiresAtUnix: effectiveExpiry(parent, ttl, now),
      mintedBy: `delegation:${parentId}`, parentCredentialId: parentId, agentRunId,
      rotatedFrom: trim(input.renewsCredentialId) || null,
    });
    await recordCredentialEvent(db, accountId, input.renewsCredentialId ? 'credential.delegated.renew' : 'credential.delegated.issue', 'ok',
      { ...audit, credential_id: minted.id, scopes, expires_at_unix: minted.expires_at_unix });
    return minted;
  } catch (error) {
    if (error instanceof DelegationError) {
      await recordCredentialEvent(db, accountId, input.renewsCredentialId ? 'credential.delegated.renew' : 'credential.delegated.issue', 'failed', { ...audit, reason: error.code });
    }
    throw error;
  }
}

/**
 * Replace one of a root's children with a fresh credential of the same
 * authority. Renewal is re-validated against the root as it is now, so a
 * revoked, narrowed or expired root cannot renew anything.
 */
export async function renewDelegatedCredential(env, { accountId, parentCredentialId, credentialId, ttlSeconds }) {
  const db = requireDb(env);
  if (!db) throw new DelegationError('database_unavailable', 503);
  const owner = trim(accountId);
  const child = await db.prepare(
    `SELECT id, label, subject_type, subject_id, scopes_json, revoked_at_unix, parent_credential_id, agent_run_id
       FROM agentsam_api_credentials WHERE id = ? AND account_id = ? LIMIT 1`,
  ).bind(trim(credentialId), owner).first();
  // A credential that is not this root's child is indistinguishable from a missing one.
  if (!child || child.parent_credential_id !== trim(parentCredentialId)) throw new DelegationError('credential_not_found', 404);
  if (child.revoked_at_unix) throw new DelegationError('credential_revoked', 409);
  const replacement = await issueDelegatedCredential(env, {
    accountId: owner, parentCredentialId, scopes: parseScopes(child.scopes_json),
    subjectType: child.subject_type, subjectId: child.subject_id, name: child.label,
    ttlSeconds, renewsCredentialId: child.id, agentRunId: child.agent_run_id || null,
  });
  const revoked = await revokeStudioCredential(env, { accountId: owner, credentialId: child.id });
  if (!revoked.ok) {
    await revokeStudioCredential(env, { accountId: owner, credentialId: replacement.id }).catch(() => null);
    throw new DelegationError('credential_renewal_conflict', 409);
  }
  return replacement;
}

/** A root may retire its own child early; it can never touch another root's credentials. */
export async function revokeDelegatedChild(env, { accountId, parentCredentialId, credentialId }) {
  const db = requireDb(env);
  if (!db) throw new DelegationError('database_unavailable', 503);
  const now = Math.floor(Date.now() / 1000);
  const result = await db.prepare(
    `UPDATE agentsam_api_credentials SET revoked_at_unix = ?
      WHERE id = ? AND account_id = ? AND parent_credential_id = ? AND revoked_at_unix IS NULL`,
  ).bind(now, trim(credentialId), trim(accountId), trim(parentCredentialId)).run();
  const ok = (result?.meta?.changes || 0) > 0;
  if (ok) await recordCredentialEvent(db, trim(accountId), 'credential.delegated.revoke', 'ok', { parent_credential_id: trim(parentCredentialId), credential_id: trim(credentialId) });
  return { ok, revoked_at_unix: now };
}
