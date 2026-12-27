import { VAULT_FORMAT_ASRUST, isAsrustVaultEnvelope } from './asrust-custody.js';
export { VAULT_FORMAT_ASRUST };
import { oauthKeyId } from './oauth-envelope.js';

/**
 * AES-256-GCM vault crypto.
 * VAULT_MASTER_KEY must be an explicit versioned 32-byte key:
 *   v1.<base64|base64url of exactly 32 bytes>
 *
 * No silent truncate / hash of arbitrary strings.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64ToBytes(b64) {
  const normalized = String(b64).replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/**
 * Parse VAULT_MASTER_KEY into raw 32 bytes.
 * @param {string} rawMasterKey
 * @returns {Uint8Array}
 */
export function parseVaultMasterKeyBytes(rawMasterKey) {
  const raw = String(rawMasterKey || '').trim();
  if (!raw) throw new Error('VAULT_MASTER_KEY_MISSING');
  if (!raw.startsWith('v1.')) {
    throw new Error(
      'VAULT_MASTER_KEY_INVALID_FORMAT: expected v1.<base64-32-bytes> (generate: openssl rand -base64 32 | sed "s|^|v1.|")',
    );
  }
  const payload = raw.slice(3);
  let keyBytes;
  try {
    keyBytes = b64ToBytes(payload);
  } catch {
    throw new Error('VAULT_MASTER_KEY_INVALID_BASE64');
  }
  if (keyBytes.byteLength !== 32) {
    throw new Error(
      `VAULT_MASTER_KEY_INVALID_LENGTH: got ${keyBytes.byteLength} bytes, need exactly 32`,
    );
  }
  return keyBytes;
}

/**
 * @param {string} rawMasterKey
 */
export async function importVaultMasterKey(rawMasterKey) {
  const keyBytes = parseVaultMasterKeyBytes(rawMasterKey);
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

/**
 * Mint a new versioned master key string for wrangler secret put.
 */
export function mintVaultMasterKeyV1() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `v1.${bytesToB64(bytes)}`;
}

export async function encryptVaultSecret(key, plaintext, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
    key,
    enc.encode(plaintext),
  );
  const packed = new Uint8Array(iv.byteLength + cipher.byteLength);
  packed.set(iv, 0);
  packed.set(new Uint8Array(cipher), iv.byteLength);
  return bytesToB64(packed);
}

export async function decryptVaultSecret(key, packedB64, aad) {
  const packed = b64ToBytes(packedB64);
  const iv = packed.slice(0, 12);
  const data = packed.slice(12);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
    key,
    data,
  );
  return dec.decode(plain);
}


/**
 * Row-format-gated opener for user_secrets.
 *
 * Two formats exist, and a row's format is decided by its provenance, never by trial:
 *   v1-aad      canonical: raw 32-byte `v1.<b64>` key, AAD = account:service:name.
 *               Written by every current writer, which marks the row aad_bound.
 *   hkdf-noaad  legacy IAM: HKDF-SHA256(salt 16 zero bytes, info "iam-vault-v1") over the env
 *               string, no AAD. Rows without the aad_bound marker (migrated user_api_keys
 *               rows and older IAM-written rows).
 * A canonical row is never opened without its AAD. Unknown/failed rows throw.
 */
export const VAULT_FORMAT_CANONICAL = 'v1-aad';
export const VAULT_FORMAT_V2 = 'v2-aad';
export const VAULT_FORMAT_LEGACY_IAM = 'hkdf-noaad';
const LEGACY_HKDF_INFO = 'iam-vault-v1';

export const VAULT_FORMAT_UNKNOWN = 'unknown';

/**
 * Format of a row from its persisted provenance (metadata_json). Never guessed:
 *   crypto_format      explicit and authoritative once a verified migration sets it
 *   aad_bound          written by a current canonical writer -> v1-aad
 *   migrated_from      imported legacy IAM row -> hkdf-noaad
 * Anything else (missing, malformed, unmarked) is `unknown` and fails closed until classified.
 * @param {unknown} metadata parsed object or JSON string from user_secrets.metadata_json
 */
