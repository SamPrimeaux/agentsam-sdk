/**
 * Data-driven single sign-on against any OpenID Connect provider.
 * A provider is configuration supplied by the host: nothing here names a vendor.
 */
export const SSO_PATH_PREFIX = '/api/oauth/sso/';

export function parseSsoPath(path) {
  const match = /^\/api\/oauth\/sso\/([A-Za-z0-9_-]{1,64})\/(start|callback)$/.exec(path);
  return match ? { id: match[1], action: match[2] } : null;
}

function isHttps(value) {
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}

/** Returns OAuth credentials for the router, or null when the row is unusable. */
export function ssoCredentials(definition, { id, origin }) {
  const { clientId, clientSecret, authUrl, tokenUrl, userInfoUrl } = definition || {};
  // A public client has no secret; PKCE protects its code exchange.
  if (!clientId || ![authUrl, tokenUrl, userInfoUrl].every(isHttps)) return null;
  return {
    lane: 'sso', clientId, clientSecret,
    redirectUri: `${origin}${SSO_PATH_PREFIX}${id}/callback`,
    // A host may supply fetch, e.g. to dispatch to an issuer served by itself.
    sso: { authUrl, tokenUrl, userInfoUrl, scopes: definition.scopes || [], fetch: definition.fetch },
  };
}

export function ssoAuthorizationUrl(creds, { state, codeChallenge }) {
  const url = new URL(creds.sso.authUrl);
  const scopes = [...new Set(['openid', 'email', 'profile', ...creds.sso.scopes])];
  for (const [key, value] of Object.entries({
    client_id: creds.clientId, redirect_uri: creds.redirectUri, response_type: 'code',
    scope: scopes.join(' '), state, code_challenge: codeChallenge, code_challenge_method: 'S256',
  })) url.searchParams.set(key, value);
  return url.toString();
}

export async function exchangeSsoCode(creds, { code, codeVerifier }, fetchImpl = creds.sso.fetch || fetch) {
  const res = await fetchImpl(creds.sso.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, code_verifier: codeVerifier,
      client_id: creds.clientId, redirect_uri: creds.redirectUri,
      ...(creds.clientSecret ? { client_secret: creds.clientSecret } : {}),
    }),
    redirect: 'manual',
  });
  return res.ok ? res.json() : null;
}

export async function fetchSsoProfile(creds, accessToken, fetchImpl = creds.sso.fetch || fetch) {
  const res = await fetchImpl(creds.sso.userInfoUrl, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    redirect: 'manual',
  });
  return res.ok ? res.json() : null;
}
