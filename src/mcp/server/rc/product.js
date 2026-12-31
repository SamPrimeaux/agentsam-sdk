/**
 * AgentSam Remote Control: an independently deployable MCP resource + OAuth/OIDC authorization
 * server, composed from SDK packages. It depends on no other product: not InnerAnimalMedia, its MCP
 * server, Local Studio, ExecOS, GCP or any operator machine. Everything deployment-specific is
 * injected: persistence, session reading, account resolution, signing key, consent secret, the
 * account-scoped connection store and credential resolver.
 */
import { createAuthorizationServer } from '../../../../packages/identity/src/oauth/authorization-server.js';
import { createPortableOAuthStore } from '../../../../packages/identity/src/oauth/oauth-store.js';
import { createOidcService } from '../../../../packages/identity/src/oauth/oidc-service.js';
import { createConsentFlow } from '../../../../packages/identity/src/oauth/consent-flow.js';
import { createPortableConsentStateStore } from '../../../../packages/identity/src/oauth/consent-state.js';
import { generateIssuerSigningKey, importIssuerSigningKey } from '../../../../packages/identity/src/oauth/issuer-keys.js';
import { createRuntimeClient } from '../../../../packages/runtime-protocol/src/client.js';
import { createAuthorizingMcpHandler } from '../compose.js';
import { buildRcManifest } from './manifest.js';
import { createRcToolRegistrar } from './tools.js';

export const RC_DEFAULT_PATHS = Object.freeze({
  authorize: '/oauth/mcp/authorize', token: '/oauth/mcp/token', register: '/oauth/mcp/register',
  revoke: '/oauth/mcp/revoke', userinfo: '/oauth/mcp/userinfo', consent: '/oauth/mcp/consent',
  jwks: '/.well-known/jwks.json', protectedResourceMetadata: '/.well-known/oauth-protected-resource',
});

// Compatibility helpers; the reusable issuer lifecycle owns the implementation.
export const importRcSigningKey = importIssuerSigningKey;
export const generateRcSigningKey = generateIssuerSigningKey;

/**
 * @param c.issuer            https origin of the authorization server (no path).
 * @param c.resource          https URL of the MCP endpoint (the token audience).
 * @param c.db | c.store      D1-shaped binding (portable schema) OR an explicit OAuth store adapter.
 * @param c.authorizeAccount  ({actorId, accountId, clientId, resource}) => boolean. Membership authority.
 * @param c.sessions          { sessionFromRequest(request) } real signed-in session reader.
 * @param c.resolveAccount    ({user, request}) => accountId | null.
 * @param c.loginUrl          (nextUrl, request) => string.
 * @param c.signingKey        Explicit standalone key or resolveSigningKey callback (issuer-owned).
 * @param c.consentSecret     Protected HMAC CryptoKey or independent deployment secret.
 * @param c.consentStateStore Durable issue/consume adapter (required with custom OAuth store).
 * @param c.ttl              Optional authorization-code/access/refresh token lifetimes in seconds.
 * @param c.loadProfile       ({subject, accountId}) => OIDC profile.
 * @param c.connectionStore   Runtime Protocol connection store: list({accountId}) -> rows.
 * @param c.credentialResolver Runtime Protocol credential resolver.
 * @param c.machineTools      Required host factory ({runtime}) => {execute(...)} for terminal and
 *                            filesystem operations. The binding resolves registered tools and delegates
 *                            authorization, approvals, jobs and execution receipts to shared AgentSam infrastructure.
 * @param c.identityResource  Optional https audience for sign-in only (openid, profile, email).
 * @param c.cimd              { fetch } secure metadata transport. CIMD is not advertised without it.
 */
