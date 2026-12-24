/**
 * Device enrollment (Slice 2, Dec 24 2026): per-device plugin installation +
 * device key with proof of possession, on the live schema
 * (migrations/d1/0038-0041). Authentication (session or Decision-D
 * enrollment code) is decided by the route layer; this module owns the
 * enrollment state machine:
 *
 *   begin    -> device installation (device:<instance_id>) + grant
 *               (scopes consented, never wider than the catalog grant)
 *               + pending key + bounded single-use PoP challenge
 *               (hash at rest, <=5 min, payload bound to
 *               account+installation+thumbprint+audience)
 *   activate -> signature verified against the registered JWK, then ONE
 *               conditional UPDATE clears the challenge hash (replay finds
 *               no hash). Rotation swaps atomically in the same batch:
 *               old active -> retiring (15-min server overlap), new
 *               pending -> active, rotated_from set only when the old key
 *               signed. Recovery revokes the old key and records the path
 *               honestly in metadata; rotated_from stays NULL.
 *   compromise -> key compromised + immediate revocation of credentials
 *               issued under it (typed provenance), outstanding enrollment
 *               codes consumed, live terminal sessions expired.
 *
 * Adoption preserves existing instance/connection IDs and live credentials:
 * enrollment never touches terminal_connection_credentials except on
 * compromise. Hostname is never identity; the link is instance ID + key
 * thumbprint. Private keys never reach this module: JWKs carrying a
 * private `d` component are rejected outright.
 */

export const DEVICE_POP_TTL_SECONDS = 300;
export const DEVICE_ROTATION_OVERLAP_SECONDS = 900;
export const DEVICE_POP_AUDIENCE = 'agentsam-device-enrollment';
const RC_PLUGIN_KEY = 'agentsam-rc';
const STORAGE_CLASSES = new Set(['secure_enclave', 'keychain', 'file']);

function fail(code) { const error = new Error(code); error.code = code; throw error; }
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function sha256Hex(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function parseJson(text, fallback) {
  try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : fallback; }
  catch { return fallback; }
}

/**
 * Validate a device public JWK. ES256 only today (schema CHECK admits no
 * other algorithm; agility is a future deliberate migration). Any private
 * component is a hard rejection, never silently stripped.
 */
export function validateDeviceJwk(input) {
  const jwk = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  if (!jwk) fail('device_key_jwk_invalid');
  if ('d' in jwk || 'p' in jwk || 'q' in jwk || 'dp' in jwk || 'dq' in jwk || 'qi' in jwk || 'k' in jwk) {
    fail('device_key_private_material_rejected');
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') fail('device_key_alg_unsupported');
  const coordinate = (value) => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) fail('device_key_jwk_invalid');
    if (base64UrlDecode(value).length !== 32) fail('device_key_jwk_invalid');
    return value;
  };
  // Canonical public members only; extra members (kid, use, ...) are not
  // stored, so the thumbprint and the stored JWK can never disagree.
  return { kty: 'EC', crv: 'P-256', x: coordinate(jwk.x), y: coordinate(jwk.y) };
}

/** RFC 7638 JWK thumbprint, recomputed server-side, never client-trusted. */
export async function deviceKeyThumbprint(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return base64UrlEncode(new Uint8Array(digest));
}

