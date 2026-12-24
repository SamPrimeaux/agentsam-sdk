/**
 * Slice 3: private_key_jwt minting + scoped connection credentials.
 *
 * A device proves possession of its enrolled ES256 key (agentsam_device_keys,
 * Slice 2 owns enrollment/lifecycle) by presenting a short-lived client
 * assertion; the server runs the §6 issuance validation chain and mints a
 * short-lived scoped `connection_token` credential carrying non-null
 * scopes_json and issued_by_device_key_id provenance.
 *
 * Legacy NULL-scope credentials are restricted, never unrestricted: only the
 * enumerated operations below. Effective permission is always
 * grant scopes ∩ credential scopes ∩ current account policy.
 */
const nowSeconds = () => Math.floor(Date.now() / 1000);
function fail(code, details = null) {
  const error = new Error(code); error.code = code;
  if (details) Object.assign(error, details);
  throw error;
}

export const DEVICE_CREDENTIAL_TTL_SECONDS = 900;
export const ASSERTION_MAX_LIFETIME_SECONDS = 300;
export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

/** Exhaustive operations a legacy NULL-scope credential may perform. */
export const RESTRICTED_NULL_OPERATIONS = Object.freeze([
  'machine.report',      // heartbeat/report liveness + health fields only
  'machine.verify',      // credential self-verify
  'machine.self_logout', // disconnect/logout of its own connection
]);

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomToken(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map(byte => ALPHABET[byte % ALPHABET.length]).join('');
}
async function sha(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function b64urlDecode(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
export function parseScopes(value) {
  if (value == null) return null;
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(parsed)) return null;
  return [...new Set(parsed.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim()))];
}

/**
 * grant ∩ credential ∩ policy. `credentialScopes === null` is the legacy
 * restricted state (handled by authorizeCredentialOperation, not widened here).
 * Account policy narrows: terminal_enabled=0 strips terminal.* scopes.
 */
export function effectiveScopes({ grantScopes = [], credentialScopes = [], policy = null } = {}) {
  const grant = new Set(parseScopes(grantScopes) || []);
  let effective = (parseScopes(credentialScopes) || []).filter(scope => grant.has(scope));
  if (policy && Number(policy.terminal_enabled) === 0) {
    effective = effective.filter(scope => !scope.startsWith('terminal.'));
  }
  if (policy && Array.isArray(policy.scopes)) {
    const allowed = new Set(policy.scopes);
    effective = effective.filter(scope => allowed.has(scope));
  }
  return effective;
}

export function authorizeCredentialOperation(auth, operation, requiredScope = null) {
  if (!auth) fail('machine_credential_invalid');
  if (auth.credentialScopes === null) {
    if (!RESTRICTED_NULL_OPERATIONS.includes(operation)) fail('scope_denied');
    return { restricted: true, scopes: [] };
  }
  const scopes = effectiveScopes(auth);
  if (requiredScope && !scopes.includes(requiredScope)) fail('scope_denied');
  return { restricted: false, scopes };
}

// jti replay cache: per-isolate, entries die with the assertion. A replay
// landing on another isolate inside the ≤300s window is the residual risk;
// durable replay storage needs schema (not authorized in this slice).
const replayCache = new Map();
export function _resetReplayCacheForTests() { replayCache.clear(); }
function checkReplay(jti, expiresAt, now) {
  for (const [key, exp] of replayCache) if (exp <= now) replayCache.delete(key);
  if (replayCache.has(jti)) fail('assertion_replayed');
  replayCache.set(jti, expiresAt);
}

/**
 * Verify a private_key_jwt client assertion against agentsam_device_keys.
 * iss = sub = device installation id (the OAuth client), kid = RFC 7638
 * thumbprint of the enrolled key. Active keys verify; retiring keys verify
 * only until retire_after (15-minute rotation overlap).
 */
