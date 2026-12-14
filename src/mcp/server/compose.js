/**
 * Composes an MCP resource server and its OAuth authorization server behind ONE fetch handler.
 *
 * Nothing here imports an identity package, a database or an application: the authorization
 * server (anything shaped like `createAuthorizationServer()` from the identity package), the
 * interactive sign-in/consent step and, optionally, an OIDC service are all injected. Tokens are
 * verified in-process against the injected authorization server, resource-bound to the manifest's
 * audience; there is no verifier URL and no network hop to another product.
 *
 * Routes are derived from the endpoints the authorization server was configured with (static, no
 * I/O), so health checks and MCP calls never touch storage for routing, and the metadata a client
 * reads is the metadata that is actually served. OIDC routes are mounted only when an OIDC
 * service is supplied.
 */
import { createMcpHttpHandler } from './index.js';
import { protectedResourceMetadata } from './oauth.js';

const clean = (v) => (v == null ? '' : String(v).trim());
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});

function pathOf(url) { return new URL(url).pathname; }

/**
 * authorize() for createMcpHttpHandler: verify the bearer token with the authorization server,
 * bound to this resource. Failure is a 401 with the RFC 9728 resource_metadata challenge.
 */
export function authorizeWithAuthorizationServer(authorizationServer, { issuer, resource } = {}) {
  if (typeof authorizationServer?.verifyAccessToken !== 'function') throw new Error('mcp_compose_requires_verifyAccessToken');
  return async function authorize(request) {
    const match = clean(request.headers.get('authorization')).match(/^Bearer\s+(.+)$/i);
    const challenge = (error) => json({ ok: false, error }, 401, {
      'www-authenticate': `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource', request.url)}"`,
    });
    if (!match) return { ok: false, response: challenge('bearer_token_required') };
    let verified = null;
    try { verified = await authorizationServer.verifyAccessToken(match[1].trim(), { issuer, resource }); } catch { verified = null; }
    if (!verified) return { ok: false, response: challenge('invalid_token') };
    return {
      ok: true,
      principal: {
        kind: 'oauth', subject: verified.subject || null, account_id: verified.accountId || null,
        user_id: verified.subject || null, client_id: verified.clientId || null, scopes: verified.scopes || [],
      },
    };
  };
}

/**
 * @param manifest  MCP product manifest (name/version/transport/auth/resource/scopes/tools).
 * @param options.authorizationServer  required; the identity authorization server instance.
 * @param options.authorizeInteraction required; async (request, validated) =>
 *     { response } (render sign-in/consent) | { actorId, accountId } (the actor consented).
 * @param options.handleConsent/consentPath optional; the POST target of the consent form.
 * @param options.oidcService optional; mounts openid-configuration, JWKS and UserInfo.
 * @param options.register    optional tool registrar (defaults to the manifest tool set).
 */
export function createAuthorizingMcpHandler(manifest, {
  authorizationServer, authorizeInteraction, handleConsent = null, consentPath = null, oidcService = null, register,
} = {}) {
  if (!authorizationServer) throw new Error('mcp_compose_requires_authorizationServer');
  if (typeof authorizeInteraction !== 'function') throw new Error('mcp_compose_requires_authorizeInteraction');
  const resource = clean(manifest.resource?.audience);
  const issuer = clean(manifest.auth?.issuer);
  if (!resource || !issuer) throw new Error('mcp_compose_requires_manifest_resource_and_issuer');

  const mcp = createMcpHttpHandler(manifest, {
    ...(register ? { register } : {}),
    authorize: authorizeWithAuthorizationServer(authorizationServer, { issuer, resource }),
  });

  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method;
      const ep = authorizationServer.endpoints || {};
      const route = (endpoint) => (endpoint ? pathOf(endpoint) : null);
      if (method === 'GET' && path === '/health') {
        return json({ ok: true, name: manifest.name, version: manifest.version, auth: 'oauth', oidc: Boolean(oidcService), tool_count: manifest.tools.length });
      }
      if (method === 'GET' && path === '/.well-known/oauth-authorization-server') return json(await authorizationServer.metadata());
      if (method === 'GET' && (path === manifest.auth.protected_resource_metadata ||
        path === '/.well-known/oauth-protected-resource' + new URL(resource).pathname)) {
        return json(protectedResourceMetadata(manifest, { MCP_AUTH_ISSUER: issuer, MCP_RESOURCE_AUDIENCE: resource }));
      }
      if (oidcService) {
        if (method === 'GET' && path === '/.well-known/openid-configuration') return json({ ...oidcService.discovery(), ...(await authorizationServer.metadata()) });
        if (method === 'GET' && path === route(oidcService.discovery().jwks_uri)) return json(oidcService.jwks(), 200, { 'cache-control': 'public, max-age=300' });
        if (path === route(oidcService.discovery().userinfo_endpoint) && (method === 'GET' || method === 'POST')) return oidcService.userinfo(request);
      }
      if (handleConsent && consentPath && path === consentPath) return handleConsent(request);
      if (method === 'POST' && path === route(ep.registration)) return authorizationServer.handleRegistrationRequest(request);
      if (method === 'POST' && path === route(ep.token)) return authorizationServer.handleTokenRequest(request);
      if (method === 'POST' && path === route(ep.revocation)) return authorizationServer.handleRevocationRequest(request);

      if (method === 'GET' && path === route(ep.authorization)) {
        let validated;
        try { validated = await authorizationServer.validateAuthorizationRequest(Object.fromEntries(url.searchParams)); } catch (e) {
          if (e?.redirectable) return Response.redirect(authorizationServer.errorRedirect(e), 302);
          return json({ error: e?.code || 'invalid_request', error_description: e?.description || 'invalid authorization request' }, e?.status || 400);
        }
        const step = await authorizeInteraction(request, validated);
        if (step?.response) return step.response;
        if (!step?.actorId || !step?.accountId) return json({ error: 'access_denied' }, 403);
        try {
          return Response.redirect(await authorizationServer.approveAuthorization({ request: validated, actorId: step.actorId, accountId: step.accountId }), 302);
        } catch (e) {
          if (e?.redirectable) return Response.redirect(authorizationServer.errorRedirect(e), 302);
          return json({ error: e?.code || 'server_error' }, e?.status || 500);
        }
      }
      return mcp.fetch(request, env);
    },
  };
}
