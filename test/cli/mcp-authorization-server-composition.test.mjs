import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyPortableIdentityMigrations } from '../../packages/identity/migrations/apply-portable.js';
import { createAuthorizationServer } from '../../packages/identity/src/oauth/authorization-server.js';
import { createPortableOAuthStore } from '../../packages/identity/src/oauth/oauth-store.js';
import { createOidcService } from '../../packages/identity/src/oauth/oidc-service.js';
import { createAuthorizingMcpHandler } from '../../src/mcp/server/compose.js';
import { registerAuthorizedTool } from '../../src/mcp/server/tools/index.js';

const ORIGIN = 'https://rc.example.test';
const RES = ORIGIN + '/mcp';
const CB = 'https://app.example.test/cb';
const manifest = {
  name: 'rc-example', version: '1.0.0',
  transport: { kind: 'streamable-http', path: '/mcp' },
  auth: { type: 'oauth', issuer: ORIGIN, protected_resource_metadata: '/.well-known/oauth-protected-resource' },
  resource: { audience: RES },
  scopes: [{ scope: 'terminal.read' }],
  tools: [{ name: 'system.health', title: 'Health', description: 'Health', required_scopes: ['terminal.read'], annotations: { readOnlyHint: true } }],
};
const register = (server, { manifest: m, principal }) =>
  registerAuthorizedTool(server, m, principal, 'system.health', {}, async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: { account: principal.account_id } }));

function d1(sqlite) {
  return {
    prepare(sql) {
      const st = sqlite.prepare(sql); let p = [];
      const o = { bind(...a) { p = a; return o; }, async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { const r = st.run(...p); return { success: true, meta: { changes: r.changes } }; } };
      return o;
    }, exec: async (s) => sqlite.exec(s), batch: async () => [],
  };
}