export async function verifyClientAssertion(env, { assertion, audience, now = nowSeconds() } = {}) {
  if (typeof assertion !== 'string' || !assertion) fail('assertion_invalid');
  const parts = assertion.split('.');
  if (parts.length !== 3) fail('assertion_invalid');
  let header; let claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch { fail('assertion_invalid'); }
  if (header.alg !== 'ES256' || header.typ !== 'JWT' || typeof header.kid !== 'string' || !header.kid) {
    fail('assertion_invalid');
  }
  const installationId = typeof claims.iss === 'string' ? claims.iss : '';
  if (!installationId || claims.sub !== installationId) fail('assertion_invalid');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience || !aud.includes(audience)) fail('assertion_audience_invalid');
  const exp = Number(claims.exp); const iat = Number(claims.iat);
  if (!Number.isFinite(exp) || !Number.isFinite(iat)) fail('assertion_invalid');
  if (exp <= now) fail('assertion_expired');
  if (iat > now + 60 || exp - iat > ASSERTION_MAX_LIFETIME_SECONDS || exp - iat <= 0) fail('assertion_invalid');
  if (typeof claims.jti !== 'string' || claims.jti.length < 8) fail('assertion_invalid');

  const key = await env.DB.prepare(
    `SELECT k.id,k.account_id,k.installation_id,k.public_key_jwk,k.thumbprint,k.status,k.retire_after,
       i.enabled,i.installation_kind,i.terminal_instance_id,i.plugin_id
     FROM agentsam_device_keys k
     JOIN agentsam_plugin_installations i ON i.account_id=k.account_id AND i.id=k.installation_id
     WHERE k.installation_id=? AND k.thumbprint=? LIMIT 1`)
    .bind(installationId, header.kid).first();
  if (!key) fail('device_key_not_found');
  if (key.status === 'pending') fail('device_key_pending');
  if (key.status === 'compromised') fail('device_key_compromised');
  if (key.status === 'revoked') fail('device_key_revoked');
  if (key.status === 'retiring' && !(Number(key.retire_after) > now)) fail('device_key_revoked');
  if (key.status !== 'active' && key.status !== 'retiring') fail('device_key_revoked');

  let jwk;
  try { jwk = JSON.parse(key.public_key_jwk); } catch { fail('device_key_invalid'); }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || jwk.d !== undefined) fail('device_key_invalid');
  let publicKey;
  try {
    publicKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  } catch { fail('device_key_invalid'); }
  let signature;
  try { signature = b64urlDecode(parts[2]); } catch { fail('assertion_invalid'); }
  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, publicKey, signature,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!verified) fail('assertion_signature_invalid');
  checkReplay(`${key.id}:${claims.jti}`, exp, now);
  return { key, claims };
}

/**
 * §6 issuance chain → mint. Requested scopes must be a subset of the device
 * installation's grant; widening is rejected, never clipped. The new
 * credential supersedes prior live credentials for that connection only.
 */
export async function mintDeviceCredential(env, {
  assertion, audience, connectionId = null, instanceId = null, requestedScopes = [], now = nowSeconds(),
} = {}) {
  const { key } = await verifyClientAssertion(env, { assertion, audience, now });
  const accountId = key.account_id;
  if (key.installation_kind !== 'device' || Number(key.enabled) !== 1) fail('device_installation_disabled');
  const account = await env.DB.prepare('SELECT id FROM accounts WHERE id=?').bind(accountId).first();
  if (!account) fail('account_not_found');

  const grant = await env.DB.prepare(
    `SELECT id,scopes_json,revoked_at,expires_at FROM agentsam_plugin_oauth_grants
     WHERE account_id=? AND installation_id=? LIMIT 1`)
    .bind(accountId, key.installation_id).first();
  if (!grant || grant.revoked_at != null || (grant.expires_at != null && Number(grant.expires_at) <= now)) {
    fail('device_grant_revoked');
  }
  const grantScopes = parseScopes(grant.scopes_json) || [];
  const requested = parseScopes(requestedScopes);
  if (requested === null) fail('scope_denied');
  if (!requested.every(scope => grantScopes.includes(scope))) fail('scope_denied');

  const instance = await env.DB.prepare(
    'SELECT id,status FROM terminal_instances WHERE account_id=? AND id=?')
    .bind(accountId, key.terminal_instance_id).first();
  if (!instance || instance.status === 'failed' || instance.status === 'deleting') fail('machine_not_found');

  // The assertion already proved which instance this key speaks for; a
  // caller naming a different instance is refused, never redirected.
  if (instanceId && instanceId !== key.terminal_instance_id) {
    fail('machine_instance_mismatch', { instanceId, keyInstanceId: key.terminal_instance_id });
  }

  const connectionColumns = `id,instance_id,auth_mode,is_active,health_error,
       json_extract(provider_metadata_json,'$.superseded_by') AS superseded_by`;
  const isLiveConnectionToken = (row) => row.auth_mode === 'connection_token'
    && Number(row.is_active) === 1 && !row.superseded_by
    && row.health_error !== 'machine_credentials_revoked';
  let connection;
  if (connectionId) {
    connection = await env.DB.prepare(
      `SELECT ${connectionColumns} FROM terminal_connections WHERE account_id=? AND id=?`)
      .bind(accountId, connectionId).first();
    if (!connection || connection.instance_id !== key.terminal_instance_id) fail('machine_not_found');
    if (!isLiveConnectionToken(connection)) fail('machine_connection_revoked');
  } else if (instanceId) {
    // connection_id is optional when the instance is named: an enrolled
    // device may hold no local pairing config for its instance (the live
    // iMac case), so the server resolves the connection from account+key
    // instance. Exactly one live connection_token connection may answer;
    // zero or several is a typed refusal, never a guess.
    const rows = (await env.DB.prepare(
      `SELECT ${connectionColumns} FROM terminal_connections WHERE account_id=? AND instance_id=?`)
      .bind(accountId, key.terminal_instance_id).all())?.results || [];
    const live = rows.filter(isLiveConnectionToken);
    if (!live.length) fail('machine_connection_not_found', { instanceId: key.terminal_instance_id });
    if (live.length > 1) {
      fail('machine_connection_ambiguous', {
        instanceId: key.terminal_instance_id,
        connectionIds: live.map((row) => row.id),
      });
    }
    [connection] = live;
    connectionId = connection.id;
  } else {
    fail('machine_not_found');
  }

  const credential = 'agsc_' + randomToken(40);
  const expiresAt = now + DEVICE_CREDENTIAL_TTL_SECONDS;
  await env.DB.batch([
    env.DB.prepare(`UPDATE terminal_connection_credentials SET revoked_at_unix=?
      WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL`)
      .bind(now, accountId, connectionId),
    env.DB.prepare(`INSERT INTO terminal_connection_credentials
        (account_id,connection_id,credential_hash,prefix,expires_at_unix,scopes_json,issued_by_device_key_id,metadata_json)
      VALUES (?,?,?,?,?,?,?,?)`)
      .bind(accountId, connectionId, await sha(credential), credential.slice(0, 9), expiresAt,
        JSON.stringify(requested), key.id, JSON.stringify({ mint: 'private_key_jwt' })),
    env.DB.prepare('UPDATE agentsam_device_keys SET last_used_at=? WHERE id=? AND account_id=?')
      .bind(now, key.id, accountId),
  ]);
  return {
    credential, connectionId, instanceId: key.terminal_instance_id, accountId,
    scopes: requested, expiresAt, expiresIn: DEVICE_CREDENTIAL_TTL_SECONDS,
    authMode: 'connection_token', issuedByDeviceKeyId: key.id,
  };
}

