import { assertCredentialScope } from './scope-policy.generated.js';
import {
  sealVaultRow,
  last4 as getLast4,
  openVaultRow,
} from '../crypto/aes-gcm.js';

function metadataOf(value) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value || '{}') : value || {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function dbKind(kind) {
  const normalized = String(kind || 'provider_api_key').trim().toLowerCase();
  if (normalized === 'provider_api_key' || normalized === 'oauth_connection') return 'provider_key';
  if (normalized === 'app_secret' || normalized === 'credential_bundle') return 'credential_bundle';
  return normalized;
}

// Metadata is not sufficient when a secret was misclassified at ingest.
function assertProviderValueKind(service, storedKind, value) {
  if (service === 'openai' && storedKind === 'provider_key' && String(value).trim().startsWith('whsec_')) {
    throw Object.assign(new Error('provider_credential_wrong_kind'), { code: 'provider_credential_wrong_kind' });
  }
}

async function audit(db, { accountId, secretId, actor, eventType, hint, notes }) {
  try {
    await db.prepare(
      `INSERT INTO secret_audit_log (
        id, secret_id, secret_source, tenant_id, account_id, user_id,
        event_type, triggered_by, previous_last4, new_last4, notes, created_at
      ) VALUES (?, ?, 'user_secrets', ?, ?, ?, ?, ?, NULL, ?, ?, unixepoch())`,
    ).bind(
      `saudit_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      secretId,
      accountId,
      accountId,
      null,
      eventType,
      String(actor || 'agentsam:provider').slice(0, 120),
      hint || null,
      String(notes || '').slice(0, 240) || null,
    ).run();
  } catch {
    // Audit availability must not expose a secret or block a valid operation.
  }
}

/**
 * Resolve one active provider credential from the canonical account Vault.
 * The host supplies authenticated accountId; provider adapters never query or
 * decrypt user_secrets themselves. Multiple credentials require an explicit
 * connectionId/credentialId unless the trusted host opts into allowLatest.
 */
export async function resolveAccountCredential({
  env,
  db = env?.DB,
  accountId,
  provider,
  kind = 'provider_api_key',
  secretName = null,
  connectionId = null,
  credentialId = null,
  purpose = null,
  scope = null,
  allowLatest = false,
  actor = 'agentsam:provider',
} = {}) {
  const owner = String(accountId || '').trim();
  const service = String(provider || '').trim().toLowerCase();
  const storedKind = dbKind(kind);
  if (!owner || !service || !db?.prepare || !env) return null;

  if (connectionId && credentialId && String(connectionId).trim() !== String(credentialId).trim()) {
    throw Object.assign(new Error('credential_selector_conflict'), { code: 'credential_selector_conflict' });
  }
  const selectedId = String(connectionId || credentialId || '').trim();
  const params = [owner, service, storedKind];
  let selector = '';
  if (selectedId) {
    selector += ' AND id = ?';
    params.push(selectedId);
  }
  if (secretName != null && String(secretName).trim()) {
    selector += ' AND secret_name = ?';
    params.push(String(secretName).trim());
  }
  const result = await db.prepare(
    `SELECT id, account_id, secret_name, service_name, secret_value_encrypted,
            secret_type, kind, scopes_json, expires_at, metadata_json
       FROM user_secrets
      WHERE account_id = ? AND LOWER(service_name) = ? AND kind = ? AND is_active = 1
        AND (expires_at IS NULL OR expires_at > unixepoch())${selector}
      ORDER BY updated_at DESC LIMIT 10`,
  ).bind(...params).all();
  let rows = result?.results || [];
  if (!rows.length) return null;

  if (purpose) {
    const wantedPurpose = String(purpose);
    rows = rows.filter((row) => metadataOf(row.metadata_json).purpose === wantedPurpose);
  }
  if (!rows.length) return null;
  if (rows.length > 1 && !selectedId && allowLatest !== true) {
    const error = new Error('provider_connection_required');
    error.code = 'provider_connection_required';
    throw error;
  }
  const row = rows[0];
  if (row.account_id !== owner || String(row.service_name || '').toLowerCase() !== service) return null;

  if (scope) assertCredentialScope(row.scopes_json, String(scope));

  const aad = `${row.account_id}:${row.service_name}:${row.secret_name}`;
  const opened = await openVaultRow(env, row, aad, { db, accountId: owner });
  const value = String(opened?.value || '').trim();
  if (!value) return null;
  assertProviderValueKind(service, storedKind, value);
  const metadata = metadataOf(row.metadata_json);
  const hint = typeof metadata.last4 === 'string' && metadata.last4 ? metadata.last4 : getLast4(value);

  try {
    await db.prepare(
      `UPDATE user_secrets SET last_used_at = unixepoch(),
         usage_count = COALESCE(usage_count, 0) + 1
       WHERE id = ? AND account_id = ?`,
    ).bind(row.id, owner).run();
  } catch {
    // Usage columns may not exist in older standalone schemas.
  }
  await audit(db, {
    accountId: owner,
    secretId: row.id,
    actor,
    eventType: 'decrypted_for_use',
    hint,
    notes: `provider:${service}${purpose ? `;purpose:${purpose}` : ''}`,
  });

  return Object.freeze({
    source: 'vault',
    value,
    last4: hint,
    ref: String(row.id),
    credentialId: String(row.id),
    connectionId: String(row.id),
    provider: service,
    accountId: owner,
    kind: String(kind || 'provider_api_key'),
    purpose: purpose || metadata.purpose || null,
    label: String(row.secret_name || service),
  });
}

/**
 * Resolve a Vault credential by its opaque account-owned reference. This is
 * useful for runtime connections whose credential_ref already points to a
 * Vault row and therefore should not need to guess a provider name.
 */
export async function resolveAccountCredentialById({
  env,
  db = env?.DB,
  accountId,
  credentialId,
  purpose = null,
  scope = null,
  actor = 'agentsam:provider',
} = {}) {
  const owner = String(accountId || '').trim();
  const id = String(credentialId || '').trim();
  if (!owner || !id || !db?.prepare) return null;
  const row = await db.prepare(
    `SELECT id, service_name, kind FROM user_secrets
      WHERE id = ? AND account_id = ? AND is_active = 1
        AND (expires_at IS NULL OR expires_at > unixepoch()) LIMIT 1`,
  ).bind(id, owner).first();
  if (!row?.id || !row?.service_name || !row?.kind) return null;
  return resolveAccountCredential({
    env,
    db,
    accountId: owner,
    provider: row.service_name,
    kind: row.kind,
    connectionId: row.id,
    purpose,
    scope,
    allowLatest: false,
    actor,
  });
}

/**
 * Store a runtime-generated provider secret using the exact same encrypted
 * user_secrets format and account-bound AAD as the Settings Vault.
 */
export async function storeAccountCredential({
  env,
  db = env?.DB,
  accountId,
  provider,
  secretName,
  value,
  kind = 'app_secret',
  secretType = 'token',
  description = null,
  purpose = null,
  resourceScope = null,
  scopes = [],
  actor = 'agentsam:provider',
} = {}) {
  const owner = String(accountId || '').trim();
  const service = String(provider || '').trim().toLowerCase();
  const name = String(secretName || '').trim();
  const plaintext = String(value || '');
  const storedKind = dbKind(kind);
  if (!owner || !service || !name || !plaintext || !db?.prepare || !env) {
    throw new Error('vault_secret_fields_required');
  }
  if (!['provider_key', 'credential_bundle'].includes(storedKind)) throw new Error('vault_credential_kind_invalid');
  assertProviderValueKind(service, storedKind, plaintext);

  const readExisting = () => db.prepare(
    "SELECT id, kind, secret_type, is_active, scopes_json, metadata_json FROM user_secrets WHERE account_id = ? AND service_name = ? AND secret_name = ? LIMIT 1",
  ).bind(owner, service, name).first();
  function reuse(existing) {
    const existingMetadata = metadataOf(existing.metadata_json);
    if (Number(existing.is_active) !== 1) throw new Error('vault_secret_inactive_conflict');
    if (existing.kind !== storedKind || existing.secret_type !== secretType) throw new Error('vault_secret_kind_conflict');
    if ((existingMetadata.purpose || null) !== (purpose || null)) throw new Error('vault_secret_purpose_conflict');
    if ((existingMetadata.resource_scope || null) !== (resourceScope || null)) throw new Error('vault_secret_scope_conflict');
    const wantedScopes = JSON.stringify([...(Array.isArray(scopes) ? scopes : [])].sort());
    const existingScopes = JSON.stringify([...(JSON.parse(existing.scopes_json || '[]'))].sort());
    if (wantedScopes !== existingScopes) throw new Error('vault_secret_scope_conflict');
    return { credentialId:String(existing.id), ref:String(existing.id), reused:true };
  }
  const existing = await readExisting();
  if (existing?.id) return reuse(existing);

  const sealed = await sealVaultRow(env, {accountId:owner,service,name,value:plaintext});
  const ciphertext = sealed.ciphertext;
  const id = `usec_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const now = Math.floor(Date.now() / 1000);
  const hint = getLast4(plaintext);
  const metadata = {
    key_version: sealed.keyVersion,
    crypto_format: sealed.format,
    aad_bound: true,
    source: 'agentsam-provider-runtime',
    kind: storedKind,
    last4: hint,
    ...(purpose ? { purpose: String(purpose) } : {}),
    ...(resourceScope ? { resource_scope: String(resourceScope) } : {}),
  };
  const stored = await db.prepare(
    `INSERT INTO user_secrets (
       id, account_id, secret_name, secret_value_encrypted, secret_type, kind,
       description, service_name, is_active, scopes_json, created_at, updated_at, metadata_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT(account_id, secret_name, service_name) DO NOTHING`,
  ).bind(
    id, owner, name, ciphertext, secretType, storedKind,
    description || `${service} ${purpose || 'provider'} secret`, service,
    JSON.stringify(Array.isArray(scopes) ? scopes : []), now, now, JSON.stringify(metadata),
  ).run();
  if (stored?.meta?.changes !== 1) {
    const raced = await readExisting();
    if (raced?.id) return reuse(raced);
    throw new Error('vault_secret_write_conflict');
  }
  const savedId = id;
  await audit(db, {
    accountId: owner,
    secretId: savedId,
    actor,
    eventType: 'secret_created',
    hint,
    notes: `provider:${service}${purpose ? `;purpose:${purpose}` : ''}`,
  });
  return { credentialId: savedId, ref: savedId, reused: false };
}