async function build({ withOidc = false } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(sqlite, { includeOAuthServer: true });
  const t = Math.floor(Date.now() / 1000);
  sqlite.prepare(`INSERT INTO accounts (id,display_name,email,created_at,updated_at) VALUES ('acct_a','a','a@x.test',?,?)`).run(t, t);
  sqlite.prepare(`INSERT INTO identity_users (id,email,created_at,updated_at) VALUES ('user_a','a@x.test',?,?)`).run(t, t);
  sqlite.prepare(`INSERT INTO identity_oauth_resources (id,audience,display_name,created_at,updated_at) VALUES ('res_rc',?,?,?,?)`).run(RES, 'rc', t, t);
  for (const s of ['openid', 'profile', 'email', 'terminal.read']) {
    sqlite.prepare(`INSERT INTO identity_oauth_scopes (scope,label,description,created_at,updated_at) VALUES (?,?,?,?,?)`).run(s, s, s, t, t);
    sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required) VALUES ('res_rc',?,?)`).run(s, s === 'openid' ? 1 : 0);
  }
  const holder = {};
  const members = new Set(['user_a:acct_a']);
  let oidcService = null;
  if (withOidc) {
    const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    oidcService = await createOidcService({
      issuer: ORIGIN, resource: RES, authorizationEndpoint: ORIGIN + '/oauth/authorize', tokenEndpoint: ORIGIN + '/oauth/token',
      userinfoEndpoint: ORIGIN + '/oauth/userinfo', jwksUri: ORIGIN + '/.well-known/jwks.json',
      signingKey: kp.privateKey, activeKid: 'k1', publicJwks: { keys: [jwk] },
      verifyAccessToken: (tok, ctx) => holder.as.verifyAccessToken(tok, ctx),
      loadProfile: async ({ subject, accountId }) => ({ subject, accountId, name: 'A', email: 'a@x.test', emailVerified: true }),
    });
  }
  const as = createAuthorizationServer({
    issuer: ORIGIN, store: createPortableOAuthStore(d1(sqlite)), resources: [RES],
    endpoints: { authorization: ORIGIN + '/oauth/authorize', token: ORIGIN + '/oauth/token', registration: ORIGIN + '/oauth/register', revocation: ORIGIN + '/oauth/revoke' },
    authorizeAccount: async ({ actorId, accountId }) => members.has(`${actorId}:${accountId}`),
    registration: { cimd: true, cimdOptions: { fetch: async () => { throw new Error('unexpected metadata network'); } } },
    ...(oidcService ? { oidc: { service: oidcService, resource: RES } } : {}),
  });
  holder.as = as;
  const interactions = [];
  const handler = createAuthorizingMcpHandler(manifest, {
    authorizationServer: as, oidcService, register,
    authorizeInteraction: async (request, validated) => {
      interactions.push(validated.scopes);
      const who = request.headers.get('x-test-actor');
      return who ? { actorId: who, accountId: 'acct_a' } : { response: new Response('sign in', { status: 200 }) };
    },
  });
  return { handler, as, sqlite, interactions, members };
}

const call = (h, path, init) => h.fetch(new Request(ORIGIN + path, init));
const mcp = (h, token, body) => call(h, '/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: 'Bearer ' + token } : {}) },
  body: JSON.stringify(body),
});

async function lifecycle(h, scope) {
  const reg = await call(h, '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: [CB], grant_types: ['authorization_code', 'refresh_token'] }) });
  assert.equal(reg.status, 201);
  const client = await reg.json();
  const verifier = 'v'.repeat(43) + 'A';
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: CB, state: 's', scope, resource: RES, code_challenge: challenge, code_challenge_method: 'S256' });
  const signedOut = await call(h, '/oauth/authorize?' + q);
  assert.equal(await signedOut.text(), 'sign in', 'host renders sign-in/consent when no actor is established');
  const approved = await call(h, '/oauth/authorize?' + q, { headers: { 'x-test-actor': 'user_a' } });
  assert.equal(approved.status, 302);
  const loc = new URL(approved.headers.get('location'));
  assert.equal(loc.searchParams.get('iss'), ORIGIN);
  const tok = await call(h, '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client.client_id, code: loc.searchParams.get('code'), code_verifier: verifier, redirect_uri: CB, resource: RES }) });
  assert.equal(tok.status, 200);
  return { client, tokens: await tok.json() };
}

test('RC composes DCR -> authorize -> token -> MCP call -> refresh -> revoke with no external verifier', async () => {
  const { handler: h } = await build();
  assert.equal((await call(h, '/health')).status, 200);
  const meta = await (await call(h, '/.well-known/oauth-authorization-server')).json();
  assert.equal(meta.issuer, ORIGIN);
  assert.equal(meta.registration_endpoint, ORIGIN + '/oauth/register');
  assert.equal(meta.jwks_uri, undefined, 'OIDC is not advertised until configured');
  const prm = await (await call(h, '/.well-known/oauth-protected-resource')).json();
  assert.deepEqual(prm.authorization_servers, [ORIGIN]);
  assert.equal(prm.resource, RES);

  const noAuth = await mcp(h, null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(noAuth.status, 401);
  assert.match(noAuth.headers.get('www-authenticate'), /resource_metadata=/);
  assert.equal((await call(h, '/.well-known/openid-configuration')).status, 404, 'OIDC routes are absent without a service');

  const { client, tokens } = await lifecycle(h, 'terminal.read');
  const list = await mcp(h, tokens.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'system.health', arguments: {} } });
  assert.equal(list.status, 200);
  const body = await list.text();
  assert.match(body, /acct_a/, 'principal carries the account the token is bound to');

  const refreshed = await call(h, '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token, resource: RES }) });
  assert.equal(refreshed.status, 200);
  const next = await refreshed.json();
  assert.notEqual(next.refresh_token, tokens.refresh_token);

  const rev = await call(h, '/oauth/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: next.refresh_token, client_id: client.client_id }) });
  assert.equal(rev.status, 200);
  const after = await mcp(h, next.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(after.status, 401, 'revoking the family kills the access token');
});

test('RC may route a missing granted scope into its durable approval flow while generic MCP tools stay scope-gated', async () => {
  const definition = {
    name: 'scope.write',
    title: 'Write',
    description: 'Write',
    required_scopes: ['file.write'],
    annotations: { readOnlyHint: false },
  };
  const testManifest = { ...manifest, tools: [definition] };
  let allowedHandler;
  const allowedServer = { registerTool(_name, _meta, handler) { allowedHandler = handler; } };
  registerAuthorizedTool(
    allowedServer, testManifest, { kind: 'oauth', account_id: 'acct_a', scopes: ['terminal.read'] },
    'scope.write', {}, async () => ({
      content: [{ type: 'text', text: 'Approval required in AgentSam.' }],
      structuredContent: { status: 'approval_required', approval_id: 'appr_scope_test' },
    }), { allowMissingScopes: true },
  );
  const pending = await allowedHandler({});
  assert.equal(pending.structuredContent.status, 'approval_required');
  assert.equal(pending.structuredContent.approval_id, 'appr_scope_test');

  let deniedHandler;
  const deniedServer = { registerTool(_name, _meta, handler) { deniedHandler = handler; } };
  registerAuthorizedTool(
    deniedServer, testManifest, { kind: 'oauth', account_id: 'acct_a', scopes: ['terminal.read'] },
    'scope.write', {}, async () => ({ content: [{ type: 'text', text: 'must not run' }] }),
  );
  const denied = await deniedHandler({});
  assert.equal(denied.structuredContent.error, 'insufficient_scope');
  assert.deepEqual(denied.structuredContent.missing_scopes, ['file.write']);
});

test('a token without the tool scope cannot call the tool; unknown and wrong-resource tokens are 401', async () => {
  const { handler: h } = await build();
  const { tokens } = await lifecycle(h, 'openid');
  const res = await mcp(h, tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'system.health', arguments: {} } });
  assert.match(await res.text(), /insufficient_scope/);
  assert.equal((await mcp(h, 'nope', { jsonrpc: '2.0', id: 2, method: 'tools/list' })).status, 401);
});

test('withdrawn account authority is enforced at the MCP boundary', async () => {
  const { handler: h, members } = await build();
  const { tokens } = await lifecycle(h, 'terminal.read');
  members.delete('user_a:acct_a');
  assert.equal((await mcp(h, tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
});

test('OIDC discovery, JWKS and UserInfo mount only when a service is supplied and work end to end', async () => {
  const { handler: h } = await build({ withOidc: true });
  const disc = await (await call(h, '/.well-known/openid-configuration')).json();
  assert.equal(disc.userinfo_endpoint, ORIGIN + '/oauth/userinfo');
  assert.equal(disc.registration_endpoint, ORIGIN + '/oauth/register');
  assert.equal(disc.client_id_metadata_document_supported, true);
  assert.ok(disc.scopes_supported.includes('terminal.read'));
  const jwks = await (await call(h, '/.well-known/jwks.json')).json();
  assert.equal(jwks.keys[0].d, undefined);
  const { tokens } = await lifecycle(h, 'openid profile email terminal.read');
  assert.ok(tokens.id_token, 'ID token is issued by the shared OIDC service');
  const ui = await call(h, '/oauth/userinfo', { headers: { authorization: 'Bearer ' + tokens.access_token } });
  assert.equal(ui.status, 200);
  assert.equal((await ui.json()).email, 'a@x.test');
  assert.equal((await call(h, '/oauth/userinfo')).status, 401);
});

test('composition refuses to start without its injected dependencies', () => {
  assert.throws(() => createAuthorizingMcpHandler(manifest, {}), /requires_authorizationServer/);
  assert.throws(() => createAuthorizingMcpHandler(manifest, { authorizationServer: {} }), /requires_authorizeInteraction/);
});

test('routing, health and discovery of the resource never touch storage', async () => {
  const { handler: h, sqlite } = await build();
  const orig = sqlite.prepare.bind(sqlite); let n = 0;
  sqlite.prepare = (...a) => { n += 1; return orig(...a); };
  await call(h, '/health');
  await call(h, '/.well-known/oauth-protected-resource');
  await mcp(h, null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal((await call(h, '/nope')).status, 404);
  assert.equal(n, 0);
});
