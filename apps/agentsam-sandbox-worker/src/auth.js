/**
 * Account assertion for the AgentSam sandbox Worker.
 *
 * Trust boundary is the Cloudflare service binding, not a shared secret:
 * this Worker has no public route (`workers_dev: false`, no routes), so
 * the only callers are Workers in the same Cloudflare account that the
 * operator explicitly bound to it — Local Studio, the account authority.
 * AGENTSAM_BRIDGE_KEY is a credential issued to users/agents; it is never
 * spread between platform Workers just to connect them.
 *
 * Local Studio resolves the account from its authenticated session, then
 * sends a short-lived assertion naming exactly one account. This Worker
 * validates audience, expiry and the account→sandbox binding and derives
 * the per-account sandbox id, so a request can only ever address the
 * sandbox of the account Local Studio authenticated. The assertion is a
 * claim inside the private binding, not a credential: it is worthless
 * outside it because there is no public way to present it.
 *
 * Wire format: v1.<base64url(payload-json)>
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

/** Deterministic per-account sandbox id; the raw account id never routes. */
export async function sandboxIdForAccount(accountId) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`agentsam-sandbox:${clean(accountId)}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `acct-${hex.slice(0, 32)}`;
}

export async function mintAccountAssertion(accountId, options = {}) {
  const account = clean(accountId);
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
  return `v1.${base64UrlEncode(encoder.encode(JSON.stringify(payload)))}`;
}

/**
 * Validate an assertion received over the service binding. Returns
 * { accountId, sandboxId } or throws an error with a stable `code`.
 * Expiry, audience and the account→sandbox binding are all checked; an
 * assertion naming another account's sandbox fails.
 */
export async function verifyAccountAssertion(assertion, options = {}) {
  const fail = (code) => { throw Object.assign(new Error(code), { code, status: 401 }); };
  const parts = clean(assertion).split('.');
  if (parts.length !== 2 || parts[0] !== 'v1') fail('sandbox_assertion_invalid');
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