/** Verify an ES256 signature (raw r||s, as CryptoKit/WebCrypto produce). */
export async function verifyDeviceSignature(jwk, payload, signatureBase64Url) {
  try {
    const key = await crypto.subtle.importKey(
      'jwk', { ...jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const signature = base64UrlDecode(signatureBase64Url);
    if (signature.length !== 64) return false;
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, signature, new TextEncoder().encode(payload),
    );
  } catch {
    return false;
  }
}

function popPayload({ accountId, installationId, thumbprint, challenge, expiresAt }) {
  // Exact bytes the device signs. Field order is part of the contract;
  // the server hashes this string at rest and re-derives every field from
  // the stored row on activation, so a tampered payload cannot verify.
  return JSON.stringify({
    aud: DEVICE_POP_AUDIENCE,
    account_id: accountId,
    installation_id: installationId,
    thumbprint,
    challenge,
    expires_at: expiresAt,
  });
}

async function rcPlugin(env) {
  const plugin = await env.DB.prepare(
    'SELECT id,provider_key FROM agentsam_plugins WHERE plugin_key=? LIMIT 1',
  ).bind(RC_PLUGIN_KEY).first();
  if (!plugin) fail('device_plugin_not_found');
  return plugin;
}

async function catalogGrantScopes(env, accountId, pluginId) {
  const row = await env.DB.prepare(
    `SELECT g.scopes_json FROM agentsam_plugin_installations i
     JOIN agentsam_plugin_oauth_grants g ON g.installation_id=i.id AND g.account_id=i.account_id
     WHERE i.account_id=? AND i.plugin_id=? AND i.installation_kind='catalog'
       AND g.revoked_at IS NULL
     ORDER BY g.updated_at DESC LIMIT 1`,
  ).bind(accountId, pluginId).first();
  const scopes = row ? parseJson(row.scopes_json, []) : [];
  return Array.isArray(scopes) ? scopes.filter((scope) => typeof scope === 'string') : [];
}

function consentedScopes(requested, ceiling) {
  if (requested == null) return [...ceiling];
  if (!Array.isArray(requested) || requested.some((scope) => typeof scope !== 'string' || !scope)) {
    fail('device_scopes_invalid');
  }
  const unique = [...new Set(requested)];
  // Minting narrows, never widens: outside the catalog grant is rejected
  // at issuance, not clipped into a grant the user never consented to.
  if (unique.some((scope) => !ceiling.includes(scope))) fail('device_scope_exceeds_catalog');
  return unique;
}

/**
 * Begin enrollment. `auth` is route-decided: { accountId, source:
 * 'session'|'enrollment_code', instanceId?, connectionId? } — for the code
 * path the route has already claimed the code atomically and bound it to
 * account+instance+connection, so instanceId here is server-derived, never
 * client-claimed.
 */
export async function beginDeviceEnrollment(env, auth, input = {}) {
  const accountId = String(auth?.accountId || '');
  if (!accountId) fail('device_account_required');
  const instanceId = String(auth.instanceId || input.instanceId || input.instance_id || '').trim();
  if (!instanceId) fail('device_instance_required');
  const mode = String(input.mode || 'enroll').trim().toLowerCase();
  if (!['enroll', 'rotate', 'recover'].includes(mode)) fail('device_enrollment_mode_invalid');
  if (mode === 'recover' && auth.source !== 'session' && auth.source !== 'enrollment_code') {
    fail('device_recovery_auth_required');
  }
  const storageClass = String(input.storageClass || input.storage_class || '').trim();
  if (!STORAGE_CLASSES.has(storageClass)) fail('device_storage_class_invalid');
  const jwk = validateDeviceJwk(input.publicKeyJwk || input.public_key_jwk);
  const thumbprint = await deviceKeyThumbprint(jwk);
  const now = nowSeconds();

  // Adoption target must already belong to this account. Cross-account
  // adoption is rejected here and again by the composite FK.
  const instance = await env.DB.prepare(
    'SELECT id,name,status FROM terminal_instances WHERE account_id=? AND id=? LIMIT 1',
  ).bind(accountId, instanceId).first();
  if (!instance) fail('device_instance_not_found');
  if (['failed', 'deleting'].includes(instance.status)) fail('device_instance_unavailable');

  const plugin = await rcPlugin(env);
  const ceiling = await catalogGrantScopes(env, accountId, plugin.id);
  const scopes = consentedScopes(input.scopes, ceiling);
  const instanceKey = `device:${instanceId}`;

  let installation = await env.DB.prepare(
    `SELECT id,enabled,setup_status FROM agentsam_plugin_installations
     WHERE account_id=? AND plugin_id=? AND instance_key=? LIMIT 1`,
  ).bind(accountId, plugin.id, instanceKey).first();

  const existingKeys = installation ? (await env.DB.prepare(
    `SELECT id,status,thumbprint FROM agentsam_device_keys
     WHERE account_id=? AND installation_id=? ORDER BY enrolled_at DESC`,
  ).bind(accountId, installation.id).all()).results || [] : [];
  const sameKey = existingKeys.find((key) => key.thumbprint === thumbprint);
  if (sameKey && ['revoked', 'compromised'].includes(sameKey.status)) fail('device_key_revoked');
  if (sameKey?.status === 'active') {
    // Idempotent re-enrollment of the already-active key: nothing to prove
    // again, no challenge minted, live credentials untouched.
    return {
      state: 'active', alreadyEnrolled: true, installationId: installation.id,
      keyId: sameKey.id, thumbprint, scopes,
    };
  }
  const activeKey = existingKeys.find((key) => key.status === 'active');
  if (activeKey && mode === 'enroll') fail('device_key_already_active');
  if (!activeKey && mode === 'rotate') fail('device_key_no_active_to_rotate');

  const statements = [];
  if (!installation) {
    const installationId = 'pinst_' + base64UrlEncode(crypto.getRandomValues(new Uint8Array(12))).toLowerCase();
    statements.push(env.DB.prepare(
      `INSERT INTO agentsam_plugin_installations
         (id,account_id,plugin_id,instance_key,installation_kind,terminal_instance_id,
          enabled,setup_status,resource_scope_json,config_json,created_at,updated_at)
       VALUES (?,?,?,?, 'device',?,1,'configured',?,?,?,?)
       ON CONFLICT(account_id,plugin_id,instance_key) DO NOTHING`,
    ).bind(installationId, accountId, plugin.id, instanceKey, instanceId,
      JSON.stringify({ owner: 'account', device_instance_id: instanceId }),
      JSON.stringify({ device_enrollment: true }), now, now));
    installation = { id: installationId };
  } else {
    statements.push(env.DB.prepare(
      `UPDATE agentsam_plugin_installations SET enabled=1,updated_at=?
       WHERE id=? AND account_id=?`,
    ).bind(now, installation.id, accountId));
  }

  // Device grant: consented scopes on the device installation itself.
  // No credential material lives here — the device key is the credential
  // authority; credential_format says so instead of borrowing an OAuth
  // envelope label.
  statements.push(env.DB.prepare(
    `INSERT INTO agentsam_plugin_oauth_grants
       (id,account_id,plugin_id,installation_id,grant_kind,provider_key,
        credentials_ciphertext,credential_format,scopes_json,connected_at,updated_at,metadata_json)
     SELECT ?,?,?,?,?,?,NULL,'device-key-v1',?,?,?,?
     WHERE EXISTS (SELECT 1 FROM agentsam_plugin_installations
                   WHERE id=? AND account_id=? AND installation_kind='device')
     ON CONFLICT(installation_id) DO UPDATE SET
       scopes_json=excluded.scopes_json,updated_at=excluded.updated_at,revoked_at=NULL,
       metadata_json=excluded.metadata_json`,
  ).bind(
    'pgrant_' + base64UrlEncode(crypto.getRandomValues(new Uint8Array(12))).toLowerCase(),
    accountId, plugin.id, installation.id, 'remote_plugin', plugin.provider_key || 'agentsam',
    JSON.stringify(scopes), now, now,
    JSON.stringify({ device_enrollment: true, terminal_instance_id: instanceId, auth_source: auth.source }),
    installation.id, accountId,
  ));

  const challenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = now + DEVICE_POP_TTL_SECONDS;
  const payload = popPayload({
    accountId, installationId: installation.id, thumbprint, challenge, expiresAt,
  });
  const challengeHash = await sha256Hex(payload);
  const metadata = {
    mode, auth_source: auth.source,
    ...(auth.connectionId ? { connection_id: auth.connectionId } : {}),
    ...(mode === 'recover' ? { recovery: { path: auth.source, begun_at: now } } : {}),
  };
  let keyId = sameKey?.id || null;
  if (sameKey?.status === 'pending') {
    // Re-begin refreshes the bounded challenge on the same pending key;
    // the previous challenge dies with the hash overwrite.
    statements.push(env.DB.prepare(
      `UPDATE agentsam_device_keys
       SET public_key_jwk=?,storage_class=?,label=?,pop_challenge_hash=?,
           pop_challenge_expires_at=?,metadata_json=?
       WHERE id=? AND account_id=? AND installation_id=? AND status='pending'`,
    ).bind(JSON.stringify(jwk), storageClass,
      typeof input.label === 'string' ? input.label.slice(0, 80) : null,
      challengeHash, expiresAt, JSON.stringify(metadata), keyId, accountId, installation.id));
  } else {
    keyId = 'pdk_' + base64UrlEncode(crypto.getRandomValues(new Uint8Array(12))).toLowerCase();
    statements.push(env.DB.prepare(
      `INSERT INTO agentsam_device_keys
         (id,account_id,installation_id,public_key_jwk,thumbprint,key_alg,storage_class,
          status,label,pop_challenge_hash,pop_challenge_expires_at,enrolled_at,metadata_json)
       SELECT ?,?,?,?,?,'ES256',?,'pending',?,?,?,?,?
       WHERE EXISTS (SELECT 1 FROM agentsam_plugin_installations
                     WHERE id=? AND account_id=? AND installation_kind='device')`,
    ).bind(keyId, accountId, installation.id, JSON.stringify(jwk), thumbprint, storageClass,
      typeof input.label === 'string' ? input.label.slice(0, 80) : null,
      challengeHash, expiresAt, now, JSON.stringify(metadata), installation.id, accountId));
  }
  const results = await env.DB.batch(statements);
  if (Number(results[results.length - 1]?.meta?.changes || 0) !== 1) {
    fail('device_enrollment_conflict');
  }
  return {
    state: 'pending', installationId: installation.id, instanceId, keyId, thumbprint,
    scopes, mode, popPayload: payload, popExpiresAt: expiresAt,
  };
}

/**
 * Activate a pending key by proof of possession. The signature is the
 * authentication: payload hash must match the stored challenge, fields
 * must match the stored row, signature must verify against the registered
 * JWK. Rotation additionally requires the old active key's signature over
 * the same payload; recovery was authorized at begin and is recorded.
 */
export async function activateDeviceEnrollment(env, input = {}) {
  const keyId = String(input.keyId || input.key_id || '').trim();
  const payload = typeof input.popPayload === 'string' ? input.popPayload
    : typeof input.payload === 'string' ? input.payload : '';
  const signature = String(input.signature || '');
  if (!keyId || !payload || !signature) fail('device_pop_required');
  const now = nowSeconds();
  const key = await env.DB.prepare(
    `SELECT k.*,i.terminal_instance_id,i.enabled AS installation_enabled
     FROM agentsam_device_keys k
     JOIN agentsam_plugin_installations i
       ON i.id=k.installation_id AND i.account_id=k.account_id AND i.installation_kind='device'
     WHERE k.id=? LIMIT 1`,
  ).bind(keyId).first();
  if (!key) fail('device_key_not_found');
  if (key.status !== 'pending' || !key.pop_challenge_hash) fail('device_pop_replayed');
  if (!key.pop_challenge_expires_at || key.pop_challenge_expires_at <= now) fail('device_pop_expired');
  if (await sha256Hex(payload) !== key.pop_challenge_hash) fail('device_pop_mismatch');
  const fields = parseJson(payload, {});
  if (fields.aud !== DEVICE_POP_AUDIENCE || fields.account_id !== key.account_id
      || fields.installation_id !== key.installation_id || fields.thumbprint !== key.thumbprint
      || fields.expires_at !== key.pop_challenge_expires_at) {
    fail('device_pop_mismatch');
  }
  const jwk = validateDeviceJwk(parseJson(key.public_key_jwk, null));
  if (await deviceKeyThumbprint(jwk) !== key.thumbprint) fail('device_key_thumbprint_mismatch');
  if (!await verifyDeviceSignature(jwk, payload, signature)) fail('device_pop_signature_invalid');

  const metadata = parseJson(key.metadata_json, {});
  const mode = metadata.mode || 'enroll';
  const activeKey = await env.DB.prepare(
    `SELECT id,public_key_jwk FROM agentsam_device_keys
     WHERE account_id=? AND installation_id=? AND status='active' AND id<>? LIMIT 1`,
  ).bind(key.account_id, key.installation_id, keyId).first();

  const statements = [];
  let rotatedFromId = null;
  if (activeKey && mode === 'rotate') {
    const oldSignature = String(input.oldKeySignature || input.old_key_signature || '');
    if (!oldSignature) fail('device_rotation_old_key_signature_required');
    const oldJwk = validateDeviceJwk(parseJson(activeKey.public_key_jwk, null));
    if (!await verifyDeviceSignature(oldJwk, payload, oldSignature)) {
      fail('device_rotation_old_key_signature_invalid');
    }
    rotatedFromId = activeKey.id;
    // Atomic swap, order matters for the one-active partial unique index:
    // old -> retiring first (guarded on the pending challenge still being
    // live), then pending -> active. One batch, one transaction.
    statements.push(env.DB.prepare(
      `UPDATE agentsam_device_keys
       SET status='retiring',retire_after=?
       WHERE id=? AND account_id=? AND installation_id=? AND status='active'
         AND EXISTS (SELECT 1 FROM agentsam_device_keys p
                     WHERE p.id=? AND p.status='pending' AND p.pop_challenge_hash=?
                       AND p.pop_challenge_expires_at>?)`,
    ).bind(now + DEVICE_ROTATION_OVERLAP_SECONDS, activeKey.id, key.account_id,
      key.installation_id, keyId, key.pop_challenge_hash, now));
  } else if (activeKey && mode === 'recover') {
    statements.push(env.DB.prepare(
      `UPDATE agentsam_device_keys SET status='revoked',revoked_at=?
       WHERE id=? AND account_id=? AND installation_id=? AND status IN ('active','retiring')
         AND EXISTS (SELECT 1 FROM agentsam_device_keys p
                     WHERE p.id=? AND p.status='pending' AND p.pop_challenge_hash=?
                       AND p.pop_challenge_expires_at>?)`,
    ).bind(now, activeKey.id, key.account_id, key.installation_id,
      keyId, key.pop_challenge_hash, now));
    // A retiring key from an earlier rotation also dies on recovery:
    // the device lost its key material, overlap trust ends now.
    statements.push(env.DB.prepare(
      `UPDATE agentsam_device_keys SET status='revoked',revoked_at=?
       WHERE account_id=? AND installation_id=? AND status='retiring' AND id<>?`,
    ).bind(now, key.account_id, key.installation_id, keyId));
  } else if (activeKey) {
    fail('device_key_already_active');
  }

  // The conditional UPDATE is the single-use gate: exactly one winner,
  // replay finds status<>'pending' or a cleared hash.
  statements.push(env.DB.prepare(
    `UPDATE agentsam_device_keys
     SET status='active',pop_verified_at=?,activated_at=?,pop_challenge_hash=NULL,
         pop_challenge_expires_at=NULL,rotated_from_id=?
     WHERE id=? AND account_id=? AND installation_id=? AND status='pending'
       AND pop_challenge_hash=? AND pop_challenge_expires_at>?`,
  ).bind(now, now, rotatedFromId, keyId, key.account_id, key.installation_id,
    key.pop_challenge_hash, now));
  statements.push(env.DB.prepare(
    `UPDATE agentsam_plugin_installations
     SET setup_status='connected',health_status='unknown',updated_at=?
     WHERE id=? AND account_id=? AND installation_kind='device'`,
  ).bind(now, key.installation_id, key.account_id));

  const results = await env.DB.batch(statements);
  const activation = results[statements.length - 2];
  if (Number(activation?.meta?.changes || 0) !== 1) fail('device_pop_replayed');
  return {
    state: 'active', installationId: key.installation_id,
    instanceId: key.terminal_instance_id, keyId, thumbprint: key.thumbprint,
    storageClass: key.storage_class, mode,
    ...(rotatedFromId ? { rotatedFromId, retireAfter: now + DEVICE_ROTATION_OVERLAP_SECONDS } : {}),
  };
}

/**
 * Compromise: immediate, no overlap. Only this key's provenance
 * credentials die; other devices/accounts are untouched.
 */
export async function compromiseDeviceKey(env, accountId, keyId) {
  const now = nowSeconds();
  const key = await env.DB.prepare(
    `SELECT k.id,k.installation_id,k.status,i.terminal_instance_id
     FROM agentsam_device_keys k
     JOIN agentsam_plugin_installations i
       ON i.id=k.installation_id AND i.account_id=k.account_id
     WHERE k.id=? AND k.account_id=? LIMIT 1`,
  ).bind(keyId, accountId).first();
  if (!key) fail('device_key_not_found');
  if (key.status === 'compromised') {
    return { state: 'compromised', alreadyCompromised: true, keyId, revokedCredentials: 0 };
  }
  const hasSessions = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='terminal_sessions' LIMIT 1",
  ).first();
  const statements = [
    env.DB.prepare(
      `UPDATE agentsam_device_keys
       SET status='compromised',revoked_at=?,pop_challenge_hash=NULL,pop_challenge_expires_at=NULL
       WHERE id=? AND account_id=? AND status IN ('pending','active','retiring')`,
    ).bind(now, keyId, accountId),
    env.DB.prepare(
      `UPDATE terminal_connection_credentials SET revoked_at_unix=?
       WHERE issued_by_device_key_id=? AND account_id=? AND revoked_at_unix IS NULL`,
    ).bind(now, keyId, accountId),
    // Outstanding enrollment codes for this device's connections die too:
    // a compromised key must not leave a standing invitation behind.
    env.DB.prepare(
      `UPDATE terminal_enrollment_tokens SET consumed_at=?
       WHERE account_id=? AND instance_id=? AND consumed_at IS NULL`,
    ).bind(now, accountId, key.terminal_instance_id),
  ];
  if (hasSessions) {
    statements.push(env.DB.prepare(
      `UPDATE terminal_sessions SET status='expired',expires_at=?
       WHERE account_id=? AND instance_id=? AND status IN ('active','idle')`,
    ).bind(now, accountId, key.terminal_instance_id));
  }
  const results = await env.DB.batch(statements);
  if (Number(results[0]?.meta?.changes || 0) !== 1) fail('device_key_not_found');
  return {
    state: 'compromised', keyId, installationId: key.installation_id,
    instanceId: key.terminal_instance_id,
    revokedCredentials: Number(results[1]?.meta?.changes || 0),
    consumedEnrollmentCodes: Number(results[2]?.meta?.changes || 0),
    expiredSessions: hasSessions ? Number(results[3]?.meta?.changes || 0) : 0,
  };
}

