import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyPortableIdentityMigrations } from '../migrations/apply-portable.js';
import { createAuthorizationServer } from '../src/oauth/authorization-server.js';
import { createPortableOAuthStore } from '../src/oauth/oauth-store.js';

const ISS = 'https://as.example.test';
const RES = 'https://rc.example.test/mcp';
const CB = 'https://app.example.test/cb';
const SECRET = 'cs_' + 'x'.repeat(40);
const sha = async (s) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).toString('hex');

function d1(sqlite) {
  return { prepare(sql) { const st = sqlite.prepare(sql); let p = []; const o = { bind(...a) { p = a; return o; }, async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { const r = st.run(...p); return { success: true, meta: { changes: r.changes } }; } }; return o; }, exec: async (s) => sqlite.exec(s), batch: async () => [] };
}
async function fixture({ confidentialClients = true, canIntrospect = null } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(sqlite, { includeOAuthServer: true });
  const t = 1_700_000_000, clock = { t };
  sqlite.prepare(`INSERT INTO accounts (id,display_name,email,created_at,updated_at) VALUES ('acct_a','a','a@x.test',?,?)`).run(t, t);
  sqlite.prepare(`INSERT INTO identity_users (id,email,created_at,updated_at) VALUES ('user_a','a@x.test',?,?)`).run(t, t);
  sqlite.prepare(`INSERT INTO identity_oauth_resources (id,audience,display_name,created_at,updated_at) VALUES ('res_rc',?,?,?,?)`).run(RES, 'rc', t, t);
  for (const s of ['openid', 'terminal.read']) {
    sqlite.prepare(`INSERT INTO identity_oauth_scopes (scope,label,description,created_at,updated_at) VALUES (?,?,?,?,?)`).run(s, s, s, t, t);
    sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required) VALUES ('res_rc',?,?)`).run(s, s === 'openid' ? 1 : 0);
  }
  const store = createPortableOAuthStore(d1(sqlite));
  const server = createAuthorizationServer({
    issuer: ISS, store, resources: [RES], now: () => clock.t, confidentialClients, canIntrospect,
    endpoints: { authorization: ISS + '/authorize', token: ISS + '/token', registration: ISS + '/register', revocation: ISS + '/revoke', introspection: ISS + '/introspect' },
    authorizeAccount: async ({ actorId, accountId }) => actorId === 'user_a' && accountId === 'acct_a',
  });
  const add = async (clientId, method, secret) => store.insertClient({
    id: 'oac_' + clientId, client_id: clientId, name: clientId, redirect_uris_json: JSON.stringify([CB]),
    grant_types_json: JSON.stringify(['authorization_code', 'refresh_token']), registration_method: 'static',
    token_endpoint_auth_method: method, client_secret_hash: secret ? await sha(secret) : null, now: t,
  });
  await add('conf_basic', 'client_secret_basic', SECRET);
  await add('conf_post', 'client_secret_post', SECRET);
  await add('conf_other', 'client_secret_basic', 'other-' + SECRET);
  await add('pub', 'none', null);
  return { sqlite, server, clock };
}
const basic = (id, secret) => 'Basic ' + Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64');
async function codeFor(server, clientId, verifierSeed = 'v') {
  const verifier = verifierSeed.repeat(43) + 'A';
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const request = await server.validateAuthorizationRequest({ response_type: 'code', client_id: clientId, redirect_uri: CB, state: 's', scope: 'terminal.read', resource: RES, code_challenge: challenge, code_challenge_method: 'S256' });
  const url = new URL(await server.approveAuthorization({ request, actorId: 'user_a', accountId: 'acct_a' }));
  return { code: url.searchParams.get('code'), verifier };
}
const grant = (clientId, a, extra = {}) => ({ grant_type: 'authorization_code', client_id: clientId, code: a.code, code_verifier: a.verifier, redirect_uri: CB, ...extra });

test('confidential client: correct secret by registered method succeeds, wrong/missing/wrong-method fails', async () => {
  const { server } = await fixture();
  const ok = await server.token(grant('conf_basic', await codeFor(server, 'conf_basic')), { authorization: basic('conf_basic', SECRET) });
  assert.equal(ok.token_type, 'Bearer');
  await assert.rejects(server.token(grant('conf_basic', await codeFor(server, 'conf_basic'))), { code: 'invalid_client' });
  await assert.rejects(server.token(grant('conf_basic', await codeFor(server, 'conf_basic')), { authorization: basic('conf_basic', 'nope') }), { code: 'invalid_client' });
  // method mismatch: client registered for basic must not authenticate by body
  await assert.rejects(server.token({ ...grant('conf_basic', await codeFor(server, 'conf_basic')), client_secret: SECRET }), { code: 'invalid_client' });
  const post = await server.token({ ...grant('conf_post', await codeFor(server, 'conf_post')), client_secret: SECRET });
  assert.ok(post.access_token);
  await assert.rejects(server.token(grant('conf_post', await codeFor(server, 'conf_post')), { authorization: basic('conf_post', SECRET) }), { code: 'invalid_client' });
});

test('public client may not present a secret; header/body mismatches are refused', async () => {
  const { server } = await fixture();
  await assert.rejects(server.token({ ...grant('pub', await codeFor(server, 'pub')), client_secret: 'x' }), { code: 'invalid_client' });
  await assert.rejects(server.token(grant('conf_basic', await codeFor(server, 'conf_basic')), { authorization: basic('conf_other', SECRET) }), { code: 'invalid_request' });
  await assert.rejects(server.token({ ...grant('conf_basic', await codeFor(server, 'conf_basic')), client_secret: SECRET }, { authorization: basic('conf_basic', SECRET) }), { code: 'invalid_request' });
});

test('confidential clients fail closed when the host did not enable them', async () => {
  const { server } = await fixture({ confidentialClients: false });
  await assert.rejects(server.token(grant('conf_basic', await codeFor(server, 'conf_basic')), { authorization: basic('conf_basic', SECRET) }), { code: 'invalid_client' });
  assert.deepEqual((await server.metadata()).token_endpoint_auth_methods_supported, ['none']);
  assert.equal((await server.metadata()).introspection_endpoint, undefined);
});

test('metadata advertises confidential auth and introspection only when enabled', async () => {
  const { server } = await fixture();
  const m = await server.metadata();
  assert.deepEqual(m.token_endpoint_auth_methods_supported, ['none', 'client_secret_basic', 'client_secret_post']);
  assert.equal(m.introspection_endpoint, ISS + '/introspect');
});

test('HTTP: invalid_client from Basic attempt carries WWW-Authenticate; secrets are not echoed', async () => {
  const { server } = await fixture();
  const a = await codeFor(server, 'conf_basic');
  const res = await server.handleTokenRequest(new Request(ISS + '/token', { method: 'POST', headers: { authorization: basic('conf_basic', 'bad-secret-value'), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(grant('conf_basic', a)).toString() }));
  assert.equal(res.status, 401);
  assert.match(res.headers.get('www-authenticate'), /^Basic/);
  assert.ok(!(await res.text()).includes('bad-secret-value'));
});

test('introspection: active for own token, inactive for revoked/foreign/garbage, requires confidential caller', async () => {
  const { server } = await fixture();
  const t = await server.token(grant('conf_basic', await codeFor(server, 'conf_basic')), { authorization: basic('conf_basic', SECRET) });
  const auth = { authorization: basic('conf_basic', SECRET) };
  const own = await server.introspect({ token: t.access_token }, auth);
  assert.equal(own.active, true);
  assert.equal(own.client_id, 'conf_basic'); assert.equal(own.sub, 'user_a'); assert.equal(own.aud, RES); assert.equal(own.iss, ISS);
  assert.deepEqual(own.scope.split(' ').sort(), ['openid', 'terminal.read']); assert.equal(own.token_type, 'Bearer');
  assert.equal((await server.introspect({ token: t.refresh_token, token_type_hint: 'refresh_token' }, auth)).active, true);
  assert.deepEqual(await server.introspect({ token: t.access_token }, { authorization: basic('conf_other', 'other-' + SECRET) }), { active: false });
  assert.deepEqual(await server.introspect({ token: 'garbage' }, auth), { active: false });
  await assert.rejects(server.introspect({ token: t.access_token, client_id: 'pub' }), { code: 'invalid_client' });
  await assert.rejects(server.introspect({ token: t.access_token }, { authorization: basic('conf_basic', 'wrong') }), { code: 'invalid_client' });
  await server.revoke({ token: t.refresh_token }, auth);
  assert.deepEqual(await server.introspect({ token: t.access_token }, auth), { active: false });
});

test('introspection: host policy may widen caller reach; expiry makes tokens inactive', async () => {
  const { server, clock } = await fixture({ canIntrospect: async ({ caller, tokenClientId }) => caller.clientId === 'conf_other' && tokenClientId === 'conf_basic' });
  const t = await server.token(grant('conf_basic', await codeFor(server, 'conf_basic')), { authorization: basic('conf_basic', SECRET) });
  const other = { authorization: basic('conf_other', 'other-' + SECRET) };
  assert.equal((await server.introspect({ token: t.access_token }, other)).active, true);
  clock.t += 3601;
  assert.deepEqual(await server.introspect({ token: t.access_token }, other), { active: false });
});
