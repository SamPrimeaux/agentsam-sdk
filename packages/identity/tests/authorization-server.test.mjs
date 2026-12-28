import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyPortableIdentityMigrations } from '../migrations/apply-portable.js';
import { createAuthorizationServer } from '../src/oauth/authorization-server.js';
import { createPortableOAuthStore } from '../src/oauth/oauth-store.js';
import { createOidcService } from '../src/oauth/oidc-service.js';
import { OAuthError } from '../src/oauth/oauth-error.js';

const ISS = 'https://as.example.test';
const RES = 'https://rc.example.test/mcp';
const OTHER = 'https://other.example.test/mcp';
const CB = 'https://app.example.test/cb';

function d1(sqlite) { // minimal D1-shaped binding (async, bind/first/all/run)
  return {
    prepare(sql) {
      const st = sqlite.prepare(sql); let p = [];
      const o = { bind(...a) { p = a; return o; }, async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { const r = st.run(...p); return { success: true, meta: { changes: r.changes } }; } };
      return o;
    },
    exec: async (s) => sqlite.exec(s), batch: async () => [],
  };
}
async function fixture({ clock = { t: 1_700_000_000 }, extra = {} } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(sqlite, { includeOAuthServer: true });
  const t = clock.t;
  for (const [id, email] of [['acct_a', 'a@x.test'], ['acct_b', 'b@x.test']]) sqlite.prepare(`INSERT INTO accounts (id,display_name,email,created_at,updated_at) VALUES (?,?,?,?,?)`).run(id, id, email, t, t);
  for (const id of ['user_a', 'user_b']) sqlite.prepare(`INSERT INTO identity_users (id,email,created_at,updated_at) VALUES (?,?,?,?)`).run(id, id + '@x.test', t, t);
  for (const [id, aud] of [['res_rc', RES], ['res_other', OTHER]]) sqlite.prepare(`INSERT INTO identity_oauth_resources (id,audience,display_name,created_at,updated_at) VALUES (?,?,?,?,?)`).run(id, aud, id, t, t);
  for (const s of ['openid', 'profile', 'email', 'terminal.read', 'terminal.execute']) sqlite.prepare(`INSERT INTO identity_oauth_scopes (scope,label,description,created_at,updated_at) VALUES (?,?,?,?,?)`).run(s, s, s, t, t);
  for (const s of ['openid', 'profile', 'email', 'terminal.read', 'terminal.execute']) sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required) VALUES ('res_rc',?,?)`).run(s, s === 'openid' ? 1 : 0);
  sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required) VALUES ('res_other','openid',1)`).run();
  const members = new Set(['user_a:acct_a', 'user_b:acct_b']); // account authority is NOT user_id === account_id
  const store = createPortableOAuthStore(d1(sqlite));
  const build = (over) => createAuthorizationServer({
    issuer: ISS, store: over, resources: [RES, OTHER], now: () => clock.t,
    endpoints: { authorization: ISS + '/authorize', token: ISS + '/token', registration: ISS + '/register', revocation: ISS + '/revoke' },
    authorizeAccount: async ({ actorId, accountId }) => members.has(`${actorId}:${accountId}`),
    registration: { cimd: true, cimdOptions: { fetch: async () => { throw new Error('unexpected network'); } }, ...extra.registration },
    ...extra.server,
  });
  const server = build(store);
  return { sqlite, store, server, clock, members, build };
}
const pkce = async () => {
  const verifier = 'v'.repeat(43) + 'A';
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  return { verifier, challenge };
};
async function register(server, extra = {}) {
  return server.registerClient({ client_name: 'Test', redirect_uris: [CB], grant_types: ['authorization_code', 'refresh_token'], ...extra });
}
async function authorize(server, client, { actor = 'user_a', account = 'acct_a', scope = 'openid terminal.read', resource = RES, nonce, p } = {}) {
  const pk = p || await pkce();
  const request = await server.validateAuthorizationRequest({ response_type: 'code', client_id: client.client_id, redirect_uri: CB, state: 's1', scope, resource, code_challenge: pk.challenge, code_challenge_method: 'S256', nonce });
  const url = new URL(await server.approveAuthorization({ request, actorId: actor, accountId: account }));
  return { code: url.searchParams.get('code'), url, verifier: pk.verifier };
}
const exchange = (server, client, a, over = {}) => server.token({ grant_type: 'authorization_code', client_id: client.client_id, code: a.code, code_verifier: a.verifier, redirect_uri: CB, ...over });
const rejects = (promise, code) => assert.rejects(promise, (e) => e instanceof OAuthError && e.code === code, code);


