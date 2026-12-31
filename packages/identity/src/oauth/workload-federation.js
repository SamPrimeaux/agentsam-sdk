/**
 * RFC 8693 workload token exchange. Policy is an explicit deployment-owned
 * mapping, never a request-selected account, root, signing key, URL or scope.
 * Uses the existing issuer key/JWKS and delegates AgentSam credential custody
 * and minting to the host's canonical authority. No persistence of bearer values.
 */
import { OAuthError } from './oauth-error.js';
import { readClientAssertion, verifyRsaJwtSignature } from './client-assertion.js';

export const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const JWT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt';
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

const enc = new TextEncoder();
const segment = value => btoa(String.fromCharCode(...enc.encode(JSON.stringify(value))))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const nowUnix = () => Math.floor(Date.now() / 1000);
const str = (s, max = 512) => typeof s === 'string' && s.length > 0 && s.length <= max && !/\s/.test(s);
const deny = () => new OAuthError('invalid_grant', 'workload identity is not authorized', 400);
const invalid = () => new OAuthError('invalid_request', 'invalid workload token exchange parameters', 400);
const unavailable = () => new OAuthError('temporarily_unavailable', 'workload exchange is unavailable', 503);
const maxTtl = n => Number.isSafeInteger(n) && n >= 1 && n <= 300;
const exactAudience = (claim, aud) => claim === aud || (Array.isArray(claim) && claim.length === 1 && claim[0] === aud);

const TRUSTED_ISSUERS = Object.freeze({
  'https://token.actions.githubusercontent.com': 'https://token.actions.githubusercontent.com/.well-known/jwks',
  'https://accounts.google.com': 'https://www.googleapis.com/oauth2/v3/certs',
});
const isGithub = iss => iss === 'https://token.actions.githubusercontent.com';
const isGoogle = iss => iss === 'https://accounts.google.com';

function cleanInbound(r) {
  if (!r || !Object.hasOwn(TRUSTED_ISSUERS, r.issuer) || !str(r.subject) || !str(r.audience)
      || !str(r.accountId) || !str(r.parentCredentialId) || !maxTtl(r.ttlSeconds)
      || !Array.isArray(r.scopes) || !r.scopes.length || r.scopes.some(s => !str(s) || s.includes('*'))
      || !str(r.subjectType) || !['account','repo','instance','connection'].includes(r.subjectType)
      || !str(r.subjectId)
      || (isGoogle(r.issuer) && !/^\d+$/.test(r.subject))) throw new Error('workload_inbound_mapping_invalid');
  const claims = r.claims || {};
  if (typeof claims !== 'object' || Array.isArray(claims) || Object.entries(claims).some(([k,v]) => !str(k) || !str(v))
      || (isGithub(r.issuer) && (!/^\d+$/.test(claims.repository_id || '') || !/^\d+$/.test(claims.repository_owner_id || '')))
      || (isGoogle(r.issuer) && !/^[^@]+@[^@]+\.gserviceaccount\.com$/.test(claims.email || '')))
    throw new Error('workload_inbound_claims_invalid');
  return Object.freeze({ ...r, scopes: [...new Set(r.scopes)], claims: Object.freeze({...claims}) });
}

function cleanOutbound(r, issuer) {
  if (!r || !str(r.accountId) || !str(r.credentialId) || !str(r.subject) || !r.subject.startsWith('workload:')
      || !str(r.audience) || r.audience === issuer || r.audience.startsWith(issuer + '/')
      || !maxTtl(r.ttlSeconds)) throw new Error('workload_outbound_mapping_invalid');
  try {
    if (new URL(r.audience).host === new URL(issuer).host) throw new Error('workload_outbound_mapping_invalid');
  } catch(e) { if (e?.message === 'workload_outbound_mapping_invalid') throw e; }
  return Object.freeze({...r});
}

function unique(rules, key) {
  if (new Set(rules.map(key)).size !== rules.length) throw new Error('workload_mapping_ambiguous');
}

/**
 * Only a configured host may construct this function. Pinned provider keys,
 * exact subject/audience/claim mapping, delegation ceilings, and bounded TTL
 * are required. Google tokens lacking jti are reusable until expiry by design;
 * GitHub tokens must be consumed exactly once using the existing nonce store.
 */
