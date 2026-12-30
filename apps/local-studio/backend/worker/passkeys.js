/**
 * Passkeys and action-specific step-up approval.
 *
 * Opt-in per account: nothing changes until a passkey is registered. After
 * that, approving a high/critical action needs a user-verified assertion
 * (Face ID, Touch ID, PIN) whose challenge is a digest of that exact
 * approval row. It works once, for that row, as it reads now. Denying never
 * needs a passkey. Adding, removing or changing the level needs one.
 *
 * AgentSam.app has no WebAuthn without an Apple associated domain, so it
 * signs the same challenges with a Secure Enclave key that needs Touch ID.
 * Once any key exists, adding a device key needs proof from an existing one.
 *
 * Relying party id and origin come from the request URL, so every install
 * works on its own domain with no configuration.
 */
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';

export const CHALLENGE_TTL_SECONDS = 300;
export const STEP_UP_LEVELS = Object.freeze(['high', 'all']);
const PROTECTED_RISK = new Set(['high', 'critical']);

const now = () => Math.floor(Date.now() / 1000);
const toB64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (text) => Uint8Array.from(
  atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0),
);
const parse = (text) => {
  try { const v = JSON.parse(text || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
};

function fail(code, status = 400) { throw Object.assign(new Error(code), { code, status }); }

function relyingParty(request) {
  const url = new URL(request.url);
  return { rpID: url.hostname, origin: url.origin };
}

/** SHA-256 over a fresh nonce and the exact thing being authorized. */
async function boundChallenge(subject, nonce) {
  const bytes = new TextEncoder().encode(JSON.stringify({ aud: 'agentsam-step-up', nonce, ...subject }));
  return toB64u(await crypto.subtle.digest('SHA-256', bytes));
}

const isDevice = (key) => key.kind === 'device';
const webauthnKeys = (keys) => keys.filter((k) => !isDevice(k));
const deviceCredentialId = (accountId, thumbprint) => `device:${accountId}:${thumbprint}`;

/** Canonical public-only P-256 JWK and its RFC 7638 thumbprint. */
async function devicePublicKey(input) {
  const jwk = typeof input === 'string' ? parse(input) : input || {};
  const coordinate = /^[A-Za-z0-9_-]{43}$/;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !coordinate.test(jwk.x) || !coordinate.test(jwk.y)) {
    fail('device_key_invalid');
  }
  const canonical = JSON.stringify({ crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y });
  try { await importDeviceKey(canonical); } catch { fail('device_key_invalid'); }
  const thumbprint = toB64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  return { canonical, thumbprint };
}

const importDeviceKey = (canonical) => crypto.subtle.importKey(
  'jwk', JSON.parse(canonical), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
);

const insertDeviceKey = (env, accountId, { canonical, thumbprint }, label) => env.DB.prepare(
  `INSERT INTO account_passkeys (account_id,credential_id,public_key,label,kind)
   VALUES (?,?,?,?,'device') ON CONFLICT(credential_id) DO NOTHING`,
).bind(accountId, deviceCredentialId(accountId, thumbprint), canonical,
  String(label || '').trim().slice(0, 80) || 'Touch ID on this Mac').run();

async function pendingDeviceKey(env, accountId) {
  const row = await env.DB.prepare('SELECT meta_json FROM accounts WHERE id=?').bind(accountId).first();
  const pending = parse(row?.meta_json).device_key_request;
  return pending && pending.expiresAt > now() ? pending : null;
}

const freshNonce = () => toB64u(crypto.getRandomValues(new Uint8Array(32)));

export async function listPasskeys(env, accountId) {
  try {
    const rows = await env.DB.prepare(
      'SELECT * FROM account_passkeys WHERE account_id=? ORDER BY created_at',
    ).bind(accountId).all();
    return rows.results || [];
  } catch (error) {
    // An install that has not applied the migration has no passkeys to enforce.
    if (/no such table: account_passkeys/i.test(String(error?.message))) return [];
    throw error;
  }
}

export async function stepUpLevel(env, accountId) {
  const row = await env.DB.prepare('SELECT meta_json FROM accounts WHERE id=?').bind(accountId).first();
  const level = parse(row?.meta_json).security?.step_up;
  return STEP_UP_LEVELS.includes(level) ? level : 'high';
}

/** Account-level (register/manage) challenge: one outstanding, single use. */
async function issueAccountChallenge(env, accountId, action) {
  const nonce = freshNonce();
  const challenge = await boundChallenge({ accountId, action }, nonce);
  await env.DB.prepare(
    `UPDATE accounts SET meta_json=json_set(COALESCE(NULLIF(meta_json,''),'{}'),
       '$.passkey_challenge', json(?)) WHERE id=?`,
  ).bind(JSON.stringify({ action, challenge, expiresAt: now() + CHALLENGE_TTL_SECONDS }), accountId).run();
  return challenge;
}

async function takeAccountChallenge(env, accountId, action) {
  const row = await env.DB.prepare('SELECT meta_json FROM accounts WHERE id=?').bind(accountId).first();
  const pending = parse(row?.meta_json).passkey_challenge;
  if (!pending || pending.action !== action || pending.expiresAt <= now()) fail('passkey_challenge_expired', 409);
  const taken = await env.DB.prepare(
    `UPDATE accounts SET meta_json=json_remove(meta_json,'$.passkey_challenge')
     WHERE id=? AND json_extract(meta_json,'$.passkey_challenge.challenge')=?`,
  ).bind(accountId, pending.challenge).run();
  if (Number(taken?.meta?.changes || 0) !== 1) fail('passkey_challenge_used', 409);
  return pending.challenge;
}

async function authenticationOptions(request, keys, challenge) {
  return generateAuthenticationOptions({
    rpID: relyingParty(request).rpID,
    challenge: fromB64u(challenge),
    userVerification: 'required',
    timeout: CHALLENGE_TTL_SECONDS * 1000,
    // Registration-time transport hints can be stale after passkeys sync or
    // move between Apple/Google managers, browsers, phones and security keys.
    // Keep the exact account credential allowlist and required UV; let the
    // browser discover available transports for those same credentials.
    allowCredentials: webauthnKeys(keys).map((k) => ({ id: k.credential_id })),
  });
}

function assertProofMethod(keys, method) {
  if (method === 'device') {
    if (!keys.some(isDevice)) fail('device_key_not_enrolled', 409);
  } else if (!webauthnKeys(keys).length) fail('passkey_not_registered', 409);
}

/** What the caller must sign: WebAuthn options, or the raw challenge for a device key. */
async function proofOptions(request, keys, challenge, method) {
  assertProofMethod(keys, method);
  return method === 'device' ? { challenge } : authenticationOptions(request, keys, challenge);
}

/** ES256 (raw r||s) over the challenge bytes, as the Secure Enclave signs them. */
async function verifyDeviceAssertion(env, accountId, keys, assertion, challenge) {
  const key = keys.find((k) => isDevice(k) && k.credential_id === deviceCredentialId(accountId, assertion.id));
  if (!key) fail('passkey_unknown', 403);
  let verified = false;
  try {
    verified = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' },
      await importDeviceKey(key.public_key), fromB64u(assertion.signature), fromB64u(challenge));
  } catch { verified = false; }
  if (!verified) fail('passkey_verification_failed', 403);
  await env.DB.prepare('UPDATE account_passkeys SET last_used_at=? WHERE id=? AND account_id=?')
    .bind(now(), key.id, accountId).run();
  return key;
}