/** Truthful device-key state for Settings/doctor: never a badge. */
export async function listDeviceKeys(env, accountId, instanceId) {
  const rows = await env.DB.prepare(
    `SELECT k.id,k.installation_id,k.thumbprint,k.key_alg,k.storage_class,k.status,
            k.label,k.enrolled_at,k.activated_at,k.retire_after,k.revoked_at,
            k.last_used_at,k.rotated_from_id,i.terminal_instance_id AS instance_id,
            i.setup_status,i.enabled
     FROM agentsam_device_keys k
     JOIN agentsam_plugin_installations i
       ON i.id=k.installation_id AND i.account_id=k.account_id AND i.installation_kind='device'
     WHERE k.account_id=? ${instanceId ? 'AND i.terminal_instance_id=?' : ''}
     ORDER BY k.enrolled_at DESC`,
  ).bind(...(instanceId ? [accountId, instanceId] : [accountId])).all();
  return (rows.results || []).map((row) => ({
    keyId: row.id, installationId: row.installation_id, instanceId: row.instance_id,
    thumbprint: row.thumbprint, keyAlg: row.key_alg, storageClass: row.storage_class,
    status: row.status, label: row.label, enrolledAt: row.enrolled_at,
    activatedAt: row.activated_at, retireAfter: row.retire_after,
    revokedAt: row.revoked_at, lastUsedAt: row.last_used_at,
    rotatedFromId: row.rotated_from_id,
  }));
}
