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
import { createRuntimeClient } from '../../../../packages/runtime-protocol/src/client.js';
import * as agentsamd from '../../../../packages/runtime-protocol/src/adapters/agentsamd.js';
import { createAuthorizingMcpHandler } from '../compose.js';
import { buildRcManifest } from './manifest.js';
import { createRcToolRegistrar } from './tools.js';

export const RC_DEFAULT_PATHS = Object.freeze({
  authorize: '/oauth/mcp/authorize', token: '/oauth/mcp/token', register: '/oauth/mcp/register',
  revoke: '/oauth/mcp/revoke', userinfo: '/oauth/mcp/userinfo', consent: '/oauth/mcp/consent',
  jwks: '/.well-known/jwks.json', protectedResourceMetadata: '/.well-known/oauth-protected-resource',
});

const PRIVATE_FIELDS = new Set(['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'key_ops', 'ext']);

/** Import a deployment-provisioned RS256 private JWK; returns the signer and the public JWKS. */
export async function importRcSigningKey({ kid, privateJwk }) {
  const jwk = typeof privateJwk === 'string' ? JSON.parse(privateJwk) : privateJwk;
  if (!kid || jwk?.kty !== 'RSA' || !jwk.d) throw new Error('rc_signing_key_invalid');
  const signingKey = await crypto.subtle.importKey('jwk', { ...jwk, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const publicJwk = Object.fromEntries(Object.entries({ ...jwk, kid, alg: 'RS256', use: 'sig' }).filter(([k]) => !PRIVATE_FIELDS.has(k)));
  return { signingKey, activeKid: kid, publicJwks: { keys: [publicJwk] } };
}

/** Provision a fresh RS256 key pair (deploy-time tooling; store the private JWK as a secret). */
export async function generateRcSigningKey({ kid = `rc-${Date.now()}` } = {}) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  return { kid, privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}

/**
 * @param c.issuer            https origin of the authorization server (no path).
 * @param c.resource          https URL of the MCP endpoint (the token audience).
 * @param c.db | c.store      D1-shaped binding (portable schema) OR an explicit OAuth store adapter.
 * @param c.authorizeAccount  ({actorId, accountId, clientId, resource}) => boolean. Membership authority.
 * @param c.sessions          { sessionFromRequest(request) } real signed-in session reader.
 * @param c.resolveAccount    ({user, request}) => accountId | null.
 * @param c.loginUrl          (nextUrl, request) => string.
 * @param c.signingKey        { kid, privateJwk } deployment secret.
 * @param c.consentSecret     >= 32 chars; deployment secret.
 * @param c.loadProfile       ({subject, accountId}) => OIDC profile.
 * @param c.connectionStore   Runtime Protocol connection store: list({accountId}) -> rows.
 * @param c.credentialResolver Runtime Protocol credential resolver.
 * @param c.cimd              { fetch } secure metadata transport. CIMD is not advertised without it.
 */
export async function createAgentSamRcServer(c = {}) {
  const paths = { ...RC_DEFAULT_PATHS, ...(c.paths || {}) };
  const at = (p) => new URL(p, c.issuer).toString();
  const manifest = buildRcManifest({ issuer: c.issuer, resource: c.resource, name: c.name, version: c.version, homepageUrl: c.homepageUrl, paths });
  const store = c.store || (c.db ? createPortableOAuthStore(c.db) : null);
  if (!store) throw new Error('rc_requires_store_or_db');

  const holder = {};
  const key = await importRcSigningKey(c.signingKey || {});
  const endpoints = { authorization: at(paths.authorize), token: at(paths.token), registration: at(paths.register), revocation: at(paths.revoke) };
  const oidcService = await createOidcService({
    issuer: c.issuer, resource: c.resource, authorizationEndpoint: endpoints.authorization, tokenEndpoint: endpoints.token,
    userinfoEndpoint: at(paths.userinfo), jwksUri: at(paths.jwks), ...key, ...(c.now ? { now: c.now } : {}),
    verifyAccessToken: (token, ctx) => holder.as.verifyAccessToken(token, ctx),
    loadProfile: c.loadProfile,
  });
  const authorizationServer = createAuthorizationServer({
    issuer: c.issuer, store, resources: [c.resource], endpoints, authorizeAccount: c.authorizeAccount,
    oidc: { service: oidcService, resource: c.resource },
    registration: { dcr: true, ...(c.dcrClientIdPrefix ? { clientIdPrefix: c.dcrClientIdPrefix } : {}), cimd: Boolean(c.cimd?.fetch), ...(c.cimd?.fetch ? { cimdOptions: { fetch: c.cimd.fetch } } : {}) },
    ...(c.now ? { now: c.now } : {}),
  });
  holder.as = authorizationServer;

  const consent = createConsentFlow({
    authorizationServer, sessions: c.sessions, resolveAccount: c.resolveAccount, secret: c.consentSecret,
    loginUrl: c.loginUrl, company: c.company || { name: manifest.name }, consentPath: paths.consent,
    describeScopes: c.describeScopes, resourceView: c.resourceView
      || (async (r) => ({ audience: r.audience, displayName: c.displayName || 'AgentSam Remote Control' })),
    ...(c.now ? { now: c.now } : {}),
  });

  // Only the agentsamd adapter is registered: an explicitly selected connection on any other
  // adapter fails with runtime_adapter_unsupported rather than running somewhere else.
  const runtime = createRuntimeClient({
    connectionStore: c.connectionStore, credentialResolver: c.credentialResolver,
    adapters: { [agentsamd.ADAPTER_ID]: agentsamd }, ...(c.fetch ? { fetch: c.fetch } : {}),
  });

  const handler = createAuthorizingMcpHandler(manifest, {
    authorizationServer, oidcService, register: createRcToolRegistrar({ runtime }),
    authorizeInteraction: consent.authorizeInteraction, handleConsent: consent.handleConsent, consentPath: paths.consent,
  });
  return Object.freeze({ manifest, authorizationServer, oidcService, runtime, fetch: (request, env) => handler.fetch(request, env) });
}