/** Verify an assertion by one of the account's keys and record its use. */
async function verifyAssertion(request, env, accountId, keys, assertion, challenge) {
  if (assertion?.type === 'device') return verifyDeviceAssertion(env, accountId, keys, assertion, challenge);
  const key = webauthnKeys(keys).find((k) => k.credential_id === assertion?.id);
  if (!key) fail('passkey_unknown', 403);
  const { rpID, origin } = relyingParty(request);
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response: assertion,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: key.credential_id, publicKey: fromB64u(key.public_key),
        counter: Number(key.sign_count), transports: JSON.parse(key.transports_json),
      },
    });
  } catch { fail('passkey_verification_failed', 403); }
  if (!result.verified) fail('passkey_verification_failed', 403);
  await env.DB.prepare(
    'UPDATE account_passkeys SET sign_count=?,last_used_at=? WHERE id=? AND account_id=?',
  ).bind(result.authenticationInfo.newCounter, now(), key.id, accountId).run();
  return key;
}

const approvalRow = (env, accountId, approvalId) => env.DB.prepare(
  `SELECT id,status,risk_level,tool_key,action_summary,sanitized_input_json,metadata_json,expires_at
   FROM agentsam_approval_queue WHERE id=? AND account_id=?`,
).bind(approvalId, accountId).first();