export function createWorkloadTokenExchange({
  issuer, signingKey, activeKid, inbound = [], outbound = [],
  authenticateService, mintDelegatedCredential, fetchJwks, consumeAssertion, now = nowUnix,
} = {}) {
  if (!str(issuer) || !issuer.startsWith('https://')) throw new Error('workload_issuer_required');
  if (!Array.isArray(inbound) || !Array.isArray(outbound)) throw new Error('workload_mappings_invalid');
  const inboundRules = inbound.map(cleanInbound), outboundRules = outbound.map(r => cleanOutbound(r, issuer));
  unique(inboundRules, r => JSON.stringify([r.issuer, r.subject, r.audience]));
  unique(outboundRules, r => JSON.stringify([r.credentialId, r.audience]));
  // Each external subject is unique within the issuer and audience, even across accounts.
  unique(outboundRules, r => JSON.stringify([r.subject, r.audience]));
  if (inboundRules.length && (typeof fetchJwks !== 'function' || typeof mintDelegatedCredential !== 'function'
      || (inboundRules.some(r => isGithub(r.issuer)) && typeof consumeAssertion !== 'function')))
    throw new Error('workload_inbound_adapters_required');
  if (outboundRules.length && (typeof authenticateService !== 'function' || !str(activeKid)
      || signingKey?.type !== 'private' || signingKey.algorithm?.name !== 'RSASSA-PKCS1-v1_5'
      || signingKey.algorithm.hash?.name !== 'SHA-256' || signingKey.algorithm.modulusLength < 2048
      || !signingKey.usages.includes('sign'))) throw new Error('workload_outbound_adapters_required');

  async function issueOutbound(p) {
    if (!p.subject_token.startsWith('brk_') || p.scope !== undefined) throw deny();
    let principal;
    try { principal = await authenticateService(p.subject_token); } catch { throw unavailable(); }
    if (!principal?.id || !principal.accountId) throw deny();
    const mapping = outboundRules.find(r => r.accountId === principal.accountId && r.credentialId === principal.id && r.audience === p.audience);
    if (!mapping) throw deny();
    const issued = now();
    if (principal.expiresAtUnix !== null && !Number.isSafeInteger(principal.expiresAtUnix)) throw unavailable();
    const ttl = Math.min(mapping.ttlSeconds, principal.expiresAtUnix === null ? mapping.ttlSeconds : principal.expiresAtUnix-issued);
    if (ttl <= 0) throw deny();
    const claims = { iss:issuer, aud:mapping.audience, sub:mapping.subject, iat:issued,
      exp:issued+ttl, jti:crypto.randomUUID(), token_use:'workload' };
    const input = segment({alg:'RS256', typ:'JWT', kid:activeKid})+'.'+segment(claims);
    let signature;
    try { signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, enc.encode(input)); }
    catch { throw unavailable(); }
    return {access_token:input+'.'+b64(new Uint8Array(signature)), issued_token_type:JWT_TOKEN_TYPE, token_type:'Bearer', expires_in:ttl};
  }

  async function exchangeInbound(p) {
    if (p.audience !== issuer) throw deny();
    let parsed;
    try { parsed = readClientAssertion(p.subject_token); } catch { throw deny(); }
    const c = parsed.claims, t = now();
    // Google service-account identity tokens are normally valid for one hour;
    // GitHub Actions tokens for minutes. Bound issued credentials by both.
    if (!c || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || c.iat > t+30
        || c.exp <= t || c.exp <= c.iat || c.exp-c.iat > 3600
        || (c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > t || c.nbf >= c.exp))) throw deny();
    const r = inboundRules.find(rule => rule.issuer === c.iss && rule.subject === c.sub && exactAudience(c.aud, rule.audience));
    if (!r || r.issuer === issuer || Object.entries(r.claims).some(([k,v]) => c[k] !== v)
        || (isGithub(r.issuer) && !str(c.jti, 256))
        || (isGoogle(r.issuer) && (c.azp !== c.sub || c.email_verified !== true))) throw deny();
    const scopes = p.scope === undefined ? r.scopes : [...new Set(p.scope.split(/\s+/).filter(Boolean))];
    if (!scopes.length || scopes.some(s => !r.scopes.includes(s))) throw new OAuthError('invalid_scope','scope exceeds workload mapping',400);
    let doc;
    try { doc = await fetchJwks(TRUSTED_ISSUERS[r.issuer]); } catch { throw unavailable(); }
    try { await verifyRsaJwtSignature(parsed, doc); } catch { throw deny(); }
    const verifiedAt = now(), ttl = Math.min(r.ttlSeconds, c.exp-verifiedAt);
    if (ttl <= 0) throw deny();
    if (isGithub(r.issuer)) {
      // Namespace away from RFC7523 and across issuer deployments. Do not use
      // account/root identifiers in the digest: one assertion cannot authorize twice.
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(
        ['identity.workload-assertion.v1',issuer,r.issuer,c.jti]
      ))))].map(x=>x.toString(16).padStart(2,'0')).join('');
      let fresh;
      try { fresh = await consumeAssertion({digest,issuer,expiresAt:c.exp,now:verifiedAt}); } catch { throw unavailable(); }
      if (!fresh) throw deny();
    }
    let minted;
    try {
      minted = await mintDelegatedCredential({ accountId:r.accountId,parentCredentialId:r.parentCredentialId,
        scopes,subjectType:r.subjectType,subjectId:r.subjectId,ttlSeconds:ttl,absoluteExpirationCeiling:c.exp,name:'Federated workload' });
    } catch (e) { if (e?.status === 400 || e?.status === 403 || e?.status === 404) throw deny(); throw unavailable(); }
    const expires = Number(minted?.expires_at_unix);
    if (!str(minted?.secret_once,1024) || !minted.secret_once.startsWith('brk_') || !Number.isSafeInteger(expires)
        || expires<=now() || expires>c.exp || !Array.isArray(minted.scopes) || !scopes.every(s=>minted.scopes.includes(s))
        || minted.scopes.some(s=>!scopes.includes(s))) throw unavailable();
    return {access_token:minted.secret_once,issued_token_type:ACCESS_TOKEN_TYPE,token_type:'Bearer',
      expires_in:expires-now(),scope:minted.scopes.join(' ')};
  }

  return async function exchange(p={}, ctx={}) {
    const allowed = new Set(['grant_type','subject_token','subject_token_type','requested_token_type','audience','scope']);
    if (ctx.authorization || Object.keys(p).some(k => !allowed.has(k)) || p.grant_type !== TOKEN_EXCHANGE_GRANT
        || !str(p.subject_token,16384) || !str(p.audience)
        || (p.scope !== undefined && (typeof p.scope !== 'string' || p.scope.length>4096))) throw invalid();
    if (p.subject_token_type===ACCESS_TOKEN_TYPE && p.requested_token_type===JWT_TOKEN_TYPE) return issueOutbound(p);
    if (p.subject_token_type===JWT_TOKEN_TYPE && p.requested_token_type===ACCESS_TOKEN_TYPE) return exchangeInbound(p);
    throw invalid();
  };
}
