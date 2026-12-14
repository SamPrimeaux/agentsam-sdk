/**
 * Hosted binding of the portable AgentSam Remote Control product.
 *
 * The product itself (authorization server, OIDC, consent, tool catalog) lives in
 * src/mcp/server/rc and knows no deployment. This module supplies only what is deployment-specific:
 * the hosted persistence adapter, the signed-in session reader, account membership, the account
 * vault and connection registry, and the Worker secrets. If the deployment secrets or the
 * protected resource are not provisioned the module declines the request, so shipping this code
 * never changes behaviour on its own.
 */
import appManifest from '../../agentsam.app.json' with { type: 'json' };
import { createAgentSamRcServer, RC_DEFAULT_PATHS } from '../../../../src/mcp/server/rc/index.js';
import { createHostedOAuthStore } from './rc-hosted-oauth-store.js';
import { createRcRuntimeBindings } from './terminal-runtime-host.js';
import { resolveStudioAccountIdForUser } from './studio-session.js';

const CONFIG = Object.freeze(appManifest.integrations?.mcp?.oauth || {});
const WELL_KNOWN = new Set([
  '/mcp', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration',
  '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/jwks.json',
]);
const OAUTH_PATHS = new Set(Object.values(RC_DEFAULT_PATHS));
const isProductPath = (p) => WELL_KNOWN.has(p) || OAUTH_PATHS.has(p);

const clean = (v) => String(v ?? '').trim();
const cache = new Map();

/** Cookie-only session: an MCP bearer token must never be read as a browser session. */
function cookieSession(request, env, readSession) {
  const headers = new Headers(request.headers);
  headers.delete('authorization');
  return readSession(new Request(request.url, { method: 'GET', headers }), env);
}

async function isMember(db, actorId, accountId) {
  if (!actorId || !accountId) return false;
  if ((await resolveStudioAccountIdForUser(db, actorId)) === accountId) return true;
  const row = await db.prepare(
    `SELECT 1 AS ok FROM account_memberships m JOIN accounts a ON a.id = m.account_id AND a.status = 'active'
      WHERE m.user_id = ? AND m.account_id = ? AND m.status = 'active' LIMIT 1`,
  ).bind(actorId, accountId).first();
  return Boolean(row);
}

function configured(env) {
  return Boolean(CONFIG.registrant_account_id && CONFIG.registrant_tenant_id && CONFIG.client_id_prefix
    && clean(env.AGENTSAM_RC_SIGNING_JWK) && clean(env.AGENTSAM_RC_CONSENT_SECRET).length >= 32);
}

async function build(env, origin, { readSession, loginPath }) {
  const key = JSON.parse(env.AGENTSAM_RC_SIGNING_JWK);
  const { privateJwk, kid } = key.privateJwk ? key : { privateJwk: key, kid: key.kid };
  const bindings = createRcRuntimeBindings(env);
  return createAgentSamRcServer({
    issuer: origin, resource: `${origin}/mcp`,
    store: createHostedOAuthStore(env.DB, {
      dcrOwner: { accountId: CONFIG.registrant_account_id, tenantId: CONFIG.registrant_tenant_id },
      dcrClientIdPrefix: CONFIG.client_id_prefix,
    }),
    dcrClientIdPrefix: CONFIG.client_id_prefix,
    signingKey: { kid, privateJwk },
    consentSecret: env.AGENTSAM_RC_CONSENT_SECRET,
    authorizeAccount: ({ actorId, accountId }) => isMember(env.DB, actorId, accountId),
    sessions: {
      sessionFromRequest: async (request) => {
        const ctx = await cookieSession(request, env, readSession);
        return ctx ? { user: ctx.user, sessionId: ctx.sessionId } : null;
      },
    },
    resolveAccount: ({ user }) => resolveStudioAccountIdForUser(env.DB, user.id),
    loginUrl: (next) => `${origin}${loginPath}?next=${encodeURIComponent(next)}`,
    loadProfile: async ({ subject, accountId }) => {
      const row = await env.DB.prepare(
        `SELECT u.email AS email, COALESCE(NULLIF(u.display_name, ''), u.name, a.display_name) AS name, u.is_verified AS verified
           FROM auth_users u JOIN accounts a ON a.id = ? WHERE u.id = ?`,
      ).bind(accountId, subject).first();
      return row ? { subject, accountId, name: row.name || undefined, email: row.email || undefined, emailVerified: Number(row.verified) === 1 } : { subject, accountId };
    },
    connectionStore: bindings.connectionStore,
    credentialResolver: bindings.credentialResolver,
    displayName: appManifest.name,
    company: { name: appManifest.name },
    // CIMD is not advertised: no DNS-rebinding-safe metadata transport is configured here.
  });
}

/**
 * @returns Response when the request belongs to the RC product; null to let the caller continue.
 * @param ctx.readSession (request, env) => identity session context {user, sessionId} | null
 */
export async function handleAgentSamRcProduct(request, env, ctx) {
  const url = new URL(request.url);
  if (!isProductPath(url.pathname) || !env?.DB || !configured(env)) return null;
  const origin = url.origin;
  let product = cache.get(origin);
  if (!product) {
    const store = createHostedOAuthStore(env.DB, {
      dcrOwner: { accountId: CONFIG.registrant_account_id, tenantId: CONFIG.registrant_tenant_id }, dcrClientIdPrefix: CONFIG.client_id_prefix,
    });
    // Only an origin that owns a registered resource is served by this product.
    if (!(await store.getResourceByAudience(`${origin}/mcp`))) return null;
    product = await build(env, origin, ctx);
    cache.set(origin, product);
  }
  return product.fetch(request, env);
}