/**
 * Authenticate a presented connection credential and authorize one operation.
 * Resolves grant scopes via the device installation for the connection's
 * instance; no device installation/grant means grant scopes are empty, so a
 * scoped credential's effective permission is empty (fail closed), while a
 * legacy NULL credential keeps only the restricted operations.
 */
export async function authenticateScopedCredential(env, credential, { operation, requiredScope = null, now = nowSeconds() } = {}) {
  if (typeof credential !== 'string' || !credential) fail('machine_credential_invalid');
  const row = await env.DB.prepare(
    `SELECT k.id AS credential_id,k.account_id,k.connection_id,k.scopes_json,k.issued_by_device_key_id,
       c.instance_id,
       (SELECT g.scopes_json FROM agentsam_plugin_installations i
        JOIN agentsam_plugin_oauth_grants g ON g.account_id=i.account_id AND g.installation_id=i.id
        WHERE i.account_id=k.account_id AND i.installation_kind='device'
          AND i.terminal_instance_id=c.instance_id AND i.enabled=1 AND g.revoked_at IS NULL
        LIMIT 1) AS grant_scopes_json
     FROM terminal_connection_credentials k
     JOIN terminal_connections c ON c.account_id=k.account_id AND c.id=k.connection_id
     WHERE k.credential_hash=? AND k.revoked_at_unix IS NULL
       AND (k.expires_at_unix IS NULL OR k.expires_at_unix>?) LIMIT 1`)
    .bind(await sha(credential), now).first();
  if (!row) fail('machine_credential_invalid');
  let policy = null;
  try {
    policy = await env.DB.prepare(
      'SELECT terminal_enabled FROM agentsam_account_policy WHERE account_id=?')
      .bind(row.account_id).first();
  } catch { policy = null; }
  const auth = {
    accountId: row.account_id, connectionId: row.connection_id, instanceId: row.instance_id,
    credentialId: row.credential_id, issuedByDeviceKeyId: row.issued_by_device_key_id,
    credentialScopes: parseScopes(row.scopes_json),
    grantScopes: parseScopes(row.grant_scopes_json) || [],
    policy,
  };
  const { restricted, scopes } = authorizeCredentialOperation(auth, operation, requiredScope);
  return { ...auth, restricted, scopes };
}

/**
 * §5 compromise: mark the key compromised and immediately revoke exactly the
 * credentials it issued, plus outstanding enrollment codes for the affected
 * connections. Other devices/accounts untouched. Session/tunnel teardown is
 * the runtime host's lane; revoked credentials fail their next auth check.
 */
export async function compromiseDeviceKey(env, { accountId, keyId, now = nowSeconds() } = {}) {
  const key = await env.DB.prepare(
    'SELECT id,status FROM agentsam_device_keys WHERE id=? AND account_id=?')
    .bind(keyId, accountId).first();
  if (!key) fail('device_key_not_found');
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE agentsam_device_keys SET status='compromised',revoked_at=?
      WHERE id=? AND account_id=? AND status IN ('active','retiring','pending')`)
      .bind(now, keyId, accountId),
    env.DB.prepare(`UPDATE terminal_connection_credentials SET revoked_at_unix=?
      WHERE issued_by_device_key_id=? AND account_id=? AND revoked_at_unix IS NULL`)
      .bind(now, keyId, accountId),
    env.DB.prepare(`UPDATE terminal_enrollment_tokens SET consumed_at=?
      WHERE account_id=? AND consumed_at IS NULL AND connection_id IN
        (SELECT connection_id FROM terminal_connection_credentials
         WHERE issued_by_device_key_id=? AND account_id=?)`)
      .bind(now, accountId, keyId, accountId),
  ]);
  return {
    keyId, status: 'compromised',
    credentialsRevoked: Number(results?.[1]?.meta?.changes || 0),
    enrollmentCodesConsumed: Number(results?.[2]?.meta?.changes || 0),
  };
}
