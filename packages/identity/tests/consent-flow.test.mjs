import assert from 'node:assert/strict';
import test from 'node:test';
import { createConsentFlow } from '../src/oauth/consent-flow.js';

const ISSUER = 'https://issuer.example.test';
const RESOURCE = 'https://issuer.example.test/mcp';
const SECRET = 'test-consent-secret-that-is-at-least-32-bytes';

async function fixture(redirectUri, { sessionAccountId = null, resolveAccount = null } = {}) {
  const validated = {
    client: { clientId: 'client_1', name: 'ChatGPT' },
    resource: { id: 'res_agentsam', audience: RESOURCE, display_name: 'AgentSam' },
    scopes: ['terminal.read'],
    scopeDetails: [{
      scope: 'terminal.read',
      label: 'Read terminal output',
      description: 'Read output from an authorized machine.',
      sort_order: 1,
    }],
    redirectUri,
    state: 'client-state',
    codeChallenge: 'A'.repeat(43),
    nonce: null,
  };

  let issuedDigest = null;
  let consumed = false;
  const authorizationServer = {
    issuer: ISSUER,
    async validateAuthorizationRequest(params) {
      assert.equal(params.client_id, 'client_1');
      assert.equal(params.redirect_uri, redirectUri);
      return validated;
    },
    async approveAuthorization({ request }) {
      const callback = new URL(request.redirectUri);
      callback.searchParams.set('code', 'test-authorization-code');
      if (request.state) callback.searchParams.set('state', request.state);
      callback.searchParams.set('iss', ISSUER);
      return callback.toString();
    },
    errorRedirect() {
      return redirectUri;
    },
  };
  const stateStore = {
    async issue({ digest }) {
      issuedDigest = digest;
    },
    async consume({ digest }) {
      if (consumed || digest !== issuedDigest) return false;
      consumed = true;
      return true;
    },
  };
  const flow = createConsentFlow({
    authorizationServer,
    sessions: {
      async sessionFromRequest() {
        return {
          user: { id: 'user_1', email: 'sam@example.test' },
          sessionId: 'session_1',
          accountId: sessionAccountId,
        };
      },
    },
    resolveAccount: resolveAccount || (async () => 'account_1'),
    secret: SECRET,
    stateStore,
    loginUrl: (next) => next,
    consentPath: '/oauth/mcp/consent',
    now: () => 1_700_000_000,
  });

  const authorizeUrl = new URL(ISSUER + '/oauth/mcp/authorize');
  for (const [key, value] of Object.entries({
    client_id: 'client_1',
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: 'terminal.read',
    resource: RESOURCE,
    state: 'client-state',
    code_challenge: validated.codeChallenge,
    code_challenge_method: 'S256',
  })) authorizeUrl.searchParams.set(key, value);

  const { response } = await flow.authorizeInteraction(new Request(authorizeUrl), validated);
  const html = await response.clone().text();
  const authorizationId = html.match(/name="authorization_id" value="([^"]+)"/)?.[1];
  const csrfToken = html.match(/name="csrf_token" value="([^"]+)"/)?.[1];
  assert.ok(authorizationId, 'consent ticket is rendered');
  assert.ok(csrfToken, 'CSRF token is rendered');

  return {
    flow,
    response,
    authorizationId,
    csrfToken,
    submit: () => {
      const body = new URLSearchParams({
        authorization_id: authorizationId,
        csrf_token: csrfToken,
        decision: 'approve',
      });
      return flow.handleConsent(new Request(ISSUER + '/oauth/mcp/consent', {
        method: 'POST',
        headers: {
          origin: ISSUER,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      }));
    },
  };
}

test('consent CSP permits the validated external callback and the one-use flow completes', async () => {
  const f = await fixture('https://chatgpt.com/connector_platform_oauth_redirect');
  const policy = f.response.headers.get('content-security-policy');
  const html = await f.response.clone().text();
  const nonce = policy.match(/script-src 'nonce-([^']+)'/)?.[1];

  assert.ok(nonce, 'the consent submit guard must receive a CSP nonce');
  assert.ok(html.includes(`<script nonce="${nonce}">`), 'the submit guard must use the matching nonce');
  assert.match(html, /form\.dataset\.submitting = 'true'/, 'a second submit must be prevented client-side');
  assert.match(
    policy,
    /form-action 'self' https:\/\/chatgpt\.com(?:;|$)/,
    'the validated external callback origin must be allowed after the consent POST redirect',
  );

  const response = await f.submit();
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin, 'https://chatgpt.com');
  assert.equal(location.pathname, '/connector_platform_oauth_redirect');
  assert.equal(location.searchParams.get('code'), 'test-authorization-code');
  assert.equal(location.searchParams.get('state'), 'client-state');

  const replay = await f.submit();
  assert.equal(replay.status, 400);
  assert.match(await replay.text(), /Consent unavailable/);
});

test('same-origin plugin callbacks retain the strict self-only form-action policy', async () => {
  const f = await fixture(ISSUER + '/api/plugins/oauth/callback');
  const policy = f.response.headers.get('content-security-policy');

  assert.match(policy, /form-action 'self'(?:;|$)/);
  assert.doesNotMatch(policy, /form-action 'self' https:\/\//);
});

test('loopback and native-app redirects receive only their registered transport class', async () => {
  const loopback = await fixture('http://127.0.0.1:43123/oauth/callback');
  assert.match(
    loopback.response.headers.get('content-security-policy'),
    /form-action 'self' http:\/\/127\.0\.0\.1:43123(?:;|$)/,
  );

  const native = await fixture('cursor://anysphere/oauth/callback');
  assert.match(
    native.response.headers.get('content-security-policy'),
    /form-action 'self' cursor:(?:;|$)/,
  );
});

test('the session-selected account reaches resolveAccount instead of the default', async () => {
  const seen = [];
  const f = await fixture('https://chatgpt.com/connector_platform_oauth_redirect', {
    sessionAccountId: 'account_selected',
    resolveAccount: async ({ user, accountId, sessionId }) => {
      seen.push({ userId: user.id, accountId, sessionId });
      return accountId;
    },
  });
  assert.equal(f.response.status, 200);
  assert.deepEqual(seen, [{ userId: 'user_1', accountId: 'account_selected', sessionId: 'session_1' }]);
  const response = await f.submit();
  assert.equal(response.status, 302);
  assert.equal(seen.length, 2, 'consent submission re-resolves the same selected account');
  assert.ok(seen.every((entry) => entry.accountId === 'account_selected'));
});