export function vaultFormatForMetadata(metadata) {
  let m = metadata;
  if (typeof m === 'string') {
    try {
      m = JSON.parse(m);
    } catch {
      return VAULT_FORMAT_UNKNOWN;
    }
  }
  if (!m || typeof m !== 'object') return VAULT_FORMAT_UNKNOWN;
  if (m.crypto_format === VAULT_FORMAT_ASRUST || m.crypto_format === VAULT_FORMAT_V2 || m.crypto_format === VAULT_FORMAT_CANONICAL || m.crypto_format === VAULT_FORMAT_LEGACY_IAM) return m.crypto_format;
  if (typeof m.crypto_format === 'string' && m.crypto_format) return VAULT_FORMAT_UNKNOWN;
  if (m.aad_bound === true || m.aad_bound === 1) return VAULT_FORMAT_CANONICAL;
  if (typeof m.migrated_from === 'string' && m.migrated_from.trim()) return VAULT_FORMAT_LEGACY_IAM;
  return VAULT_FORMAT_UNKNOWN;
}

/**
 * The one place that decides which key material may open which format. Canonical rows use
 * VAULT_MASTER_KEY only; legacy IAM rows were keyed by VAULT_MASTER_KEY || VAULT_KEY.
 * @param {{ VAULT_MASTER_KEY?: unknown, VAULT_KEY?: unknown }} env
 */
export function vaultKeyMaterials(env, format) {
  const clean = (v) => String(v ?? '').trim();
  const master = clean(env?.VAULT_MASTER_KEY);
  if (format === VAULT_FORMAT_CANONICAL || format === VAULT_FORMAT_V2) return master ? [master] : [];
  if (format === VAULT_FORMAT_LEGACY_IAM) return [master, clean(env?.VAULT_KEY)].filter(Boolean);
  return [];
}

/**
 * Open a user_secrets row using its own provenance. Throws on unknown provenance.
 * @param {{ VAULT_MASTER_KEY?: unknown, VAULT_KEY?: unknown }} env
 * @param {{ secret_value_encrypted: string, metadata_json?: unknown }} row
 */
export async function sealVaultSecret(material, plaintext, aad) {
  if (!String(aad || '')) throw new Error('vault_aad_required');
  const key = await importVaultMasterKey(material);
  const kid = await oauthKeyId(material);
  return 'v2:' + kid + ':' + await encryptVaultSecret(key, plaintext, aad);
}

export function vaultFormatForRow(row) {
  if (isAsrustVaultEnvelope(row?.secret_value_encrypted) || vaultFormatForMetadata(row?.metadata_json) === VAULT_FORMAT_ASRUST) return VAULT_FORMAT_ASRUST;
  return String(row?.secret_value_encrypted || '').startsWith('v2:')
    ? VAULT_FORMAT_V2 : vaultFormatForMetadata(row?.metadata_json);
}

/** The single user_secrets writer; ASRust selection is host-owned per account. */
export async function sealVaultRow(env, { accountId, service, name, value }) {
  if (!accountId || !service || !name || typeof value !== 'string' || !value) throw new Error('vault_secret_fields_required');
  const custody = env?.ASRUST_VAULT_CUSTODY;
  if (custody && await custody.shouldWrite(accountId, { service, name })) {
    const ciphertext = await custody.seal({accountId, service, name}, value);
    if (!isAsrustVaultEnvelope(ciphertext)) throw new Error('vault_kms_response_invalid');
    return { ciphertext, format: VAULT_FORMAT_ASRUST, keyVersion: 3 };
  }
  return { ciphertext: await sealVaultSecret(env?.VAULT_MASTER_KEY, value, accountId + ':' + service + ':' + name),
    format: VAULT_FORMAT_V2, keyVersion: 2 };
}

