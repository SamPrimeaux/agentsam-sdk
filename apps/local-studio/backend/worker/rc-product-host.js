/**
 * Hosted binding of the portable AgentSam Remote Control product.
 *
 * The product itself (authorization server, OIDC, consent, tool catalog) lives in
 * src/mcp/server/rc and knows no deployment. This module supplies only what is deployment-specific:
 * the hosted persistence adapter, the signed-in session reader, account membership, the account
 * vault and connection registry. Declared public issuer routes fail closed if
 * configuration, resource activation or protected key storage is unavailable.
 */
import { createAuthorizationServer } from '@inneranimalmedia/agentsam-identity/oauth/authorization-server';
import { createCimdSafeFetch } from '@inneranimalmedia/agentsam-identity/oauth/cimd-safe-fetch';
import appManifest from '../../agentsam.app.json' with { type: 'json' };
import { createAgentSamRcServer, RC_DEFAULT_PATHS } from '@inneranimalmedia/agentsam-sdk/mcp/server/rc';
import { createAccountOwnedD1OAuthStore, createAccountOwnedD1ConsentStateStore } from '@inneranimalmedia/agentsam-identity/oauth/account-owned-d1-store';
import { resolveRcHostAuthority } from './rc-host-authority.js';
import { createHostedIssuerVaultStore } from './issuer-vault-store.js';
import { createIssuerKeyManager } from '@inneranimalmedia/agentsam-identity/oauth/issuer-keys';
import { createHostedWorkloadExchange } from './workload-federation-host.js';
import { deriveVaultPurposeKey } from '@inneranimalmedia/agentsam-vault/crypto';
import { createRcRuntimeBindings } from './terminal-runtime-host.js';
import { createRcMachineToolBinding } from './terminal-tool-authorization.js';
import { resolveStudioAccountIdForUser } from './studio-session.js';

const CONFIG = Object.freeze(appManifest.integrations?.mcp?.oauth || {});
const WELL_KNOWN = new Set([
  '/mcp', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration',
  '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/jwks.json',
]);
const OAUTH_PATHS = new Set(Object.values(RC_DEFAULT_PATHS));
const retiredPaths = new Set(Object.entries(appManifest.routes || {})
  .filter(([id, route]) => id.startsWith('mcp.oauth.') && route?.status === 'retired')
  .map(([, route]) => route.path));
const resolveAuthority = (db, origin) => resolveRcHostAuthority(db, {
  origin, resource: origin + appManifest.routes?.['mcp.endpoint']?.path,
  pluginKey: appManifest.integrations?.mcp?.plugin_key,
});
const isProductPath = (p) => WELL_KNOWN.has(p) || OAUTH_PATHS.has(p) || retiredPaths.has(p);

const clean = (v) => String(v ?? '').trim();
const cache = new WeakMap();
const oauthSchemaReadyUntil = new WeakMap();
const OAUTH_SCHEMA_TTL_MS = 30_000;
const declaredHost = (origin) => appManifest.hosts?.find(h => h.origin === origin && h.role === 'production');
/**
 * Public body stays generic (no configuration is disclosed to callers). The reason is a fixed,
 * non-secret code written to the Worker log so an operator can tell which gate failed.
 */
