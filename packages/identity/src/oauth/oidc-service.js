/**
 * Portable OIDC authorization-code response primitives.
 *
 * The host owns authentication, consent, atomic code redemption and
 * resource-bound access token verification. Only verified grant context
 * may enter this service. No application, database or issuer defaults.
 */
const encoder = new TextEncoder();
const scopes = value => new Set(Array.isArray(value) ? value : String(value || '').split(/\s+/));
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const segment = value => b64url(encoder.encode(JSON.stringify(value)));
const fail = code => { throw new Error(code); };
const json = (body, status = 200, headers = {}) => Response.json(body, {status, headers: {'cache-control':'no-store', ...headers}});
function httpsUrl(value, label, issuer = false) {
  if (typeof value !== 'string' || !value) fail(label);
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || (issuer && u.search)) fail(label);
  return value;
}
function publicKey(jwk) {
  if (jwk?.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string' ||
      typeof jwk.kid !== 'string' || !jwk.kid || (jwk.alg && jwk.alg !== 'RS256') ||
      (jwk.use && jwk.use !== 'sig')) fail('oidc_invalid_public_key');
  return {kty:'RSA', n:jwk.n, e:jwk.e, kid:jwk.kid, alg:'RS256', use:'sig'};
}
function profileClaims(grant, profile) {
  const granted = scopes(grant.scopes);
  const result = {sub:grant.subject};
  if (granted.has('profile') && typeof profile?.name === 'string') result.name = profile.name;
  if (granted.has('email') && typeof profile?.email === 'string') {
    result.email = profile.email;
    if (typeof profile.emailVerified === 'boolean') result.email_verified = profile.emailVerified;
  }
  return result;
}
export async function createOidcService({
  issuer, resource, authorizationEndpoint, tokenEndpoint, userinfoEndpoint, jwksUri,
  signingKey, activeKid, publicJwks, verifyAccessToken, loadProfile,
  now = () => Math.floor(Date.now()/1000), ttlSeconds = 300,
  // Extra sign-in-only audiences that may receive ID tokens and call userinfo.
  identityResources = [],
} = {}) {
  httpsUrl(issuer, 'oidc_issuer_required', true);
  httpsUrl(resource, 'oidc_resource_required');
  for (const endpoint of [authorizationEndpoint, tokenEndpoint, userinfoEndpoint, jwksUri]) {
    httpsUrl(endpoint, 'oidc_endpoint_required');
  }
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 3600) fail('oidc_invalid_ttl');
  if (typeof verifyAccessToken !== 'function' || typeof loadProfile !== 'function') fail('oidc_host_adapter_required');
  if (signingKey?.type !== 'private' || signingKey.algorithm?.name !== 'RSASSA-PKCS1-v1_5' ||
      signingKey.algorithm.hash?.name !== 'SHA-256' || signingKey.algorithm.modulusLength < 2048 ||
      !signingKey.usages.includes('sign')) fail('oidc_invalid_signing_key');
  if (!Array.isArray(publicJwks?.keys) || publicJwks.keys.length === 0) fail('oidc_public_keys_required');
  const keys = publicJwks.keys.map(publicKey);
  if (new Set(keys.map(k => k.kid)).size !== keys.length) fail('oidc_duplicate_kid');
  const active = keys.find(k => k.kid === activeKid);
  if (!active) fail('oidc_active_key_missing');
  // Prove the advertised public key matches the configured signing key.
  const verificationKey = await crypto.subtle.importKey('jwk', active, {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}, false, ['verify']);
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const proof = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, challenge);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', verificationKey, proof, challenge)) fail('oidc_signing_key_mismatch');
  identityResources.forEach((audience) => httpsUrl(audience, 'oidc_resource_required'));
  const audiences = new Set([resource, ...identityResources]);
  function validGrant(grant) {
    return grant?.issuer === issuer && audiences.has(grant.resource) &&
      typeof grant.subject === 'string' && grant.subject.length > 0 && grant.subject.length <= 255 &&
      typeof grant.accountId === 'string' && !!grant.accountId &&
      typeof grant.clientId === 'string' && !!grant.clientId;
  }
  return Object.freeze({
    discovery() {
      return {issuer, authorization_endpoint:authorizationEndpoint, token_endpoint:tokenEndpoint,
        userinfo_endpoint:userinfoEndpoint, jwks_uri:jwksUri, response_types_supported:['code'],
        grant_types_supported:['authorization_code'], subject_types_supported:['public'],
        id_token_signing_alg_values_supported:['RS256'], scopes_supported:['openid','profile','email'],
        token_endpoint_auth_methods_supported:['none'], code_challenge_methods_supported:['S256'],
        claims_supported:['iss','sub','aud','iat','exp','nonce','name','email','email_verified','auth_time']};
    },
    jwks() { return {keys:keys.map(k => ({...k}))}; },
    // Call only after atomic code redemption. Scope, nonce and authTime must
    // originate in the redeemed authorization, never the token request.
    async issueIdToken(grant) {
      if (!validGrant(grant)) fail('oidc_invalid_grant_context');
      if (!scopes(grant.scopes).has('openid')) return null;
      const issued = now();
      if (!Number.isSafeInteger(issued)) fail('oidc_invalid_clock');
      const claims = {iss:issuer, sub:grant.subject, aud:grant.clientId, iat:issued, exp:issued+ttlSeconds};
      if (grant.nonce !== undefined && grant.nonce !== null) {
        if (typeof grant.nonce !== 'string' || !grant.nonce || grant.nonce.length > 1024) fail('oidc_invalid_nonce');
        claims.nonce = grant.nonce;
      }
      if (grant.authTime !== undefined && grant.authTime !== null) {
        if (!Number.isSafeInteger(grant.authTime) || grant.authTime < 0 || grant.authTime > issued) fail('oidc_invalid_auth_time');
        claims.auth_time = grant.authTime;
      }
      const input = segment({alg:'RS256', typ:'JWT', kid:activeKid})+'.'+segment(claims);
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, encoder.encode(input));
      return input+'.'+b64url(new Uint8Array(sig));
    },
    async userinfo(request) {
      if (!['GET','POST'].includes(request.method)) return json({error:'method_not_allowed'},405,{allow:'GET, POST'});
      const token = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') || '')?.[1];
      const invalid = () => json({error:'invalid_token'},401,{'www-authenticate':'Bearer error="invalid_token"'});
      if (!token) return invalid();
      let grant;
      // With several audiences the grant's own audience is checked by validGrant.
      try { grant = await verifyAccessToken(token, identityResources.length ? {issuer} : {issuer, resource}); }
      catch { return invalid(); }
      if (!validGrant(grant) || grant.tokenType !== 'access' || !Number.isSafeInteger(grant.expiresAt) ||
          grant.expiresAt <= now() || grant.revoked === true) return invalid();
      if (!scopes(grant.scopes).has('openid')) return json({error:'insufficient_scope'},403,{'www-authenticate':'Bearer error="insufficient_scope", scope="openid"'});
      const profile = await loadProfile({subject:grant.subject, accountId:grant.accountId});
      if (!profile || profile.subject !== grant.subject || profile.accountId !== grant.accountId) return invalid();
      return json(profileClaims(grant,profile));
    }
  });
}