const approvalSubject = (accountId, row) => ({
  accountId, action: 'approve', approvalId: row.id, toolKey: row.tool_key,
  summary: row.action_summary, input: row.sanitized_input_json, expiresAt: row.expires_at,
});

export async function beginApprovalStepUp(request, env, accountId, approvalId, method) {
  const row = await approvalRow(env, accountId, approvalId);
  if (!row || row.status !== 'pending') fail('approval_not_pending', 409);
  if (row.expires_at && row.expires_at <= now()) fail('approval_expired', 409);
  const keys = await listPasskeys(env, accountId);
  if (!keys.length) fail('passkey_not_registered', 409);
  const nonce = freshNonce();
  const challenge = await boundChallenge(approvalSubject(accountId, row), nonce);
  // Confirm this channel has an eligible key before replacing another
  // channel's valid outstanding challenge. No proof is accepted by this call.
  const options = await proofOptions(request, keys, challenge, method);
  const issued = await env.DB.prepare(
    `UPDATE agentsam_approval_queue
     SET metadata_json=json_set(COALESCE(NULLIF(metadata_json,''),'{}'),'$.step_up',json(?))
     WHERE id=? AND account_id=? AND status='pending' AND (expires_at IS NULL OR expires_at > ?)`,
  ).bind(JSON.stringify({ nonce, challenge, expiresAt: now() + CHALLENGE_TTL_SECONDS }), approvalId, accountId, now()).run();
  if (Number(issued?.meta?.changes || 0) !== 1) fail('approval_not_pending', 409);
  return options;
}

/**
 * Gate in front of every "approved" decision. Returns when the decision may
 * proceed; throws passkey_required / passkey_verification_failed otherwise.
 * Pass request=null on channels that cannot carry an assertion (iMessage).
 */
export async function assertApprovalStepUp(request, env, accountId, approvalId, assertion) {
  // Accounts without a passkey are untouched.
  const keys = await listPasskeys(env, accountId);
  if (!keys.length) return;
  const row = await approvalRow(env, accountId, approvalId);
  // Missing and already-decided rows stay with the caller's own handling.
  if (!row || row.status !== 'pending') return;
  if (!PROTECTED_RISK.has(row.risk_level) && await stepUpLevel(env, accountId) !== 'all') return;
  if (row.expires_at && row.expires_at <= now()) fail('approval_expired', 409);
  if (!request || !assertion) fail('passkey_required', 409);
  const pending = parse(row.metadata_json).step_up;
  if (!pending || pending.expiresAt <= now()) fail('passkey_challenge_expired', 409);
  // Recompute from the row as it reads now: a changed action cannot reuse
  // an assertion made for the old one.
  const challenge = await boundChallenge(approvalSubject(accountId, row), pending.nonce);
  if (challenge !== pending.challenge) fail('passkey_action_changed', 409);
  const key = await verifyAssertion(request, env, accountId, keys, assertion, challenge);
  const taken = await env.DB.prepare(
    `UPDATE agentsam_approval_queue
     SET metadata_json=json_set(json_remove(metadata_json,'$.step_up'),'$.step_up_verified',json(?))
     WHERE id=? AND account_id=? AND status='pending'
       AND json_extract(metadata_json,'$.step_up.challenge')=?`,
  ).bind(JSON.stringify({ passkeyId: key.id, at: now() }), approvalId, accountId, challenge).run();
  if (Number(taken?.meta?.changes || 0) !== 1) fail('passkey_challenge_used', 409);
}