test('authorization server fails fast when an OAuthStore adapter is incomplete', () => {
  assert.throws(() => createAuthorizationServer({
    issuer: ISS,
    store: {},
    resources: [RES],
    endpoints: { authorization: ISS + '/authorize', token: ISS + '/token' },
    authorizeAccount: async () => true,
  }), /oauth_store_contract_incomplete:getClient/);
});

test('DCR: registers a public client; rejects confidential auth, bad redirects, unknown scopes', async () => {
  const { server, sqlite } = await fixture();
  const c = await register(server, { scope: 'openid terminal.read' });
  assert.match(c.client_id, /^client_/);
  assert.equal(c.token_endpoint_auth_method, 'none');
  assert.equal(sqlite.prepare(`SELECT registration_method m, client_secret_hash s FROM identity_oauth_clients WHERE client_id=?`).get(c.client_id).m, 'dcr');
  await rejects(server.registerClient({ redirect_uris: [CB], token_endpoint_auth_method: 'client_secret_basic' }), 'invalid_client_metadata');
  for (const bad of ['http://evil.example.test/cb', 'https://a.test/cb#frag', 'javascript:alert(1)', 'not a uri', 'https://u:p@a.test/cb']) {
    await rejects(server.registerClient({ redirect_uris: [bad] }), 'invalid_client_metadata');
  }
  await rejects(server.registerClient({ redirect_uris: [CB], scope: 'terminal.root' }), 'invalid_client_metadata');
  await rejects(server.registerClient({ redirect_uris: [CB], response_types: ['token'] }), 'invalid_client_metadata');
  assert.ok(await server.registerClient({ redirect_uris: ['http://127.0.0.1:8123/cb', 'cursor://anysphere/callback'] }));
});

test('CIMD: validated fetch, URL/client_id match, SSRF guards, cache and fail-closed expiry', async () => {
  const calls = [];
  const doc = (over = {}) => ({ client_id: 'https://client.example.test/meta.json', client_name: 'Meta', redirect_uris: [CB], ...over });
  let body = doc(); let status = 200; let ctype = 'application/json'; let cc = 'max-age=120';
  const fetch = async (url, init) => { calls.push(url); assert.equal(init.redirect, 'error'); return new Response(JSON.stringify(body), { status, headers: { 'content-type': ctype, 'cache-control': cc } }); };
  const clock = { t: 1_700_000_000 };
  const { server, sqlite } = await fixture({ clock, extra: { registration: { cimd: true, cimdOptions: { fetch } } } });
  const id = 'https://client.example.test/meta.json';
  const c1 = await server.resolveClient(id);
  assert.equal(c1.registrationMethod, 'cimd');
  assert.equal(sqlite.prepare(`SELECT registration_method m FROM identity_oauth_clients WHERE client_id=?`).get(id).m, 'cimd');
  await server.resolveClient(id); assert.equal(calls.length, 1, 'cached');
  clock.t += 121; body = doc({ redirect_uris: ['https://client.example.test/new'] });
  assert.deepEqual((await server.resolveClient(id)).redirectUris, ['https://client.example.test/new']); assert.equal(calls.length, 2);
  clock.t += 121; status = 500; await rejects(server.resolveClient(id), 'temporarily_unavailable'); // stale never served, client told to retry
  status = 200; body = doc({ client_id: 'https://evil.example.test/x' }); clock.t += 1; await rejects(server.resolveClient(id), 'invalid_client');
  ctype = 'text/html'; body = doc(); await rejects(server.resolveClient(id), 'invalid_client'); ctype = 'application/json';
  for (const bad of ['http://client.example.test/m', 'https://localhost/m', 'https://127.0.0.1/m', 'https://10.0.0.5/m', 'https://x.internal/m', 'https://client.example.test/', 'https://client.example.test/a/../b', 'https://client.example.test/m#f']) {
    await rejects(server.resolveClient(bad), 'invalid_client');
  }
  assert.ok(calls.every((u) => u === id), 'no fetch to blocked targets');
  const off = await fixture({ extra: { registration: { cimd: false } } });
  await rejects(off.server.resolveClient(id), 'invalid_client');
});