export async function openVaultRow(env, row, aad, options = {}) {
  const format = vaultFormatForRow(row);
  if (format === VAULT_FORMAT_ASRUST) {
    const accountId = options.accountId;
    if (!accountId || row.account_id !== accountId || !row.service_name || !row.secret_name ||
        aad !== accountId + ':' + row.service_name + ':' + row.secret_name)
      throw Object.assign(new Error('vault_kms_context_invalid'), {code:'vault_kms_context_invalid'});
    if (!isAsrustVaultEnvelope(row.secret_value_encrypted) || vaultFormatForMetadata(row.metadata_json) !== VAULT_FORMAT_ASRUST)
      throw Object.assign(new Error('vault_kms_payload_invalid'), {code:'vault_kms_payload_invalid'});
    const custody = env?.ASRUST_VAULT_CUSTODY;
    if (!custody?.open) throw Object.assign(new Error('vault_kms_unavailable'), {code:'vault_kms_unavailable'});
    return {value: await custody.open({accountId, service:row.service_name, name:row.secret_name}, row.secret_value_encrypted), format};
  }
  if (format === VAULT_FORMAT_UNKNOWN) {
    const err = new Error('VAULT_PROVENANCE_UNKNOWN: row has no verified format marker');
    err.code = 'vault_provenance_unknown';
    throw err;
  }
  const opened = await openVaultSecret(vaultKeyMaterials(env, format), row.secret_value_encrypted, aad, format);
  // Only an authorized, persisted row may be upgraded. Never overwrite a rotated,
  // renamed, deactivated or concurrently updated secret; preserve unrelated metadata.
  const { db, accountId } = options;
  if (format !== VAULT_FORMAT_V2 && db?.prepare && row.id && accountId &&
      row.account_id === accountId && row.service_name && row.secret_name &&
      aad === accountId + ':' + row.service_name + ':' + row.secret_name) {
    try {
      const metadata = typeof row.metadata_json === 'string' ? JSON.parse(row.metadata_json) : row.metadata_json;
      const ciphertext = await sealVaultSecret(env.VAULT_MASTER_KEY, opened.value, aad);
      await db.prepare(
        'UPDATE user_secrets SET secret_value_encrypted = ?, metadata_json = ?, updated_at = unixepoch() ' +
        'WHERE id = ? AND account_id = ? AND service_name = ? AND secret_name = ? AND is_active = 1 ' +
        'AND secret_value_encrypted = ? AND metadata_json IS ?'
      ).bind(ciphertext, JSON.stringify({ ...metadata, crypto_format: VAULT_FORMAT_V2, key_version: 2, aad_bound: true }),
        row.id, accountId, row.service_name, row.secret_name, row.secret_value_encrypted, row.metadata_json ?? null).run();
    } catch {
      // Read availability is independent of a best-effort format upgrade.
    }
  }
  return opened;
}

