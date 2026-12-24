/**
 * Canonical AgentSam identity/auth environment contract.
 *
 * Browser login sessions and reusable API credentials are intentionally
 * separate: login sessions are opaque, machine-local session state while
 * AGENTSAM_API_KEY is an explicit delegated account credential.
 *
 * Namespaces (do not collapse):
 *   PLATFORM issuer  → IAM_OAUTH_ISSUER (account API)
 *   APP host         → agentsam.app.json hosts[] (e.g. local-studio)
 * Never treat Local Studio host origin as an alias of IAM_OAUTH_ISSUER.
 */

export const AGENTSAM_AUTH_ENV = Object.freeze({
  hostOrigin: 'AGENTSAM_HOST_ORIGIN',
  iamIssuer: 'IAM_OAUTH_ISSUER',
  iamOrigin: 'IAM_ORIGIN',
  iamClientId: 'IAM_CLIENT_ID',
  iamClientSecret: 'IAM_CLIENT_SECRET',
  apiKey: 'AGENTSAM_API_KEY',
  bridgeKey: 'AGENTSAM_BRIDGE_KEY',
  googleClientId: 'GOOGLE_CLIENT_ID',
  googleClientSecret: 'GOOGLE_CLIENT_SECRET',
  googleAgentDesktopClientId: 'GOOGLE_AGENT_DESKTOP_CLIENT_ID',
  googleAgentDesktopClientSecret: 'GOOGLE_AGENT_DESKTOP_CLIENT_SECRET',
  googleDesktopClientId: 'GOOGLE_DESKTOP_CLIENT_ID',
  githubClientId: 'GITHUB_CLIENT_ID',
  githubClientSecret: 'GITHUB_CLIENT_SECRET',
  githubOAuthClientId: 'GITHUB_OAUTH_CLIENT_ID',
  githubOAuthClientSecret: 'GITHUB_OAUTH_CLIENT_SECRET',
  githubOAuthRedirectUri: 'GITHUB_OAUTH_REDIRECT_URI',
  cloudflareOauthClientId: 'CLOUDFLARE_OAUTH_CLIENT_ID',
  cloudflareOauthClientSecret: 'CLOUDFLARE_OAUTH_CLIENT_SECRET',
});

/**
 * Hosted AgentSam platform compatibility issuer — not an APP host and never a
 * portable Local Studio default. Portable apps use packages/identity locally
 * unless an installation explicitly selects a remote IAM adapter.
 */
export const PLATFORM_ACCOUNT_ISSUER = 'https://inneranimalmedia.com';

/**
 * Canonical hosted AgentSam installation (Sam decision 2026-12-24).
 * `agentsam login` sends people here by default; a self-hosted installation
 * overrides with --host or AGENTSAM_HOST_ORIGIN. Desktop/agent/web are doors
 * into the same account (au_*); each door gets its own scoped session/grant.
 * This is the APP host, never an alias of the IAM issuer above.
 */
export const CANONICAL_AGENTSAM_HOST_ORIGIN = 'https://agentsam.inneranimalmedia.com';
export const CANONICAL_AGENTSAM_LOGIN_URL = 'https://agentsam.inneranimalmedia.com/auth/login?next=/agentsam';
export const CANONICAL_AGENTSAM_SIGNUP_URL = 'https://agentsam.inneranimalmedia.com/auth/signup?next=%2Fagentsam';