test('CIMD negotiates mutually supported methods and grants without weakening DCR', async () => {
  const id = 'https://client.example.test/meta.json';
  let document = {
    client_id: id, client_name: 'Interoperability client', redirect_uris: [CB],
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    response_types: ['code'], jwks_uri: 'https://client.example.test/jwks.json',
    token_endpoint_auth_signing_alg: 'RS256',
  };
  const fetch = async () => new Response(JSON.stringify(document), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' } });
  const { server, clock, sqlite } = await fixture({ extra: { registration: { cimd: true, cimdOptions: { fetch } } } });
  const c = await server.resolveClient(id);
  assert.equal(c.tokenEndpointAuthMethod, 'none');
  assert.deepEqual(c.grantTypes, ['authorization_code', 'refresh_token']);
  assert.deepEqual((await server.metadata()).token_endpoint_auth_methods_supported, ['none']);
  const a = await authorize(server, { client_id: id });
  await rejects(exchange(server, { client_id: id }, a, { client_assertion: 'not-a-jwt', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' }), 'invalid_client');
  const tokens = await exchange(server, { client_id: id }, a);
  assert.equal((await server.verifyAccessToken(tokens.access_token, { resource: RES })).accountId, 'acct_a');
  const rotated = await server.token({ grant_type: 'refresh_token', client_id: id, refresh_token: tokens.refresh_token });
  await server.revoke({ client_id: id, token: rotated.refresh_token });
  assert.equal(await server.verifyAccessToken(rotated.access_token), null);
  await rejects(server.token({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', client_id: id }), 'unsupported_grant_type');
  await rejects(server.registerClient(document), 'invalid_client_metadata');
  clock.t += 61;
  document = { ...document, token_endpoint_auth_methods_supported: ['private_key_jwt'] };
  await rejects(server.resolveClient(id), 'invalid_client');
  document = { ...document, token_endpoint_auth_methods_supported: 'none' };
  await rejects(server.resolveClient(id), 'invalid_client');
});

test('full lifecycle: PKCE code -> resource-bound tokens -> verify; code is single use', async () => {
  const { server, sqlite } = await fixture();
  const client = await register(server);
  const a = await authorize(server, client);
  assert.equal(a.url.searchParams.get('iss'), ISS);
  assert.equal(a.url.searchParams.get('state'), 's1');
  const tok = await exchange(server, client, a);
  assert.equal(tok.token_type, 'Bearer'); assert.ok(tok.refresh_token);
  const ctx = await server.verifyAccessToken(tok.access_token, { issuer: ISS, resource: RES });
  assert.deepEqual({ ...ctx, expiresAt: undefined }, { issuer: ISS, resource: RES, subject: 'user_a', accountId: 'acct_a', clientId: client.client_id, scopes: ['openid', 'terminal.read'], tokenType: 'access', expiresAt: undefined, revoked: false });
  assert.equal(await server.verifyAccessToken(tok.access_token, { issuer: ISS, resource: OTHER }), null, 'cross-resource token refused');
  assert.equal(await server.verifyAccessToken(tok.access_token, { issuer: 'https://evil.test', resource: RES }), null);
  await rejects(exchange(server, client, a), 'invalid_grant');
  const row = sqlite.prepare(`SELECT account_id, resource_id, family_id FROM identity_oauth_access_tokens`).get();
  assert.deepEqual({ ...row }.account_id + row.resource_id, 'acct_ares_rc'); assert.ok(row.family_id);
});

test('code redemption is atomic under concurrency and burns on any failure', async () => {
  const { server } = await fixture();
  const client = await register(server);
  const a = await authorize(server, client);
  const results = await Promise.allSettled([exchange(server, client, a), exchange(server, client, a), exchange(server, client, a)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const b = await authorize(server, client);
  await rejects(exchange(server, client, b, { code_verifier: 'w'.repeat(44) }), 'invalid_grant'); // wrong PKCE
  await rejects(exchange(server, client, b), 'invalid_grant'); // burned by the failed attempt
});

test('code redemption checks client, redirect, resource and account consistency', async () => {
  const f = await fixture();
  const { server, members } = f;
  const c1 = await register(server); const c2 = await register(server);
  await rejects(exchange(server, c2, await authorize(server, c1)), 'invalid_grant');
  await rejects(exchange(server, c1, await authorize(server, c1), { redirect_uri: 'https://app.example.test/other' }), 'invalid_grant');
  await rejects(exchange(server, c1, await authorize(server, c1), { resource: OTHER }), 'invalid_target');
  const a = await authorize(server, c1); members.delete('user_a:acct_a');
  await rejects(exchange(server, c1, a), 'invalid_grant'); // authority withdrawn between approval and redemption
});

test('approval: actor must hold the account; user_id === account_id is not authority', async () => {
  const { server } = await fixture();
  const c = await register(server);
  await assert.rejects(authorize(server, c, { actor: 'user_a', account: 'acct_b' }), (e) => e.code === 'access_denied' && e.redirectable);
  await assert.rejects(authorize(server, c, { actor: 'acct_a', account: 'acct_a' }), (e) => e.code === 'access_denied');
});

test('authorization request validation: redirect, PKCE, resource and scope rules', async () => {
  const { server } = await fixture();
  const c = await register(server, { scope: 'openid terminal.read' });
  const { challenge } = await pkce();
  const ok = { response_type: 'code', client_id: c.client_id, redirect_uri: CB, scope: 'openid', resource: RES, code_challenge: challenge, code_challenge_method: 'S256' };
  assert.ok(await server.validateAuthorizationRequest(ok));
  await assert.rejects(server.validateAuthorizationRequest({ ...ok, redirect_uri: 'https://evil.test/cb' }), (e) => e.code === 'invalid_request' && !e.redirectable);
  for (const [over, code] of [[{ code_challenge_method: 'plain' }, 'invalid_request'], [{ code_challenge: 'short' }, 'invalid_request'], [{ resource: undefined }, 'invalid_target'], [{ resource: 'https://nope.test/mcp' }, 'invalid_target'], [{ scope: 'terminal.execute' }, 'invalid_scope'], [{ scope: 'openid nonsense' }, 'invalid_scope'], [{ response_type: 'token' }, 'unsupported_response_type']]) {
    await assert.rejects(server.validateAuthorizationRequest({ ...ok, ...over }), (e) => e.code === code && e.redirectable, code);
  }
});

test('refresh: rotation issues a new pair; replay of a rotated token revokes the whole family', async () => {
  const { server, clock } = await fixture();
  const client = await register(server);
  const t1 = await exchange(server, client, await authorize(server, client));
  const t2 = await server.token({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: t1.refresh_token });
  assert.notEqual(t2.refresh_token, t1.refresh_token);
  assert.ok(await server.verifyAccessToken(t2.access_token, { issuer: ISS, resource: RES }));
  clock.t += 31; // past the retry window
  await rejects(server.token({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: t1.refresh_token }), 'invalid_grant'); // replay
  assert.equal(await server.verifyAccessToken(t2.access_token, { issuer: ISS, resource: RES }), null, 'family access token revoked');
  await rejects(server.token({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: t2.refresh_token }), 'invalid_grant', 'family refresh token revoked');
});

test('refresh: a lost response or a parallel refresh is retried, not treated as theft', async () => {
  const { server, clock } = await fixture();
  const c = await register(server);
  const t1 = await exchange(server, c, await authorize(server, c));
  const refresh = (token) => server.token({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: token });
  await refresh(t1.refresh_token); // the client never receives this response
  clock.t += 20;
  const retried = await refresh(t1.refresh_token);
  assert.ok(await server.verifyAccessToken(retried.access_token, { issuer: ISS, resource: RES }));
  const parallel = await Promise.all([1, 2].map(() => refresh(retried.refresh_token)));
  for (const pair of parallel) assert.ok(await server.verifyAccessToken(pair.access_token, { issuer: ISS, resource: RES }));
});

test('refresh: a failure while issuing the replacement leaves the old token usable', async () => {
  const { server, store, clock, build } = await fixture();
  const c = await register(server);
  const t1 = await exchange(server, c, await authorize(server, c));
  const grant = { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t1.refresh_token };
  const broken = build({ ...store, insertAccessToken: async () => { throw new Error('d1 unavailable'); } });
  await assert.rejects(broken.token(grant), /d1 unavailable/);
  clock.t += 3600; // long after the retry window
  assert.ok((await server.token(grant)).refresh_token);
});

test('refresh: strict mode rotates once; scope can narrow but never widen; other clients refused', async () => {
  const { server } = await fixture({ extra: { server: { ttl: { refreshReuseGrace: 0 } } } });
  const c = await register(server); const other = await register(server);
  const t1 = await exchange(server, c, await authorize(server, c, { scope: 'openid terminal.read' }));
  const r = await Promise.allSettled([1, 2].map(() => server.token({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t1.refresh_token })));
  assert.ok(r.filter((x) => x.status === 'fulfilled').length <= 1);
  for (const result of r.filter((x) => x.status === 'fulfilled')) {
    assert.equal(await server.verifyAccessToken(result.value.access_token, { issuer: ISS, resource: RES }), null, 'concurrent replay revokes even a concurrently minted token');
  }
  const t = await exchange(server, c, await authorize(server, c, { scope: 'openid terminal.read' }));
  await rejects(server.token({ grant_type: 'refresh_token', client_id: other.client_id, refresh_token: t.refresh_token }), 'invalid_grant');
  await rejects(server.token({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token, scope: 'terminal.execute' }), 'invalid_scope');
  const narrowed = await server.token({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token, scope: 'terminal.read' });
  assert.equal(narrowed.scope, 'terminal.read');
});

test('revocation kills the family; another client cannot revoke', async () => {
  const { server } = await fixture();
  const c = await register(server); const other = await register(server);
  const t = await exchange(server, c, await authorize(server, c));
  await server.revoke({ token: t.refresh_token, client_id: other.client_id });
  assert.ok(await server.verifyAccessToken(t.access_token, { issuer: ISS, resource: RES }));
  await server.revoke({ token: t.refresh_token, client_id: c.client_id });
  assert.equal(await server.verifyAccessToken(t.access_token, { issuer: ISS, resource: RES }), null);
  await server.revoke({ token: 'unknown', client_id: c.client_id }); // silent success
});

test('token expiry and withdrawn account authority fail verification', async () => {
  const { server, clock, members } = await fixture();
  const c = await register(server);
  const t = await exchange(server, c, await authorize(server, c));
  members.delete('user_a:acct_a');
  assert.equal(await server.verifyAccessToken(t.access_token, { issuer: ISS, resource: RES }), null);
  members.add('user_a:acct_a'); assert.ok(await server.verifyAccessToken(t.access_token, { issuer: ISS, resource: RES }));
  clock.t += 3601; assert.equal(await server.verifyAccessToken(t.access_token, { issuer: ISS, resource: RES }), null);
});

test('historical NULL-bound rows are never redeemed, refreshed or verified, and nothing is inferred for them', async () => {
  const { server, sqlite, clock } = await fixture();
  const c = await register(server);
  const sha = async (s) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).toString('hex');
  const t = clock.t; const { challenge, verifier } = await pkce();
  sqlite.prepare(`INSERT INTO identity_oauth_authorization_codes (code_hash,client_id,user_id,redirect_uri,scopes_json,code_challenge,code_challenge_method,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(await sha('oldcode'), c.client_id, 'user_a', CB, '["openid"]', challenge, 'S256', t + 60, t);
  sqlite.prepare(`INSERT INTO identity_oauth_access_tokens (token_hash,client_id,user_id,scopes_json,expires_at,created_at) VALUES (?,?,?,?,?,?)`).run(await sha('oldaccess'), c.client_id, 'user_a', '["openid"]', t + 999, t);
  sqlite.prepare(`INSERT INTO identity_oauth_refresh_tokens (token_hash,client_id,user_id,scopes_json,expires_at,created_at) VALUES (?,?,?,?,?,?)`).run(await sha('oldrefresh'), c.client_id, 'user_a', '["openid"]', t + 999, t);
  await rejects(server.token({ grant_type: 'authorization_code', client_id: c.client_id, code: 'oldcode', code_verifier: verifier, redirect_uri: CB }), 'invalid_grant');
  await rejects(server.token({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: 'oldrefresh' }), 'invalid_grant');
  assert.equal(await server.verifyAccessToken('oldaccess', { issuer: ISS, resource: RES }), null);
  assert.equal(sqlite.prepare(`SELECT count(*) n FROM identity_oauth_access_tokens WHERE account_id IS NOT NULL`).get().n, 0);
  assert.equal(sqlite.prepare(`SELECT count(*) n FROM identity_oauth_refresh_tokens WHERE rotated_at IS NOT NULL`).get().n, 0);
});

test('HTTP handlers return RFC error bodies with no-store', async () => {
  const { server } = await fixture();
  const reg = await server.handleRegistrationRequest(new Request(ISS + '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [CB] }) }));
  assert.equal(reg.status, 201);
  const bad = await server.handleTokenRequest(new Request(ISS + '/token', { method: 'POST', body: 'grant_type=password' }));
  assert.equal(bad.status, 400); assert.equal((await bad.json()).error, 'unsupported_grant_type');
  assert.equal(bad.headers.get('cache-control'), 'no-store');
  const regBad = await server.handleRegistrationRequest(new Request(ISS + '/register', { method: 'POST', body: '{nope' }));
  assert.equal((await regBad.json()).error, 'invalid_client_metadata');
});

test('OIDC integration (#1082 service): nonce/aud in ID token, UserInfo via verified access token, merged metadata', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const clock = { t: 1_700_000_000 };
  const holder = {};
  const service = await createOidcService({
    issuer: ISS, resource: RES, authorizationEndpoint: ISS + '/authorize', tokenEndpoint: ISS + '/token', userinfoEndpoint: ISS + '/userinfo', jwksUri: ISS + '/jwks',
    signingKey: kp.privateKey, activeKid: 'k1', publicJwks: { keys: [jwk] }, now: () => clock.t,
    verifyAccessToken: (tok, ctx) => holder.server.verifyAccessToken(tok, ctx),
    loadProfile: async ({ subject, accountId }) => ({ subject, accountId, name: 'Test User', email: 'a@x.test', emailVerified: true }),
  });
  const f = await fixture({ clock, extra: { server: { oidc: { service, resource: RES } } } });
  holder.server = f.server; const { server } = f;
  const meta = await server.metadata();
  assert.equal(meta.registration_endpoint, ISS + '/register');
  assert.equal(meta.client_id_metadata_document_supported, true);
  assert.equal(meta.jwks_uri, ISS + '/jwks'); assert.deepEqual(meta.id_token_signing_alg_values_supported, ['RS256']);
  assert.ok(meta.scopes_supported.includes('terminal.read') && meta.scopes_supported.includes('email'));
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);

  const client = await register(server);
  const a = await authorize(server, client, { scope: 'openid profile email terminal.read', nonce: 'n-123' });
  const tok = await exchange(server, client, a);
  const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString());
  assert.equal(claims.nonce, 'n-123'); assert.equal(claims.aud, client.client_id); assert.equal(claims.iss, ISS); assert.equal(claims.sub, 'user_a');
  assert.equal(claims.auth_time, clock.t);
  const info = await service.userinfo(new Request(ISS + '/userinfo', { headers: { authorization: 'Bearer ' + tok.access_token } }));
  assert.deepEqual(await info.json(), { sub: 'user_a', name: 'Test User', email: 'a@x.test', email_verified: true });
  const bad = await service.userinfo(new Request(ISS + '/userinfo', { headers: { authorization: 'Bearer nope' } }));
  assert.equal(bad.status, 401);
  // Without `oidc` configured, discovery advertises none of it.
  const plain = await fixture();
  const pm = await plain.server.metadata();
  assert.equal(pm.jwks_uri, undefined); assert.equal(pm.userinfo_endpoint, undefined);
});


test('CIMD requires explicit metadata transport; bounds bytes before completing a response', async () => {
  await assert.rejects(fixture({ extra: { registration: { cimd: true, cimdOptions: {} } } }), /cimd_requires_safe_fetch/);
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(32)); },
    cancel() { cancelled = true; },
  });
  const { server } = await fixture({ extra: { registration: { cimd: true, cimdOptions: { maxBytes: 64, fetch: async () => new Response(body, { headers: { 'content-type': 'application/json' } }) } } } });
  await rejects(server.resolveClient('https://client.example.test/metadata'), 'invalid_client');
  assert.equal(cancelled, true);
});

test('family tombstone rejects a token inserted after revocation', async () => {
  const { server, store, sqlite, clock } = await fixture();
  const client = await register(server);
  const tokens = await exchange(server, client, await authorize(server, client));
  const original = sqlite.prepare('SELECT * FROM identity_oauth_access_tokens').get();
  await server.revoke({ token: tokens.refresh_token, client_id: client.client_id });
  const token = 'late-fixture-token';
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  await store.insertAccessToken({ ...original, token_hash: hash, now: clock.t });
  assert.equal(await server.verifyAccessToken(token, { issuer: ISS, resource: RES }), null);
});

test('explicit RC scopes include required consent without exceeding client registration', async t => {
  const { server, sqlite } = await fixture();
  t.after(() => sqlite.close());
  const required = ['iam:profile', 'mcp:userinfo', 'mcp:tools'];
  sqlite.prepare("UPDATE identity_oauth_resource_scopes SET required=0 WHERE resource_id='res_rc'").run();
  for (const scope of required) sqlite.prepare('INSERT INTO identity_oauth_scopes(scope,label,description,created_at,updated_at) VALUES (?,?,?,1,1)').run(scope,scope,scope);
  for (const scope of required) sqlite.prepare("INSERT INTO identity_oauth_resource_scopes(resource_id,scope,required) VALUES ('res_rc',?,1)").run(scope);
  const scope = 'openid email terminal.read terminal.execute';
  const client = await register(server);
  const tokens = await exchange(server, client, await authorize(server, client, { scope }));
  assert.deepEqual(new Set(tokens.scope.split(' ')), new Set([...scope.split(' '), ...required]));
  const limited = await register(server, { scope });
  await rejects(authorize(server, limited, {scope}), 'invalid_scope');
});

test('private_key_jwt CIMD: actual RSA verification, negotiated methods, durable replay, grant lifecycle and hostile assertions', async () => {
  const id = 'https://client.example.test/meta.json';
  const jwksUri = 'https://client.example.test/jwks.json';
  const pair = await crypto.subtle.generateKey({ name:'RSASSA-PKCS1-v1_5', modulusLength:2048, publicExponent:new Uint8Array([1,0,1]), hash:'SHA-256' }, true, ['sign','verify']);
  let jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid:'test-key', alg:'RS256', use:'sig' };
  let document = { client_id:id, redirect_uris:[CB], token_endpoint_auth_method:'private_key_jwt',
    token_endpoint_auth_methods_supported:['none','private_key_jwt'], token_endpoint_auth_signing_alg:'RS256',
    jwks_uri:jwksUri, grant_types:['authorization_code','refresh_token','urn:ietf:params:oauth:grant-type:jwt-bearer'] };
  const fetch = async url => Response.json(url === id ? document : { keys:[jwk] }, { headers:{'cache-control':'max-age=60'} });
  const { server, clock, sqlite, store, members } = await fixture({ extra:{registration:{cimd:true,privateKeyJwt:true,cimdOptions:{ fetch }}} });
  const type = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
  let jti = 0;
  const sign = async (over = {}, header = {}, signingKey = pair.privateKey) => {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = encode({ alg:'RS256',kid:'test-key', ...header }) + '.' + encode({
      iss:id, sub:id, aud:ISS, iat:clock.t, exp:clock.t+120, jti:'nonce-'+(++jti), ...over,
    });
    return input + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, new TextEncoder().encode(input))).toString('base64url');
  };
  const withAssertion = assertion => ({client_assertion_type:type,client_assertion:assertion});
  assert.deepEqual((await server.metadata()).token_endpoint_auth_methods_supported, ['none','private_key_jwt']);
  assert.equal((await server.resolveClient(id)).tokenEndpointAuthMethod,'private_key_jwt');
  const client = {client_id:id};
  const a = await authorize(server,client);
  const invalid = [
    await sign({iss:'https://evil.example.test'}),
    await sign({sub:'another-client'}),
    await sign({aud:ISS+'/token'}),
    await sign({aud:[ISS,'https://foreign.example.test']}),
    await sign({exp:clock.t-1}),
    await sign({exp:clock.t+1000}),
    await sign({nbf:clock.t+60}),
    await sign({jti:''}),
    await sign({}, {alg:'HS256'}),
    await sign({}, {kid:'unknown'}),
    await sign({}, {jku:'https://evil.example.test/jwks.json'}),
  ];
  const otherPair = await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  invalid.push(await sign({}, {}, otherPair.privateKey));
  for (const assertion of invalid) await rejects(exchange(server,client,a,withAssertion(assertion)),'invalid_client');
  await rejects(exchange(server,client,a,{...withAssertion(await sign()),client_secret:'mixed'}),'invalid_client');
  const assertion = await sign();
  const tokens = await exchange(server,client,a,withAssertion(assertion));
  assert.equal((await server.verifyAccessToken(tokens.access_token)).accountId,'acct_a');
  const restart = createAuthorizationServer({
    issuer:ISS, store, resources:[RES,OTHER], now:()=>clock.t,
    endpoints:{authorization:ISS+'/authorize',token:ISS+'/token',revocation:ISS+'/revoke'},
    authorizeAccount:async({actorId,accountId})=>members.has(actorId+':'+accountId),
    registration:{cimd:true,privateKeyJwt:true,cimdOptions:{fetch}}
  });
  const refresh = (target,rt,assertion) => target.token({grant_type:'refresh_token',client_id:id,refresh_token:rt,...withAssertion(assertion)});
  await rejects(refresh(restart,tokens.refresh_token,assertion),'invalid_client');
  // Rotation: fetch the current JWKS, never a key referenced by the JWT header.
  jwk = {...await crypto.subtle.exportKey('jwk',otherPair.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
  await rejects(refresh(restart,tokens.refresh_token,await sign()),'invalid_client');
  const next = await refresh(restart,tokens.refresh_token,await sign({}, {}, otherPair.privateKey));
  assert.ok(next.refresh_token);
  await restart.revoke({client_id:id,token:next.refresh_token,...withAssertion(await sign({}, {}, otherPair.privateKey))});
  assert.equal(await restart.verifyAccessToken(next.access_token),null);
  // The plural offer authorizes the public method too, but it is not a confidential
  // authentication event and cannot pass confidential-only introspection.
  const publicCode = await authorize(restart,client);
  assert.ok((await exchange(restart,client,publicCode)).access_token);
  await rejects(restart.introspect({client_id:id,token:tokens.access_token}),'invalid_client');
  clock.t += 61;
  document = {...document,token_endpoint_auth_methods_supported:['private_key_jwt']};
  const privateCode = await authorize(restart,client);
  await rejects(exchange(restart,client,privateCode),'invalid_client');
  assert.ok((await exchange(restart,client,privateCode,withAssertion(await sign({}, {}, otherPair.privateKey)))).access_token);
  assert.ok(sqlite.prepare("SELECT COUNT(*) n FROM identity_oauth_transactions WHERE provider='identity.client-assertion.v1'").get().n > 0);
});

test('workload token exchange is opt-in on the existing endpoint, rejects duplicate/malformed forms, and is not an MCP access token', async () => {
  const grant_type='urn:ietf:params:oauth:grant-type:token-exchange';
  const disabled=await fixture();
  assert.ok(!(await disabled.server.metadata()).grant_types_supported.includes(grant_type));
  await rejects(disabled.server.token({grant_type}), 'unsupported_grant_type');
  let calls=0;
  const {server}=await fixture({extra:{server:{tokenExchange:async(p,ctx)=>{
    calls++; assert.equal(p.grant_type,grant_type); assert.equal(ctx.authorization,null);
    return {access_token:'workload.jwt.fixture',issued_token_type:'urn:ietf:params:oauth:token-type:jwt',token_type:'Bearer',expires_in:120};
  }}}});
  assert.ok((await server.metadata()).grant_types_supported.includes(grant_type));
  const request=(body,contentType='application/x-www-form-urlencoded')=>new Request(ISS+'/token',{method:'POST',headers:{'content-type':contentType},body});
  for (const r of [request('grant_type='+encodeURIComponent(grant_type)+'&grant_type=refresh_token'),
    request('grant_type='+encodeURIComponent(grant_type)+'&subject_token=a&subject_token=b'),
    request('grant_type='+encodeURIComponent(grant_type),'application/json')]) {
    const result=await server.handleTokenRequest(r);
    assert.equal(result.status,400); assert.equal((await result.json()).error,'invalid_request');
  }
  assert.equal(calls,0);
  const result=await server.handleTokenRequest(request(new URLSearchParams({grant_type,subject_token:'brk_fixture'})));
  assert.equal(result.status,200); assert.equal(result.headers.get('cache-control'),'no-store');
  const body=await result.json(); assert.equal(body.access_token,'workload.jwt.fixture');
  assert.equal(await server.verifyAccessToken(body.access_token,{issuer:ISS,resource:RES}),null);
  assert.equal(calls,1);
});
