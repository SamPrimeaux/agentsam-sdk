/**
 * Portable authorization-request interaction: real signed-in session + explicit consent.
 *
 * Plugs into createAuthorizingMcpHandler({ authorizeInteraction, handleConsent }). Nothing here
 * knows an application, database or domain: the host injects how a session is read
 * (sessionFromRequest), which account the signed-in actor acts for (resolveAccount), where to send
 * an unauthenticated actor (loginUrl) and the HMAC secret.
 *
 * State is signed and durably single-use. The consent form carries a ticket binding the exact authorization
 * request to the issuer, selected account and signed-in session, plus a ticket-specific CSRF value; consent is refused if
 * either fails, if the session changed, or if the ticket expired. Approval always re-validates the
 * request against the authorization server, so a tampered ticket cannot widen client, scope,
 * redirect or resource.
 */
import { buildOAuthConsentView, renderOAuthConsentHtml } from './consent-view.js';
import { OAuthError } from './oauth-error.js';

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
function consentFormAction(redirectUri, issuer) {
  let target;
  try { target = new URL(redirectUri); } catch { return "'self'"; }
  if (target.username || target.password || target.hash) return "'self'";

  // Authorization requests have already passed the server's redirect-URI
  // validation. Chrome and Safari also apply form-action to redirects after
  // a form POST, so permit only the validated callback origin here.
  if (target.protocol === 'https:') {
    if (target.origin === new URL(issuer).origin) return "'self'";
    return `'self' ${target.origin}`;
  }
  if (target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
    return `'self' ${target.origin}`;
  }

  // Native-app redirects use registered custom URI schemes. CSP has no
  // portable custom-scheme origin syntax, so allow only that exact scheme.
  if (target.protocol !== 'http:' && target.protocol !== 'https:'
      && /^[a-z][a-z0-9+.-]*:$/.test(target.protocol)) {
    return `'self' ${target.protocol}`;
  }
  return "'self'";
}

const html = (body, status = 200, formAction = "'self'", scriptNonce = null) => new Response(body, {
  status,
  headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'content-security-policy': `frame-ancestors 'none'; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; ${scriptNonce ? `script-src 'nonce-${scriptNonce}'; ` : ''}form-action ${formAction}`,
    'referrer-policy': 'same-origin',
  },
});
const page = (title, message, status) => html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;margin:3rem auto;max-width:28rem;padding:0 1rem"><h1 style="font-size:1.25rem">${title}</h1><p>${message}</p></body>`, status);

async function hmacKey(secret) {
  if (secret?.type === 'secret' && secret.algorithm?.name === 'HMAC' &&
      secret.algorithm.hash?.name === 'SHA-256' && secret.algorithm.length >= 256 &&
      secret.usages.includes('sign') && secret.usages.includes('verify')) return secret;
  return crypto.subtle.importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function sign(secret, data) { return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data)))); }
async function verify(secret, data, sig) {
  try { return await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(sig), enc.encode(data)); } catch { return false; }
}

