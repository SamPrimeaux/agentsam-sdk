/**
 * Signed account assertion for the AgentSam sandbox Worker.
 *
 * Local Studio (the account authority) mints a short-lived HMAC assertion
 * naming exactly one account; this Worker verifies it on every request and
 * derives the per-account sandbox id from it. The shared secret lives only
 * in the two Workers' secret stores — never in the container, never in a
 * browser. A caller-supplied account id without a valid signature is
 * rejected, so one account can never address another account's sandbox.
 *
 * Wire format: v1.<base64url(payload-json)>.<base64url(hmac-sha256)>
 * Payload: { account_id, sandbox_id, aud, iat, exp } (seconds).
 */

export const ASSERTION_HEADER = 'x-agentsam-account-assertion';
export const ASSERTION_AUDIENCE = 'agentsam-sandbox-worker';
export const MAX_ASSERTION_TTL_SECONDS = 300;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function clean(value) { return value == null ? '' : String(value).trim(); }

export function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(text) {
  const normalized = clean(text).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Deterministic per-account sandbox id; the raw account id never routes. */
export async function sandboxIdForAccount(accountId) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`agentsam-sandbox:${clean(accountId)}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `acct-${hex.slice(0, 32)}`;
}

export async function mintAccountAssertion(secret, accountId, options = {}) {
  const account = clean(accountId);
  if (!clean(secret)) throw Object.assign(new Error('sandbox_bridge_secret_missing'), { code: 'sandbox_bridge_secret_missing' });
  if (!account) throw Object.assign(new Error('sandbox_account_required'), { code: 'sandbox_account_required' });
  const now = Number(options.nowSeconds) || Math.floor(Date.now() / 1000);
  const ttl = Math.min(Math.max(Number(options.ttlSeconds) || 120, 10), MAX_ASSERTION_TTL_SECONDS);
  const payload = {
    account_id: account,
    sandbox_id: options.sandboxId || await sandboxIdForAccount(account),
    aud: ASSERTION_AUDIENCE,
    iat: now,
    exp: now + ttl,
  };
  const body = `v1.${base64UrlEncode(encoder.encode(JSON.stringify(payload)))}`;
  return `${body}.${base64UrlEncode(await hmac(secret, body))}`;
}

/**
 * Verify an assertion. Returns { accountId, sandboxId } or throws an error
 * with a stable `code`. Expiry, audience and the account→sandbox binding
 * are all checked; a valid signature for another account's sandbox fails.
 */
export async function verifyAccountAssertion(secret, assertion, options = {}) {
  const fail = (code) => { throw Object.assign(new Error(code), { code, status: 401 }); };
  if (!clean(secret)) fail('sandbox_bridge_secret_missing');
  const parts = clean(assertion).split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') fail('sandbox_assertion_invalid');
  const body = `${parts[0]}.${parts[1]}`;
  let presented;
  try { presented = base64UrlDecode(parts[2]); } catch { fail('sandbox_assertion_invalid'); }
  if (!timingSafeEqual(presented, await hmac(secret, body))) fail('sandbox_assertion_invalid');
  let payload;
  try { payload = JSON.parse(decoder.decode(base64UrlDecode(parts[1]))); } catch { fail('sandbox_assertion_invalid'); }
  const now = Number(options.nowSeconds) || Math.floor(Date.now() / 1000);
  if (payload?.aud !== ASSERTION_AUDIENCE) fail('sandbox_assertion_audience_invalid');
  if (!clean(payload?.account_id)) fail('sandbox_assertion_invalid');
  if (!Number.isFinite(payload?.exp) || payload.exp <= now) fail('sandbox_assertion_expired');
  if (!Number.isFinite(payload?.iat) || payload.iat > now + 60 || payload.exp - payload.iat > MAX_ASSERTION_TTL_SECONDS) {
    fail('sandbox_assertion_invalid');
  }
  const expectedSandboxId = await sandboxIdForAccount(payload.account_id);
  if (clean(payload.sandbox_id) !== expectedSandboxId) fail('sandbox_assertion_sandbox_mismatch');
  return { accountId: clean(payload.account_id), sandboxId: expectedSandboxId };
}
