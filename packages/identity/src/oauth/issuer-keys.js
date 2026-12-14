/**
 * Issuer-owned RS256 key lifecycle. Storage is injected and must be protected,
 * durable and compare-and-swap capable. No app, plugin, domain or env defaults.
 * Only trusted deployment code may call provision/rotate; never expose these
 * operations as ordinary OAuth or MCP tools.
 */
const enc = new TextEncoder();
const kid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
function publicOf(key) {
  const { kty, n, e } = key.privateJwk || {};
  if (kty !== 'RSA' || !n || !e || !key.kid) throw new Error('issuer_key_invalid');
  return { kty, n, e, kid: key.kid, alg: 'RS256', use: 'sig' };
}
export async function generateIssuerSigningKey({ kid: id = kid() } = {}) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: 'SHA-256' }, true, ['sign','verify']);
  return { kid: id, privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}
export async function importIssuerSigningKey(key, prior = []) {
  const jwk = typeof key?.privateJwk === 'string' ? JSON.parse(key.privateJwk) : key?.privateJwk;
  const active = { kid: key?.kid, privateJwk: jwk };
  const publicKey = publicOf(active);
  const signingKey = await crypto.subtle.importKey('jwk', { ...jwk, alg:'RS256' }, { name:'RSASSA-PKCS1-v1_5',hash:'SHA-256' }, false, ['sign']);
  const keys = [publicKey, ...prior.map(({ kty,n,e,kid }) => ({ kty,n,e,kid,alg:'RS256',use:'sig' }))];
  return { signingKey, activeKid: active.kid, publicJwks: { keys } };
}
export function createIssuerKeyManager({ issuer, store, now = () => Math.floor(Date.now()/1000), retainSeconds = 4200 } = {}) {
  if (typeof issuer !== 'string' || !issuer || !store?.read || !store?.create || !store?.replace) throw new Error('issuer_key_manager_requires_store');
  if (!Number.isSafeInteger(retainSeconds) || retainSeconds < 3900) throw new Error('issuer_key_retention_too_short');
  const check = (record) => {
    if (record?.ring?.version !== 1 || record.ring.issuer !== issuer || !record.ring.active || !Array.isArray(record.ring.previous)) throw new Error('issuer_keyring_invalid');
    return record;
  };
  async function provision() {
    const existing = await store.read();
    if (existing) return check(existing);
    const ring = { version:1, issuer, active: await generateIssuerSigningKey(), previous:[] };
    await store.create(ring);
    // A concurrent initializer may have won; always read the durable winner.
    return check(await store.read());
  }
  async function resolve({ provisionIfMissing = false } = {}) {
    const record = await store.read() || (provisionIfMissing ? await provision() : null);
    if (!record) throw new Error('issuer_key_not_provisioned');
    const {ring} = check(record);
    const prior = ring.previous.filter(k => k.retainUntil > now()).map(k => k.publicJwk);
    return { ...await importIssuerSigningKey(ring.active, prior), revision: record.revision };
  }
  async function rotate({ expectedKid } = {}) {
    const current = check(await store.read());
    if (!expectedKid || current.ring.active.kid !== expectedKid) throw new Error('issuer_key_rotation_conflict');
    const t = now();
    const ring = { ...current.ring, active: await generateIssuerSigningKey(),
      previous: [...current.ring.previous.filter(k => k.retainUntil > t),
        { publicJwk: publicOf(current.ring.active), retainUntil: t + retainSeconds }] };
    if (!await store.replace(current.revision, ring)) throw new Error('issuer_key_rotation_conflict');
    return resolve();
  }
  return Object.freeze({ provision, resolve, rotate });
}
