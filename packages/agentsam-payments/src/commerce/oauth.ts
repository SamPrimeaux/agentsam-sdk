/** Link is a customer OAuth resource, NOT the merchant Stripe API. */
export const LINK_ISSUER = 'https://login.link.com';
export const LINK_RESOURCE = 'https://api.link.com';
export const LINK_SCOPES = {
  identity: 'userinfo:read',
  spend: 'payment_methods.agentic',
  sources: 'financial_insights.sources.read',
  balances: 'financial_insights.balances.read',
  transactions: 'financial_insights.transactions.read',
} as const;
export type LinkScope = typeof LINK_SCOPES[keyof typeof LINK_SCOPES];
export type FinancialAction = 'read_link_transactions' | 'read_external_transactions' | 'read_balances' | 'read_source_details';
const ACTION_SCOPE: Record<FinancialAction, LinkScope> = {
  read_link_transactions: LINK_SCOPES.transactions,
  read_external_transactions: LINK_SCOPES.transactions,
  read_balances: LINK_SCOPES.balances,
  read_source_details: LINK_SCOPES.sources,
};
export class CommerceError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code);
    this.name = 'CommerceError';
  }
}
export interface LinkConfig {
  clientId: string;
  clientSecret: string;
  publishableKey: string;
  redirectUri: string;
}
export interface LinkConsent {
  payments: boolean;
  financialActions: FinancialAction[];
}
export interface LinkGrant {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  scopes: string[];
  financialActions: FinancialAction[];
}
const validScope = new Set<string>(Object.values(LINK_SCOPES));
function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function hashLinkState(state: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))), v => v.toString(16).padStart(2, '0')).join('');
}
function checkConfig(config: LinkConfig) {
  let callback: URL;
  try { callback = new URL(config.redirectUri); } catch { throw new CommerceError('link_configuration_invalid', 503); }
  if (callback.protocol !== 'https:' || callback.pathname === '/' || callback.username || callback.password || callback.hash ||
      !config.clientId || !config.clientSecret || !/^pk_live_/.test(config.publishableKey)) throw new CommerceError('link_configuration_invalid', 503);
}
export async function beginLinkAuthorization(config: LinkConfig, consent: LinkConsent) {
  checkConfig(config);
  if (typeof consent.payments !== 'boolean' || !Array.isArray(consent.financialActions) ||
      consent.financialActions.some(a => !Object.hasOwn(ACTION_SCOPE, a))) throw new CommerceError('link_consent_invalid');
  const actions = [...new Set(consent.financialActions)];
  if (!consent.payments && !actions.length) throw new CommerceError('link_consent_empty');
  const scopes = [...new Set([LINK_SCOPES.identity, ...(consent.payments ? [LINK_SCOPES.spend] : []), ...actions.map(a => ACTION_SCOPE[a])])];
  const state = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = new URL('/auth', LINK_ISSUER);
  url.search = new URLSearchParams({
    key: config.publishableKey, client_id: config.clientId, redirect_uri: config.redirectUri,
    response_type: 'code', scope: scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256',
    ...(actions.length ? { authorization_details: JSON.stringify([{ type: 'source', actions }]) } : {}),
  }).toString();
  return { authorizeUrl: url.href, stateHash: await hashLinkState(state), verifier, scopes, actions, expiresAt: Math.floor(Date.now() / 1000) + 600 };
}
type TokenPayload = { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown; token_type?: unknown; authorization_details?: unknown; error?: unknown };
function parseGrant(payload: TokenPayload, prior?: LinkGrant): LinkGrant {
  const { access_token, refresh_token, expires_in, token_type } = payload;
  if (typeof access_token !== 'string' || !access_token || typeof refresh_token !== 'string' || !refresh_token ||
      (prior && refresh_token === prior.refresh_token) || typeof expires_in !== 'number' || !Number.isSafeInteger(expires_in) || expires_in <= 0 ||
      typeof token_type !== 'string' || token_type.toLowerCase() !== 'bearer') throw new CommerceError('link_token_response_invalid', 502);
  // Never infer initial grants from requested permissions. An omitted refresh scope is unchanged per OAuth.
  const scopes = (typeof payload.scope === 'string' ? [...new Set(payload.scope.split(/[\s,]+/).filter(s => validScope.has(s)))] : prior?.scopes ?? []).filter(s => !prior || prior.scopes.includes(s));
  const details = payload.authorization_details;
  const actions: FinancialAction[] = Array.isArray(details) ? details.flatMap(d =>
    d?.type === 'source' && Array.isArray(d.actions) ? d.actions.filter((a: unknown): a is FinancialAction => typeof a === 'string' && Object.hasOwn(ACTION_SCOPE, a)) : []) : prior?.financialActions ?? [];
  return { access_token, refresh_token, expires_at: Math.floor(Date.now() / 1000) + expires_in,
    scopes, financialActions: [...new Set(actions)].filter(a => scopes.includes(ACTION_SCOPE[a]) && (!prior || prior.financialActions.includes(a))) };
}
async function request(config: LinkConfig, endpoint: string, body: Record<string, string>, fetchImpl: typeof fetch) {
  checkConfig(config);
  let response: Response;
  try {
    response = await fetchImpl(new URL(endpoint, LINK_ISSUER), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + config.publishableKey, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ ...body, client_id: config.clientId, client_secret: config.clientSecret }),
    });
  } catch { throw new CommerceError('link_oauth_unavailable', 503); }
  const payload = await response.json().catch(() => ({})) as TokenPayload;
  if (!response.ok || payload.error) throw new CommerceError(payload.error === 'invalid_grant' ? 'link_reconnect_required' : 'link_oauth_failed', payload.error === 'invalid_grant' ? 401 : 502);
  return payload;
}
/** Host must atomically consume the account-bound state before calling this. */
export async function exchangeLinkCode(config: LinkConfig, code: string, verifier: string, fetchImpl = fetch) {
  if (!code || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) throw new CommerceError('link_callback_invalid');
  return parseGrant(await request(config, '/auth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: config.redirectUri }, fetchImpl));
}
/** Host must serialize refresh across isolates and persist the rotated credentials before returning. */
export async function refreshLinkGrant(config: LinkConfig, prior: LinkGrant, fetchImpl = fetch) {
  return parseGrant(await request(config, '/auth/token', { grant_type: 'refresh_token', refresh_token: prior.refresh_token }, fetchImpl), prior);
}
export async function revokeLinkGrant(config: LinkConfig, prior: LinkGrant, fetchImpl = fetch) {
  await request(config, '/auth/revoke', { token: prior.refresh_token, token_type_hint: 'refresh_token' }, fetchImpl);
}