/**
 * Proof for an account-level change (same challenge as manage-options).
 * No-op until the account has a passkey.
 */
export async function assertAccountStepUp(request, env, accountId, action, assertion) {
  const keys = await listPasskeys(env, accountId);
  if (!keys.length) return;
  if (!assertion) fail('passkey_required', 409);
  await verifyAssertion(request, env, accountId, keys, assertion,
    await takeAccountChallenge(env, accountId, action));
}

/** Exact changes to a saved provider key, as bound into its confirmation. */
export const vaultAction = Object.freeze({
  reveal: (id) => `vault:reveal:${id}`,
  remove: (id) => `vault:delete:${id}`,
  replace: (service, name) => `vault:replace:${service}:${name}`,
});

/**
 * Confirmation for a person reading, replacing or deleting a saved key.
 * Returns null to proceed, or the refusal naming the action to confirm, so
 * every surface can prompt from the response alone. Runtime use of a saved
 * key by an agent never passes through here.
 */
export async function vaultStepUp(request, env, accountId, action, assertion) {
  try {
    await assertAccountStepUp(request, env, accountId, action, assertion);
    return null;
  } catch (error) {
    if (!error?.status) throw error;
    return { status: error.status, body: { ok: false, error: error.code, action } };
  }
}

const publicKeyView = (k) => ({ id: k.id, kind: isDevice(k) ? 'device' : 'webauthn',
  thumbprint: isDevice(k) ? k.credential_id.split(':').pop() : null, label: k.label, createdAt: k.created_at, lastUsedAt: k.last_used_at });

/**
 * /api/security/passkeys — session only; the route layer supplies the
 * verified account and applies mutation guards.
 */