async function deriveHkdfKey(material) {
  const base = await crypto.subtle.importKey('raw', enc.encode(material), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(16), info: enc.encode(LEGACY_HKDF_INFO) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
}

async function openPacked(key, packedB64, aad) {
  const packed = b64ToBytes(packedB64);
  if (packed.byteLength < 13) throw new Error('VAULT_PAYLOAD_INVALID');
  const params = { name: 'AES-GCM', iv: packed.slice(0, 12) };
  if (aad != null) params.additionalData = enc.encode(String(aad));
  return dec.decode(await crypto.subtle.decrypt(params, key, packed.slice(12)));
}

function materialList(materials) {
  return [...new Set((Array.isArray(materials) ? materials : [materials]).map((m) => String(m || '').trim()).filter(Boolean))];
}

async function openAs(format, materials, packedB64, aad) {
  const list = materialList(materials);
  if (!list.length) throw new Error('VAULT_MASTER_KEY_MISSING');
  if (format === VAULT_FORMAT_V2) {
    const match = /^v2:(k1-[0-9a-f]{16}):([A-Za-z0-9+/_=-]+)$/.exec(String(packedB64));
    if (!match) throw new Error('VAULT_PAYLOAD_INVALID');
    if (match[1] !== await oauthKeyId(list[0])) {
      const err = new Error('vault_kid_mismatch');
      err.code = 'vault_kid_mismatch';
      throw err;
    }
    if (!String(aad || '')) throw new Error('vault_aad_required');
    return openPacked(await importVaultMasterKey(list[0]), match[2], aad);
  }
  if (format === VAULT_FORMAT_CANONICAL) {
    return openPacked(await importVaultMasterKey(list[0]), packedB64, aad);
  }
  if (format !== VAULT_FORMAT_LEGACY_IAM) throw new Error(`VAULT_FORMAT_UNKNOWN: ${format}`);
  // Legacy IAM keyed off the literal env string; also accept it without the `v1.` prefix.
  for (const material of list) {
    for (const m of material.startsWith('v1.') ? [material, material.slice(3)] : [material]) {
      try {
        return await openPacked(await deriveHkdfKey(m), packedB64, null);
      } catch {
        /* next candidate */
      }
    }
  }
  throw new Error('VAULT_DECRYPT_FAILED');
}

/**
 * @param {string | string[]} masterKeyMaterials canonical uses the first; legacy tries all
 * @param {string} packedB64
 * @param {string} aad canonical AAD (`accountId:service:secretName`)
 * @param {string} format VAULT_FORMAT_CANONICAL | VAULT_FORMAT_LEGACY_IAM (see vaultFormatForMetadata)
 * @returns {Promise<{ value: string, format: string }>}
 */
export async function openVaultSecret(masterKeyMaterials, packedB64, aad, format = VAULT_FORMAT_CANONICAL) {
  try {
    if (String(packedB64 || "").startsWith("v2:")) format = VAULT_FORMAT_V2;
    return { value: await openAs(format, masterKeyMaterials, packedB64, aad), format };
  } catch (cause) {
    if (cause?.code === "vault_kid_mismatch") throw cause;
    const err = new Error(`VAULT_DECRYPT_FAILED: row did not open as ${format}`);
    err.code = 'vault_decrypt_failed';
    err.format = format;
    err.cause = cause;
    throw err;
  }
}

/**
 * Diagnostic: which of the two known formats open this row. Never returns plaintext.
 * @returns {Promise<{ 'v1-aad': boolean, 'hkdf-noaad': boolean }>}
 */
export async function probeVaultSecret(masterKeyMaterials, packedB64, aad) {
  const out = {};
  for (const format of [VAULT_FORMAT_CANONICAL, VAULT_FORMAT_LEGACY_IAM]) {
    try {
      await openAs(format, masterKeyMaterials, packedB64, aad);
      out[format] = true;
    } catch {
      out[format] = false;
    }
  }
  return out;
}

export function last4(value) {
  const v = String(value ?? '');
  if (!v) return '';
  return v.length <= 4 ? '••••' : v.slice(-4);
}

export function makeCredentialRef({ backend = 'vault', id }) {
  return `${backend}:${id}`;
}

/** Purpose-separated key derivation from the deployment's existing vault root.
 * The result is non-extractable and cannot be used as the raw vault AES key.
 * Context must be an explicit, stable issuer/application namespace.
 */
export async function deriveVaultPurposeKey(rawMasterKey, { context, purpose, algorithm } = {}) {
  if (typeof context !== 'string' || !context || typeof purpose !== 'string' || !purpose) {
    throw new Error('vault_purpose_context_required');
  }
  const material = await crypto.subtle.importKey('raw', parseVaultMasterKeyBytes(rawMasterKey), 'HKDF', false, ['deriveKey']);
  const hmac = algorithm === 'HMAC';
  if (!hmac && algorithm !== 'AES-GCM') throw new Error('vault_purpose_algorithm_unsupported');
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(JSON.stringify(['agentsam-vault-purpose-v1', context, purpose, algorithm])) },
    material, hmac ? { name: 'HMAC', hash: 'SHA-256', length: 256 } : { name: 'AES-GCM', length: 256 },
    false, hmac ? ['sign', 'verify'] : ['encrypt', 'decrypt'],
  );
}
