/**
 * Portable authorization-request interaction: real signed-in session + explicit consent.
 *
 * Plugs into createAuthorizingMcpHandler({ authorizeInteraction, handleConsent }). Nothing here
 * knows an application, database or domain: the host injects how a session is read
 * (sessionFromRequest), which account the signed-in actor acts for (resolveAccount), where to send
 * an unauthenticated actor (loginUrl) and the HMAC secret.
 *
 * State is stateless and signed. The consent form carries a ticket binding the exact authorization
 * request to the signed-in session, plus a CSRF value bound to that session; consent is refused if
 * either fails, if the session changed, or if the ticket expired. Approval always re-validates the
 * request against the authorization server, so a tampered ticket cannot widen client, scope,
 * redirect or resource.
 */
import { buildOAuthConsentView, renderOAuthConsentHtml } from './consent-view.js';
import { OAuthError } from './oauth-error.js';

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const html = (body, status = 200) => new Response(body, {
  status,
  headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'",
    'referrer-policy': 'no-referrer',
  },
});
const page = (title, message, status) => html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;margin:3rem auto;max-width:28rem;padding:0 1rem"><h1 style="font-size:1.25rem">${title}</h1><p>${message}</p></body>`, status);

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function sign(secret, data) { return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data)))); }
async function verify(secret, data, sig) {
  try { return await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(sig), enc.encode(data)); } catch { return false; }
}

export function createConsentFlow({
  authorizationServer, sessions, resolveAccount, secret, loginUrl, company = {}, consentPath = '/oauth/consent',
  describeScopes = null, resourceView = null, now = () => Math.floor(Date.now() / 1000), ticketTtl = 600,
} = {}) {
  if (!authorizationServer) throw new Error('consent_flow_requires_authorizationServer');
  if (typeof sessions?.sessionFromRequest !== 'function') throw new Error('consent_flow_requires_sessions');
  if (typeof resolveAccount !== 'function') throw new Error('consent_flow_requires_resolveAccount');
  if (!secret || String(secret).length < 32) throw new Error('consent_flow_requires_secret_min_32');
  if (typeof loginUrl !== 'function') throw new Error('consent_flow_requires_loginUrl');

  const signedIn = async (request) => {
    const s = await sessions.sessionFromRequest(request);
    const user = s?.user;
    if (!user?.id || !s?.sessionId) return null;
    return { user, sessionId: String(s.sessionId) };
  };
  const csrfFor = (sessionId) => sign(secret, `csrf|${sessionId}`);

  async function authorizeInteraction(request, validated) {
    const who = await signedIn(request);
    if (!who) {
      const next = new URL(request.url);
      return { response: new Response(null, { status: 302, headers: { location: loginUrl(next.toString(), request), 'cache-control': 'no-store' } }) };
    }
    const accountId = await resolveAccount({ user: who.user, request });
    if (!accountId) return { response: page('No account available', 'This sign-in is not a member of an account that can authorize this connection.', 403) };
    const url = new URL(request.url);
    const payload = b64url(enc.encode(JSON.stringify({ q: url.search.slice(1), sid: who.sessionId, uid: who.user.id, exp: now() + ticketTtl })));
    const ticket = `${payload}.${await sign(secret, `ticket|${payload}`)}`;
    const resource = resourceView ? await resourceView(validated.resource) : { audience: validated.resource.audience, displayName: validated.resource.display_name || validated.resource.audience };
    const view = buildOAuthConsentView({
      company, resource,
      client: { clientId: validated.client.clientId, displayName: validated.client.name || validated.client.clientId },
      scopes: describeScopes ? await describeScopes(validated.scopes, validated.resource) : validated.scopes.map((scope, i) => ({ scope, sortOrder: i })),
      signedInEmail: who.user.email || null,
    });
    return { response: html(renderOAuthConsentHtml(view, { action: consentPath, authorizationId: ticket, csrfToken: await csrfFor(who.sessionId) })) };
  }

  async function handleConsent(request) {
    if (request.method !== 'POST') return page('Method not allowed', 'Use the consent form.', 405);
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return page('Request refused', 'Cross-origin consent submissions are not accepted.', 403);
    const who = await signedIn(request);
    if (!who) return page('Session expired', 'Sign in again and restart the connection.', 401);
    const form = new URLSearchParams(await request.text());
    const [payload, sig] = String(form.get('authorization_id') || '').split('.');
    if (!payload || !sig || !(await verify(secret, `ticket|${payload}`, sig))) return page('Request refused', 'This consent request is not valid.', 400);
    if (!(await verify(secret, `csrf|${who.sessionId}`, String(form.get('csrf_token') || '')))) return page('Request refused', 'This consent request is not valid.', 403);
    let ticket;
    try { ticket = JSON.parse(new TextDecoder().decode(fromB64url(payload))); } catch { return page('Request refused', 'This consent request is not valid.', 400); }
    if (ticket.sid !== who.sessionId || ticket.uid !== who.user.id) return page('Request refused', 'The signed-in session changed. Restart the connection.', 403);
    if (!(Number(ticket.exp) > now())) return page('Request expired', 'Restart the connection from your app.', 400);

    let validated;
    try { validated = await authorizationServer.validateAuthorizationRequest(Object.fromEntries(new URLSearchParams(ticket.q))); } catch (e) {
      if (e?.redirectable) return new Response(null, { status: 302, headers: { location: authorizationServer.errorRedirect(e), 'cache-control': 'no-store' } });
      return page('Request refused', 'This authorization request is no longer valid.', 400);
    }
    const redirect = (location) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } });
    if (form.get('decision') !== 'approve') {
      return redirect(authorizationServer.errorRedirect(Object.assign(new OAuthError('access_denied', 'the resource owner denied the request'), { redirectable: true, redirectUri: validated.redirectUri, state: validated.state })));
    }
    const accountId = await resolveAccount({ user: who.user, request });
    if (!accountId) return page('No account available', 'This sign-in is not a member of an account that can authorize this connection.', 403);
    try {
      return redirect(await authorizationServer.approveAuthorization({ request: validated, actorId: who.user.id, accountId }));
    } catch (e) {
      if (e?.redirectable) return redirect(authorizationServer.errorRedirect(e));
      return page('Authorization failed', 'The connection could not be authorized.', e?.status || 500);
    }
  }

  return Object.freeze({ authorizeInteraction, handleConsent, consentPath });
}