export function createConsentFlow({
  authorizationServer, sessions, resolveAccount, secret, stateStore, loginUrl, company = {}, consentPath = '/oauth/consent',
  describeScopes = null, resourceView = null, now = () => Math.floor(Date.now() / 1000), ticketTtl = 600,
} = {}) {
  if (!authorizationServer) throw new Error('consent_flow_requires_authorizationServer');
  if (typeof sessions?.sessionFromRequest !== 'function') throw new Error('consent_flow_requires_sessions');
  if (typeof resolveAccount !== 'function') throw new Error('consent_flow_requires_resolveAccount');
  if (!(typeof secret === 'string' && enc.encode(secret).byteLength >= 32) &&
      !(secret?.type === 'secret' && secret.algorithm?.name === 'HMAC' &&
        secret.algorithm.hash?.name === 'SHA-256' && secret.algorithm.length >= 256 &&
        secret.usages.includes('sign') && secret.usages.includes('verify'))) throw new Error('consent_flow_requires_protected_signer');
  if (!authorizationServer.issuer || !stateStore?.issue || !stateStore?.consume) throw new Error('consent_flow_requires_issuer_and_durable_state');
  const issuer = authorizationServer.issuer;
  const digest = async (s) => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
  const snapshot = (v) => JSON.stringify([v.client.clientId, v.resource.id, v.resource.audience, [...v.scopes].sort(), v.redirectUri, v.codeChallenge, v.nonce ?? null, v.state ?? null]);
  if (typeof loginUrl !== 'function') throw new Error('consent_flow_requires_loginUrl');

  const signedIn = async (request) => {
    const s = await sessions.sessionFromRequest(request);
    const user = s?.user;
    if (!user?.id || !s?.sessionId) return null;
    // The session's selected account travels with the actor so the host can
    // honor selection (with its own membership check) instead of silently
    // falling back to the actor's default account.
    const accountId = s.accountId ?? s.session?.account_id ?? null;
    return { user, sessionId: String(s.sessionId), accountId: accountId ? String(accountId) : null };
  };
  const csrfFor = (sessionId, ticket) => sign(secret, JSON.stringify(['consent-csrf-v1', issuer, sessionId, ticket]));

  async function authorizeInteraction(request, validated) {
    const who = await signedIn(request);
    if (!who) {
      const next = new URL(request.url);
      return { response: new Response(null, { status: 302, headers: { location: loginUrl(next.toString(), request), 'cache-control': 'no-store' } }) };
    }
    const accountId = await resolveAccount({ user: who.user, request, accountId: who.accountId, sessionId: who.sessionId });
    if (!accountId) return { response: page('No account available', 'This sign-in is not a member of an account that can authorize this connection.', 403) };
    const url = new URL(request.url);
    const issued = now();
    const payload = b64url(enc.encode(JSON.stringify({
      q: url.search.slice(1), sid: await digest(who.sessionId), uid: who.user.id,
      accountId, issuer, request: snapshot(validated), exp: issued + ticketTtl,
      jti: b64url(crypto.getRandomValues(new Uint8Array(32))),
    })));
    const ticket = `${payload}.${await sign(secret, JSON.stringify(['consent-ticket-v1', issuer, payload]))}`;
    await stateStore.issue({ digest: await digest(ticket), issuer, actorId: who.user.id, expiresAt: issued + ticketTtl, now: issued });
    const resource = resourceView ? await resourceView(validated.resource) : { audience: validated.resource.audience, displayName: validated.resource.display_name || validated.resource.audience };
    const view = buildOAuthConsentView({
      company, resource,
      client: { clientId: validated.client.clientId, displayName: validated.client.name || validated.client.clientId },
      scopes: describeScopes ? await describeScopes(validated.scopes, validated.resource) : validated.scopes.map((scope, i) => {
        const d = (validated.scopeDetails || []).find((x) => x.scope === scope) || {};
        return { scope, label: d.label, description: d.description, category: d.category, sensitivity: d.sensitivity, sortOrder: d.sort_order ?? i };
      }),
      signedInEmail: who.user.email || null,
      authorizedAccount: accountId,
    });
    const scriptNonce = Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, '0')).join('');
    return {
      response: html(
        renderOAuthConsentHtml(view, {
          action: consentPath,
          authorizationId: ticket,
          csrfToken: await csrfFor(who.sessionId, ticket),
          scriptNonce,
        }),
        200,
        consentFormAction(validated.redirectUri, issuer),
        scriptNonce,
      ),
    };
  }

  async function handleConsent(request) {
    if (request.method !== 'POST') return page('Method not allowed', 'Use the consent form.', 405);
    // Browsers may send `Origin: null` on a same-origin form POST (for example under a
    // no-referrer policy). That is accepted only when Fetch Metadata proves the request is
    // same-origin; any other opaque or foreign origin is refused. The CSRF token still applies.
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    const foreign = origin === 'null' ? site !== 'same-origin' : Boolean(origin) && origin !== new URL(request.url).origin;
    if (foreign || (site && site !== 'same-origin' && site !== 'none')) return page('Request refused', 'Cross-origin consent submissions are not accepted.', 403);
    const who = await signedIn(request);
    if (!who) return page('Session expired', 'Sign in again and restart the connection.', 401);
    const form = new URLSearchParams(await request.text());
    const ticketValue = String(form.get('authorization_id') || '');
    const parts = ticketValue.split('.');
    const [payload, sig] = parts;
    if (parts.length !== 2 || !payload || !sig || !(await verify(secret, JSON.stringify(['consent-ticket-v1', issuer, payload]), sig))) return page('Request refused', 'This consent request is not valid.', 400);
    if (!(await verify(secret, JSON.stringify(['consent-csrf-v1', issuer, who.sessionId, ticketValue]), String(form.get('csrf_token') || '')))) return page('Request refused', 'This consent request is not valid.', 403);
    let ticket;
    try { ticket = JSON.parse(new TextDecoder().decode(fromB64url(payload))); } catch { return page('Request refused', 'This consent request is not valid.', 400); }
    if (ticket.issuer !== issuer || ticket.sid !== await digest(who.sessionId) || ticket.uid !== who.user.id) return page('Request refused', 'The signed-in session changed. Restart the connection.', 403);
    if (!(Number(ticket.exp) > now())) return page('Request expired', 'Restart the connection from your app.', 400);

    let validated;
    try { validated = await authorizationServer.validateAuthorizationRequest(Object.fromEntries(new URLSearchParams(ticket.q))); } catch (e) {
      if (e?.redirectable) return new Response(null, { status: 302, headers: { location: authorizationServer.errorRedirect(e), 'cache-control': 'no-store' } });
      return page('Request refused', 'This authorization request is no longer valid.', 400);
    }
    const accountId = await resolveAccount({ user: who.user, request, accountId: who.accountId, sessionId: who.sessionId });
    if (!accountId || accountId !== ticket.accountId) return page('Account changed', 'Restart the connection for the selected account.', 403);
    if (snapshot(validated) !== ticket.request) return page('Request changed', 'Restart the connection to review the current permissions.', 400);
    if (!['approve', 'deny'].includes(form.get('decision'))) return page('Request refused', 'Choose authorize or cancel.', 400);
    // Consume before either approval or denial; concurrent/replayed submissions
    // cannot issue a second authorization code.
    if (!await stateStore.consume({ digest: await digest(ticketValue), issuer, actorId: who.user.id, now: now() })) {
      return page('Consent unavailable', 'This form has already been submitted or is no longer available. Check the connection in the requesting app before starting again.', 400);
    }
    const redirect = (location) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } });
    if (form.get('decision') !== 'approve') {
      return redirect(authorizationServer.errorRedirect(Object.assign(new OAuthError('access_denied', 'the resource owner denied the request'), { redirectable: true, redirectUri: validated.redirectUri, state: validated.state })));
    }
    try {
      return redirect(await authorizationServer.approveAuthorization({ request: validated, actorId: who.user.id, accountId }));
    } catch (e) {
      if (e?.redirectable) return redirect(authorizationServer.errorRedirect(e));
      return page('Authorization failed', 'The connection could not be authorized.', e?.status || 500);
    }
  }

  return Object.freeze({ authorizeInteraction, handleConsent, consentPath });
}
