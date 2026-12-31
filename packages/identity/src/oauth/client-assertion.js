/** RFC 7523 / RFC 10070 client authentication. No grant issuance or account authority here. */
import { OAuthError } from './oauth-error.js';

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const enc = new TextEncoder();
const reject = () => new OAuthError('invalid_client', 'client authentication failed', 401);
const decode = (value) => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw reject();
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
};
const parse = (value) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(value)));
export function readClientAssertion(assertion) {
  try {
    if (typeof assertion !== 'string' || assertion.length > 16384) throw reject();
    const parts = assertion.split('.');
    if (parts.length !== 3) throw reject();
    return { header: parse(parts[0]), claims: parse(parts[1]), signature: decode(parts[2]), input: enc.encode(parts[0] + '.' + parts[1]) };
  } catch { throw reject(); }
}
/** Verify a JWT against a trusted, already resolved key set; never follow token-supplied URLs. */
export async function verifyRsaJwtSignature(parsed, doc) {
  const { header: h, signature, input } = parsed;
  if (h?.alg !== 'RS256' || typeof h.kid !== 'string' || !h.kid || h.kid.length > 256
      || h.crit !== undefined || h.jku !== undefined || h.jwk !== undefined || h.x5u !== undefined) throw reject();
  if (!Array.isArray(doc?.keys) || doc.keys.length > 64) throw reject();
  const matches = doc.keys.filter(k => k?.kid === h.kid);
  if (matches.length !== 1) throw reject();
  const j = matches[0];
  if (j.kty !== 'RSA' || (j.alg && j.alg !== 'RS256') || (j.use && j.use !== 'sig')
      || (j.key_ops && (!Array.isArray(j.key_ops) || !j.key_ops.includes('verify')))
      || j.d !== undefined || typeof j.n !== 'string' || decode(j.n).length < 256
      || decode(j.n).length > 1024) throw reject();
  const key = await crypto.subtle.importKey('jwk', { kty:'RSA', n:j.n, e:j.e, alg:'RS256', ext:true }, { name:'RSASSA-PKCS1-v1_5', hash:'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, input)) throw reject();
  return true;
}
export async function verifyClientAssertion({ parsed, client, issuer, now, fetchJwks, consume }) {
  try {
    const { header: h, claims: c } = parsed;
    const t = now();
    if (h?.alg !== 'RS256' || typeof h.kid !== 'string' || !h.kid || h.kid.length > 256
        || h.crit !== undefined || h.jku !== undefined || h.jwk !== undefined || h.x5u !== undefined
        || c?.iss !== client.clientId || c.sub !== client.clientId
        || !(c.aud === issuer || (Array.isArray(c.aud) && c.aud.length === 1 && c.aud[0] === issuer))
        || !Number.isSafeInteger(c.exp) || c.exp <= t || c.exp > t + 300
        || (c.iat !== undefined && (!Number.isSafeInteger(c.iat) || c.iat > t + 30 || c.iat < t - 300 || c.iat >= c.exp))
        || (c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > t || c.nbf >= c.exp))
        || typeof c.jti !== 'string' || !c.jti || c.jti.length > 256) throw reject();
    await verifyRsaJwtSignature(parsed, await fetchJwks(client));
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(JSON.stringify([issuer, client.clientId, c.jti]))))].map(b => b.toString(16).padStart(2,'0')).join('');
    const verifiedAt = now();
    if (c.exp <= verifiedAt) throw reject();
    let fresh;
    try { fresh = await consume({ digest, issuer, clientId:client.clientId, expiresAt:c.exp, now:verifiedAt }); }
    catch { throw new OAuthError('temporarily_unavailable', 'client authentication could not be recorded', 503); }
    if (!fresh) throw reject();
  } catch (e) {
    if (e?.status === 503) throw e;
    throw reject();
  }
}