export async function handlePasskeyRoutes(request, env, { accountId, email }) {
  const path = new URL(request.url).pathname;
  const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
  try {
    if (path === '/api/security/passkeys' && request.method === 'GET') {
      const keys = await listPasskeys(env, accountId);
      const pending = await pendingDeviceKey(env, accountId);
      return reply({ ok: true, passkeys: keys.map(publicKeyView), level: await stepUpLevel(env, accountId),
        deviceRequest: pending ? { thumbprint: pending.thumbprint, label: pending.label } : null });
    }
    if (request.method !== 'POST') return reply({ ok: false, error: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => ({}));
    const keys = await listPasskeys(env, accountId);
    const { rpID, origin } = relyingParty(request);

    if (path === '/api/security/passkeys/approval-options') {
      return reply({ ok: true, options: await beginApprovalStepUp(request, env, accountId, String(body.approvalId || ''), body.method) });
    }
    // Proof for a management change (add/remove/level), bound to that change.
    if (path === '/api/security/passkeys/manage-options') {
      if (!keys.length) return reply({ ok: true, options: null });
      assertProofMethod(keys, body.method);
      const challenge = await issueAccountChallenge(env, accountId, String(body.action || ''));
      return reply({ ok: true, options: await proofOptions(request, keys, challenge, body.method) });
    }
    const proveOwner = (action) => assertAccountStepUp(request, env, accountId, action, body.assertion);

    // AgentSam.app asks to add its Touch ID key. With no key yet this is the
    // first enrollment; otherwise it waits for proof from an existing key.
    if (path === '/api/security/passkeys/device-request') {
      const device = await devicePublicKey(body.publicKeyJWK);
      if (keys.some((k) => k.credential_id === deviceCredentialId(accountId, device.thumbprint))) {
        return reply({ ok: true, enrolled: true, thumbprint: device.thumbprint });
      }
      if (!keys.length) {
        await insertDeviceKey(env, accountId, device, body.label);
        return reply({ ok: true, enrolled: true, thumbprint: device.thumbprint }, 201);
      }
      await env.DB.prepare(
        `UPDATE accounts SET meta_json=json_set(COALESCE(NULLIF(meta_json,''),'{}'),
           '$.device_key_request', json(?)) WHERE id=?`,
      ).bind(JSON.stringify({ ...device, label: String(body.label || '').trim().slice(0, 80),
        expiresAt: now() + CHALLENGE_TTL_SECONDS * 2 }), accountId).run();
      return reply({ ok: true, enrolled: false, thumbprint: device.thumbprint }, 202);
    }
    if (path === '/api/security/passkeys/device-authorize') {
      const pending = await pendingDeviceKey(env, accountId);
      if (!pending || pending.thumbprint !== body.thumbprint) fail('device_request_expired', 409);
      await proveOwner(`device:${pending.thumbprint}`);
      await insertDeviceKey(env, accountId, pending, pending.label);
      await env.DB.prepare("UPDATE accounts SET meta_json=json_remove(meta_json,'$.device_key_request') WHERE id=?")
        .bind(accountId).run();
      return reply({ ok: true }, 201);
    }

    if (path === '/api/security/passkeys/register-options') {
      await proveOwner('add');
      const challenge = await issueAccountChallenge(env, accountId, 'register');
      const options = await generateRegistrationOptions({
        rpName: 'AgentSam', rpID,
        userName: email || accountId,
        userID: new TextEncoder().encode(accountId),
        challenge: fromB64u(challenge),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        excludeCredentials: webauthnKeys(keys).map((k) => ({ id: k.credential_id, transports: JSON.parse(k.transports_json) })),
      });
      return reply({ ok: true, options });
    }
    if (path === '/api/security/passkeys/register') {
      const challenge = await takeAccountChallenge(env, accountId, 'register');
      let result;
      try {
        result = await verifyRegistrationResponse({
          response: body.response, expectedChallenge: challenge,
          expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        });
      } catch { fail('passkey_verification_failed', 403); }
      if (!result.verified) fail('passkey_verification_failed', 403);
      const { credential } = result.registrationInfo;
      await env.DB.prepare(
        `INSERT INTO account_passkeys (account_id,credential_id,public_key,sign_count,transports_json,label)
         VALUES (?,?,?,?,?,?)`,
      ).bind(accountId, credential.id, toB64u(credential.publicKey), credential.counter,
        JSON.stringify(credential.transports || []),
        String(body.label || '').trim().slice(0, 80) || 'Passkey').run();
      return reply({ ok: true }, 201);
    }
    if (path === '/api/security/passkeys/remove') {
      const id = String(body.id || '');
      await proveOwner(`remove:${id}`);
      await env.DB.prepare('DELETE FROM account_passkeys WHERE id=? AND account_id=?').bind(id, accountId).run();
      return reply({ ok: true });
    }
    if (path === '/api/security/passkeys/level') {
      const level = String(body.level || '');
      if (!STEP_UP_LEVELS.includes(level)) fail('passkey_level_invalid');
      await proveOwner(`level:${level}`);
      await env.DB.prepare(
        `UPDATE accounts SET meta_json=json_set(json_set(COALESCE(NULLIF(meta_json,''),'{}'),
           '$.security',json(COALESCE(json_extract(meta_json,'$.security'),'{}'))),'$.security.step_up',?)
         WHERE id=?`,
      ).bind(level, accountId).run();
      return reply({ ok: true, level });
    }
    return reply({ ok: false, error: 'route_not_found' }, 404);
  } catch (error) {
    if (!error?.status) throw error;
    return reply({ ok: false, error: error.code }, error.status);
  }
}