export async function createAgentSamRcServer(c = {}) {
  const paths = { ...RC_DEFAULT_PATHS, ...(c.paths || {}) };
  const at = (p) => new URL(p, c.issuer).toString();
  const baseManifest = buildRcManifest({ issuer: c.issuer, resource: c.resource, name: c.name, version: c.version, homepageUrl: c.homepageUrl, paths });
  const store = c.store || (c.db ? createPortableOAuthStore(c.db) : null);
  if (!store) throw new Error('rc_requires_store_or_db');

  // Sign-in-only audience: shares who the user is and grants no tools.
  const identityResources = c.identityResource ? [c.identityResource] : [];

  // The advertised catalog comes from the registered resource (identity_oauth_resource_scopes);
  // tools only contribute what they require. Defaults are the scopes read-only tools need plus the
  // resource's required scopes: nothing is listed by hand and mutating scopes stay opt-in.
  const resource = await store.getResourceByAudience(c.resource);
  const offered = resource ? await store.listResourceScopes(resource.id) : [];
  const required = offered.filter(row => Number(row.required) === 1).map(row => row.scope);
  const readOnlyScopes = baseManifest.tools
    .filter(tool => tool.annotations?.readOnlyHint === true)
    .flatMap(tool => tool.required_scopes || []);
  const toolScopes = baseManifest.scopes.map(item => item.scope);
  const registered = new Set(offered.map(row => row.scope));
  // Advertise only what an RC tool needs and the registry still offers, plus required rows
  // and the OIDC scope the mounted userinfo/id-token flow requires when offered.
  const catalog = resource ? [...new Set([...toolScopes.filter(scope => registered.has(scope)), ...(registered.has('openid') ? ['openid'] : []), ...required])] : toolScopes;
  const manifest = {
    ...baseManifest,
    scopes: catalog.map(scope => ({ scope })),
    default_scopes: [...new Set([...readOnlyScopes, ...required])].filter(scope => !resource || registered.has(scope)),
  };
  const holder = {};
  const key = c.resolveSigningKey ? await c.resolveSigningKey({ issuer: c.issuer }) : await importRcSigningKey(c.signingKey || {});
  const endpoints = { authorization: at(paths.authorize), token: at(paths.token), registration: at(paths.register), revocation: at(paths.revoke) };
  const oidcService = await createOidcService({
    issuer: c.issuer, resource: c.resource, identityResources, authorizationEndpoint: endpoints.authorization, tokenEndpoint: endpoints.token,
    userinfoEndpoint: at(paths.userinfo), jwksUri: at(paths.jwks), ...key, ...(c.now ? { now: c.now } : {}),
    verifyAccessToken: (token, ctx) => holder.as.verifyAccessToken(token, ctx),
    loadProfile: c.loadProfile,
  });
  const authorizationServer = createAuthorizationServer({
    issuer: c.issuer, store, resources: [c.resource, ...identityResources], endpoints, authorizeAccount: c.authorizeAccount,
    ...(c.tokenExchange ? { tokenExchange: c.tokenExchange } : {}),
    oidc: { service: oidcService, resource: c.resource, identityResources },
    registration: { dcr: true, ...(c.dcrClientIdPrefix ? { clientIdPrefix: c.dcrClientIdPrefix } : {}), cimd: Boolean(c.cimd?.fetch), ...(c.cimd?.fetch ? { cimdOptions: { ...c.cimd }, privateKeyJwt: c.cimd.privateKeyJwt === true } : {}) },
    // External MCP clients may hand the authorization code across browser/app surfaces.
    // Keep it single-use and PKCE-bound while allowing the full ten-minute OAuth handoff window.
    ttl: { code: 600, ...(c.ttl || {}) },
    ...(c.now ? { now: c.now } : {}),
  });
  holder.as = authorizationServer;

  const consent = createConsentFlow({
    authorizationServer, sessions: c.sessions, resolveAccount: c.resolveAccount, secret: c.consentSecret,
    stateStore: c.consentStateStore || (c.db ? createPortableConsentStateStore(c.db) : null),
    loginUrl: c.loginUrl, company: c.company || { name: manifest.name }, consentPath: paths.consent,
    describeScopes: c.describeScopes, resourceView: c.resourceView
      || (async (r) => ({ audience: r.audience, displayName: c.displayName || 'AgentSam Remote Control' })),
    ...(c.now ? { now: c.now } : {}),
  });

  // Use the canonical runtime registry. Product composition may provide
  // environment services, but cannot replace the registered adapter set.
  const runtime = createRuntimeClient({
    connectionStore: c.connectionStore, credentialResolver: c.credentialResolver,
    ...(c.fetch ? { fetch: c.fetch } : {}),
  });

  const machineTools = typeof c.machineTools === 'function' ? c.machineTools({ runtime }) : c.machineTools || null;
  const handler = createAuthorizingMcpHandler(manifest, {
    authorizationServer, oidcService, register: createRcToolRegistrar({ runtime, machineTools }),
    authorizeInteraction: consent.authorizeInteraction, handleConsent: consent.handleConsent, consentPath: paths.consent,
  });
  return Object.freeze({ manifest, authorizationServer, oidcService, runtime, fetch: (request, env) => handler.fetch(request, env) });
}