export const AGENTSAM_AUTH_CONTRACT = Object.freeze({
  version: 2,
  authority: 'agentsam-sdk',
  iam: Object.freeze({
    issuer: AGENTSAM_AUTH_ENV.iamIssuer,
    origin: AGENTSAM_AUTH_ENV.iamOrigin,
    clientId: AGENTSAM_AUTH_ENV.iamClientId,
    clientSecret: AGENTSAM_AUTH_ENV.iamClientSecret,
    defaultIssuer: PLATFORM_ACCOUNT_ISSUER,
  }),
  apiKey: Object.freeze({
    env: AGENTSAM_AUTH_ENV.apiKey,
    tokenPrefix: 'aak_',
    authorizationScheme: 'Bearer',
    subject: 'account/delegated',
    durableStore: 'agentsam_api_credentials',
  }),
  browserSession: Object.freeze({
    storage: '~/.agentsam/auth/session.json',
    subject: 'interactive/user',
    reusableApiCredential: false,
  }),
  host: Object.freeze({
    env: AGENTSAM_AUTH_ENV.hostOrigin,
    defaultOrigin: CANONICAL_AGENTSAM_HOST_ORIGIN,
    loginUrl: CANONICAL_AGENTSAM_LOGIN_URL,
    signupUrl: CANONICAL_AGENTSAM_SIGNUP_URL,
  }),
  bridge: Object.freeze({
    env: AGENTSAM_AUTH_ENV.bridgeKey,
    subject: 'machine/integration',
    userAuth: false,
  }),
});

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function normalizeOrigin(value) {
  return clean(value).replace(/\/+$/, '');
}

/**
 * Resolve PLATFORM account issuer.
 * Order: explicit → IAM_OAUTH_ISSUER → IAM_ORIGIN → PLATFORM_ACCOUNT_ISSUER.
 * Does not read APP host origins.
 */
export function resolveIamIssuer(env = {}, explicit = '') {
  return normalizeOrigin(explicit || env?.IAM_OAUTH_ISSUER || env?.IAM_ORIGIN || '')
    || PLATFORM_ACCOUNT_ISSUER;
}

/** @deprecated Use resolveIamIssuer. Same resolution order as issuer. */
export function resolveIamOrigin(env = {}, explicit = '') {
  return resolveIamIssuer(env, explicit);
}

/** Resolve the reusable delegated account API credential. */
export function resolveApiKey(env = {}, explicit = '') {
  return clean(explicit || env?.AGENTSAM_API_KEY);
}

/** Resolve machine/integration bridge credential. No account API-key alias is accepted. */
export function resolveBridgeKey(env = {}, explicit = '') {
  return clean(explicit || env?.AGENTSAM_BRIDGE_KEY);
}

export function isApiKey(value) {
  return clean(value).startsWith(AGENTSAM_AUTH_CONTRACT.apiKey.tokenPrefix);
}

/** Build the public bearer header for an AgentSam account API key. */
export function buildApiAuthorizationHeaders(key, headers = {}) {
  const resolved = clean(key);
  if (!isApiKey(resolved)) throw new Error('AGENTSAM_API_KEY_required');
  return {
    ...headers,
    Authorization: `Bearer ${resolved}`,
  };
}

/**
 * Resolve the AgentSam installation host origin.
 * Order: explicit (--host) -> AGENTSAM_HOST_ORIGIN -> canonical hosted host.
 * Self-hosters set the override; nobody is forced onto Sam's host, and nobody
 * has to pick a host to log in. Invalid overrides fail closed.
 */
export function resolveAgentsamHostOrigin(env = {}, explicit = '') {
  const raw = clean(explicit || env?.AGENTSAM_HOST_ORIGIN || '');
  if (!raw) return CANONICAL_AGENTSAM_HOST_ORIGIN;
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error('agentsam_host_origin_invalid'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('agentsam_host_origin_invalid');
  return parsed.origin;
}

function buildAgentsamAuthUrl(pathname, options = {}) {
  const origin = resolveAgentsamHostOrigin(options.env || {}, options.hostOrigin || '');
  const next = clean(options.next || '/agentsam');
  if (!next.startsWith('/') || next.startsWith('//')) throw new Error('agentsam_auth_next_invalid');
  // Canonical form keeps next=/agentsam readable (signup constant uses %2F;
  // both decode identically). encodeURI preserves path slashes.
  return `${origin}${pathname}?next=${encodeURI(next)}`;
}

/** Canonical login page for the selected installation (default next=/agentsam). */
export function buildAgentsamLoginUrl(options = {}) {
  return buildAgentsamAuthUrl('/auth/login', options);
}

/** Canonical signup page for new users on the selected installation. */
export function buildAgentsamSignupUrl(options = {}) {
  return buildAgentsamAuthUrl('/auth/signup', options);
}
