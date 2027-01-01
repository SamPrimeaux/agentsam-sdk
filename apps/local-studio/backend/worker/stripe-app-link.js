/**
 * Link codes pair a Stripe account with an AgentSam account. A signed-in
 * AgentSam user generates one and types it into the Stripe app, so there is no
 * link for anyone to be tricked into opening. Codes expire and work once.
 */
const encoder = new TextEncoder();
const TTL_SECONDS = 600;

const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

async function mac(secret, value) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(`agentsam-link:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64url(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

export async function createLinkCode(secret, accountId, now = Math.floor(Date.now() / 1000)) {
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(12)));
  const payload = `${accountId}.${now + TTL_SECONDS}.${nonce}`;
  return { code: `${payload}.${await mac(secret, payload)}`, expires_at: now + TTL_SECONDS };
}

export async function readLinkCode(secret, code, now = Math.floor(Date.now() / 1000)) {
  const parts = String(code || '').trim().split('.');
  if (parts.length !== 4) return null;
  const [accountId, expires, nonce, signature] = parts;
  const expected = await mac(secret, `${accountId}.${expires}.${nonce}`);
  if (signature.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0 || !(Number(expires) > now)) return null;
  return { accountId, nonce };
}