const unavailable = (reason, error) => {
  console.error(JSON.stringify({ event: 'rc_authorization_unavailable', reason, ...(error ? { error: String(error?.message || error).slice(0, 120) } : {}) }));
  return Response.json({ error: 'authorization_service_unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } });
};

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
  return Boolean(CONFIG.registrant_account_id && CONFIG.client_id_prefix
    && CONFIG.issuer_key_store === 'vault-encrypted-d1' && clean(env.VAULT_MASTER_KEY));
}

/** Require the account-owned hosted schema before serving any RC OAuth route. */
export async function isAccountOwnedOAuthSchemaReady(db) {
  if (!db || typeof db.prepare !== 'function') return false;
  // Account activation is mutable security state and must be read on every
  // request. DDL is deployment-scoped and additive during rolling upgrades.
  // Do not share pending D1 promises across Worker request contexts.
  const registrant = await db.prepare("SELECT id FROM accounts WHERE id = ? AND type = 'system' AND status = 'active' LIMIT 1")
    .bind(CONFIG.registrant_account_id).first();
  if (!registrant) return false;
  if ((oauthSchemaReadyUntil.get(db) || 0) > Date.now()) return true;
  // Table names are unique; stop once both definitions have been found.
  const schema = await db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('oauth_clients', 'oauth_authorizations') LIMIT 2").all();
  const ddl = new Map((schema?.results || []).map((row) => [String(row.name || ''), String(row.sql || '')]));
  const has = (sql, column) => sql.includes(column);
  const clients = ddl.get('oauth_clients') || '';
  const authorizations = ddl.get('oauth_authorizations') || '';
  const ready = has(clients, 'owner_account_id')
    && has(clients, 'cimd_auth_metadata_json')
    && has(clients, 'private_key_jwt')
    && !has(clients, 'tenant_id')
    && has(authorizations, 'account_id')
    && has(authorizations, 'client_pk')
    && has(authorizations, 'resource_id')
    && !has(authorizations, 'tenant_id');
  // Failed/missing schemas are never cached; retry after migration.
  if (ready) oauthSchemaReadyUntil.set(db, Date.now() + OAUTH_SCHEMA_TTL_MS);
  return ready;
}

async function build(env, origin, { readSession, loginPath }, key, consentKey, authority) {
  const bindings = createRcRuntimeBindings(env);
  const store = createAccountOwnedD1OAuthStore(env.DB, {
    dcrOwner: { accountId: CONFIG.registrant_account_id }, dcrClientIdPrefix: CONFIG.client_id_prefix,
  });
  let tokenExchange = null;
  try {
    tokenExchange = createHostedWorkloadExchange(env, {
      issuer: origin, key, store, config: authority.metadata.workload_federation,
    });
  } catch {
    // Invalid optional trust cannot advertise exchange or break normal OAuth.
    console.error(JSON.stringify({ event: 'workload_federation_config_invalid' }));
  }
  return createAgentSamRcServer({
    issuer: origin, resource: `${origin}/mcp`,
    ...(CONFIG.identity_resource_path ? { identityResource: origin + CONFIG.identity_resource_path } : {}),
    store, tokenExchange,
    dcrClientIdPrefix: CONFIG.client_id_prefix,
    resolveSigningKey: async () => key,
    consentSecret: consentKey,
    consentStateStore: createAccountOwnedD1ConsentStateStore(env.DB),
    authorizeAccount: ({ actorId, accountId }) => isMember(env.DB, actorId, accountId),
    sessions: {
      sessionFromRequest: async (request) => {
        const ctx = await cookieSession(request, env, readSession);
        return ctx ? { user: ctx.user, sessionId: ctx.sessionId, accountId: ctx.session?.account_id || null } : null;
      },
    },
    // Honor the session-selected account; the resolver joins active
    // membership, so a selected account the actor does not belong to
    // resolves to null (consent refused) rather than the default account.
    resolveAccount: ({ user, accountId }) => resolveStudioAccountIdForUser(env.DB, user.id, accountId || ''),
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
    // Terminal and filesystem calls share the registered tool executor, approval queue,
    // terminal job lifecycle and execution ledger. No standalone RC execution fallback.
    machineTools: ({ runtime }) => createRcMachineToolBinding(env, runtime),
    company: { name: 'AgentSam', logoUrl: origin + '/favicon.svg' },
    resourceView: async ({ audience }) => {
      const resource = await env.DB.prepare(
        'SELECT display_name,logo_url FROM identity_oauth_resources WHERE audience=? AND is_active=1'
      ).bind(audience).first();
      if (!resource) throw new Error('oauth_resource_unavailable');
      return { audience, displayName: resource.display_name, logoUrl: resource.logo_url };
    },
    // CIMD advertised with the SSRF/DNS-rebinding-safe metadata transport:
    // https only, every DNS answer public, no redirects, bounded time/size.
    cimd: { fetch: createCimdSafeFetch(), privateKeyJwt: true },
  });
}

/**
 * @returns Response when the request belongs to the RC product; null to let the caller continue.
 * @param ctx.readSession (request, env) => identity session context {user, sessionId} | null
 */
export async function handleAgentSamRcProduct(request, env, ctx) {
  const url = new URL(request.url);
  const host = declaredHost(url.origin);
  if (!isProductPath(url.pathname) || !host) return null;
  if (retiredPaths.has(url.pathname)) return Response.json({ error:'legacy_authorization_retired' }, { status:410, headers:{ 'cache-control':'no-store' } });
  // These paths belong to the configured issuer. Never fall through to the
  // legacy token exchange on missing configuration, inactive resource, or error.
  if (!env?.DB || !configured(env)) return unavailable('host_not_configured');
  try {
    if (!await isAccountOwnedOAuthSchemaReady(env.DB)) return unavailable('account_owned_oauth_schema_pending');
    const origin = url.origin;
    const authority = await resolveAuthority(env.DB, origin);
    if (!authority) return unavailable('resource_authority_unavailable');
    const store = createAccountOwnedD1OAuthStore(env.DB, {
      dcrOwner: { accountId: CONFIG.registrant_account_id }, dcrClientIdPrefix: CONFIG.client_id_prefix,
    });
    const resource = await store.getResourceByAudience(`${origin}/mcp`);
    if (!resource || resource.id !== authority.id) return unavailable('resource_not_registered');
    if (Number(resource.is_active) !== 1) return unavailable('resource_inactive');
    // Resource scopes and trust are live registry state, not key lifecycle state.
    const scopes = await store.listResourceScopes(resource.id);
    const deploymentId = `${appManifest.id}:${host.host_id}`;
    const vault = await createHostedIssuerVaultStore(env.DB, { root: env.VAULT_MASTER_KEY, accountId: CONFIG.registrant_account_id, deploymentId, issuer: origin });
    const manager = createIssuerKeyManager({ issuer: origin, store: vault });
    // Explicit host configuration authorizes idempotent issuer provisioning;
    // registration is required and no OAuth routes are served while inactive.
    const key = await manager.resolve({ provisionIfMissing: true });
    const revision = JSON.stringify([key.revision, key.publicJwks, authority.id, authority.metadata, scopes]);
    let byOrigin = cache.get(env.DB);
    if (!byOrigin) { byOrigin = new Map(); cache.set(env.DB, byOrigin); }
    let entry = byOrigin.get(origin);
    if (!entry || entry.revision !== revision) {
      const consentKey = await deriveVaultPurposeKey(env.VAULT_MASTER_KEY, {
        context: JSON.stringify([deploymentId, origin]), purpose:'oauth-consent-v1', algorithm:'HMAC',
      });
      entry = { revision, product: await build(env, origin, ctx, key, consentKey, authority) };
      byOrigin.set(origin, entry);
    }
    return await entry.product.fetch(request, env);
  } catch (error) {
    return unavailable('host_error', error);
  }
}

// Discovery has just resolved the hosted issuer. Terminal grants do not carry
// openid, and an OIDC subject identifies an actor, not the owning account.
export async function verifyHostedRcGrant(env, issuer, token, pending, scopes) {
  if (!declaredHost(issuer)) return undefined;
  const authority = await resolveAuthority(env.DB, issuer);
  if (!authority || pending.resource_url !== authority.audience) {
    throw Object.assign(new Error('oauth_resource_unavailable'), { code: 'oauth_resource_unavailable' });
  }
  // Never verify a callback against a cached product from a prior registry revision.
  const server = createAuthorizationServer({
    issuer, resources: [issuer + '/mcp'],
    endpoints: { authorization: issuer + RC_DEFAULT_PATHS.authorize, token: issuer + RC_DEFAULT_PATHS.token },
    store: createAccountOwnedD1OAuthStore(env.DB, {
      dcrOwner: { accountId: CONFIG.registrant_account_id }, dcrClientIdPrefix: CONFIG.client_id_prefix,
    }),
    authorizeAccount: ({ actorId, accountId }) => isMember(env.DB, actorId, accountId),
  });
  return verifyRcPluginBinding(server, issuer, token, pending, scopes);
}

export async function verifyRcPluginBinding(server, issuer, token, pending, scopes) {
  const grant = await server.verifyAccessToken(token, { issuer, resource: pending.resource_url });
  if (!grant || grant.accountId !== pending.account_id || grant.clientId !== pending.client_id
      || grant.resource !== pending.resource_url || !grant.scopes.length
      || grant.scopes.some(scope => !scopes.includes(scope)) || scopes.some(scope => !grant.scopes.includes(scope))) {
    throw Object.assign(new Error('plugin_oauth_identity_mismatch'), { code: 'plugin_oauth_identity_mismatch' });
  }
  return grant.scopes;
}
