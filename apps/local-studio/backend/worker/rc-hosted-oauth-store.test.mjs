import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHostedOAuthStore, createHostedConsentStateStore } from '../../../../packages/identity/src/oauth/account-owned-d1-store.js';
import { createAgentSamRcServer, generateRcSigningKey } from '@inneranimalmedia/agentsam-sdk/mcp/server/rc';

const ORIGIN = 'https://rc.example.test';
const RES = ORIGIN + '/mcp';
const CB = 'https://app.example.test/cb';

// Hosted production shapes (copied from the live schema), plus the account-binding and RC ownership migrations.
const HOSTED_DDL = `
CREATE TABLE oauth_state_nonces (id TEXT PRIMARY KEY,tenant_id TEXT,user_id TEXT,provider TEXT NOT NULL,state_hash TEXT NOT NULL,code_verifier_encrypted TEXT,redirect_after TEXT,metadata_json TEXT,expires_at INTEGER NOT NULL,consumed_at INTEGER,created_at INTEGER);
CREATE TABLE accounts (id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'human', email TEXT UNIQUE, display_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', plan TEXT NOT NULL DEFAULT 'free', timezone TEXT NOT NULL DEFAULT 'America/Chicago', meta_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT, default_account_id TEXT);
CREATE TRIGGER trg_accounts_requires_auth_user
BEFORE INSERT ON accounts
FOR EACH ROW
WHEN NEW.id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'accounts.id must match an existing auth_users.id')
  WHERE NOT EXISTS (SELECT 1 FROM auth_users WHERE id = NEW.id);
END;
CREATE TABLE account_memberships (account_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active');
CREATE TABLE identity_oauth_resources (id TEXT PRIMARY KEY NOT NULL, audience TEXT NOT NULL UNIQUE, resource_type TEXT NOT NULL DEFAULT 'mcp', display_name TEXT NOT NULL, description TEXT, logo_url TEXT, homepage_url TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE identity_oauth_scopes (scope TEXT PRIMARY KEY NOT NULL, label TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general', sensitivity TEXT NOT NULL DEFAULT 'normal' CHECK (sensitivity IN ('normal','elevated','sensitive')), is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)), sort_order INTEGER NOT NULL DEFAULT 50, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE identity_oauth_resource_scopes (resource_id TEXT NOT NULL, scope TEXT NOT NULL, required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1)), sort_order INTEGER NOT NULL DEFAULT 50, PRIMARY KEY (resource_id, scope), FOREIGN KEY (resource_id) REFERENCES identity_oauth_resources(id) ON DELETE CASCADE, FOREIGN KEY (scope) REFERENCES identity_oauth_scopes(scope) ON DELETE CASCADE);
CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY, plugin_key TEXT NOT NULL UNIQUE, oauth_connect_url TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER);
CREATE TABLE agentsam_plugin_installations (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, enabled INTEGER NOT NULL, setup_status TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER);
CREATE TABLE agentsam_plugin_oauth_grants (id TEXT PRIMARY KEY, installation_id TEXT NOT NULL, revoked_at INTEGER);
CREATE TABLE agentsam_plugin_oauth_states (plugin_id TEXT NOT NULL, account_id TEXT NOT NULL, client_id TEXT NOT NULL, consumed_at INTEGER);
INSERT INTO agentsam_plugins(id,plugin_key,oauth_connect_url,metadata_json,updated_at)
  VALUES ('plg_rc','agentsam-rc','https://agentsam.inneranimalmedia.com/oauth/mcp/connect',
    '{"connect_label":"Connect AgentSam","connect_url":"https://agentsam.inneranimalmedia.com/oauth/mcp/connect","docs_url":"https://agentsam.inneranimalmedia.com/oauth/mcp/connect"}',0);
CREATE TABLE oauth_clients (id TEXT PRIMARY KEY DEFAULT ('oac_' || lower(hex(randomblob(8)))), client_id TEXT UNIQUE NOT NULL DEFAULT ('iam_' || lower(hex(randomblob(12)))), client_secret_hash TEXT NOT NULL, name TEXT NOT NULL, display_name TEXT NOT NULL, description TEXT DEFAULT NULL, owner_account_id TEXT NOT NULL, tenant_id TEXT NOT NULL, redirect_uris TEXT NOT NULL DEFAULT '[]', allowed_scopes TEXT NOT NULL DEFAULT '["iam:profile","iam:workspaces"]', grant_types TEXT NOT NULL DEFAULT '["authorization_code","refresh_token"]', token_endpoint_auth_method TEXT NOT NULL DEFAULT 'client_secret_basic' CHECK(token_endpoint_auth_method IN ('client_secret_basic','client_secret_post','none')), client_type TEXT NOT NULL DEFAULT 'confidential' CHECK(client_type IN ('confidential','public')), is_active INTEGER NOT NULL DEFAULT 1, is_first_party INTEGER NOT NULL DEFAULT 0, requires_pkce INTEGER NOT NULL DEFAULT 1, logo_url TEXT, homepage_url TEXT, privacy_policy_url TEXT, terms_url TEXT, created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()), last_used_at INTEGER, total_authorizations INTEGER NOT NULL DEFAULT 0);
CREATE TABLE oauth_authorizations (id TEXT PRIMARY KEY DEFAULT ('oaa_' || lower(hex(randomblob(8)))), client_id TEXT NOT NULL, user_id TEXT NOT NULL, tenant_id TEXT NOT NULL, workspace_id TEXT, redirect_uri TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', state TEXT NOT NULL, code_challenge TEXT NOT NULL, code_challenge_method TEXT NOT NULL DEFAULT 'S256' CHECK (code_challenge_method IN ('S256', 'plain')), status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired')), expires_at INTEGER NOT NULL, approved_at INTEGER, denied_at INTEGER, authorization_code_hash TEXT, metadata_json TEXT DEFAULT '{}', created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
CREATE TABLE oauth_client_grants (account_id TEXT NOT NULL REFERENCES accounts(id), client_id TEXT NOT NULL REFERENCES oauth_clients(id), status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')), granted_scopes_json TEXT NOT NULL DEFAULT '[]', authorized_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), last_authorized_at_unix INTEGER, revoked_at_unix INTEGER, metadata_json TEXT DEFAULT '{}', PRIMARY KEY (account_id, client_id));
CREATE TABLE oauth_refresh_tokens (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), client_id TEXT NOT NULL REFERENCES oauth_clients(id), authorization_id TEXT NOT NULL REFERENCES oauth_authorizations(id), family_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, issued_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), expires_at_unix INTEGER NOT NULL, used_at_unix INTEGER, replaced_by_id TEXT REFERENCES oauth_refresh_tokens(id), revoked_at_unix INTEGER, revoked_reason TEXT);
CREATE TABLE oauth_access_tokens (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), client_id TEXT NOT NULL REFERENCES oauth_clients(id), authorization_id TEXT NOT NULL REFERENCES oauth_authorizations(id), audience TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, scopes_json TEXT NOT NULL DEFAULT '[]', refresh_token_id TEXT REFERENCES oauth_refresh_tokens(id), issued_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), expires_at_unix INTEGER NOT NULL, last_used_at_unix INTEGER, revoked_at_unix INTEGER, revoked_reason TEXT);
`;

function d1(sqlite) {
  return { prepare(sql) { const st = sqlite.prepare(sql); let p = []; const o = { bind(...a) { p = a; return o; }, async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { const r = st.run(...p); return { success: true, meta: { changes: r.changes } }; } }; return o; }, exec: async (s) => sqlite.exec(s), batch: async statements => { sqlite.exec("BEGIN"); try { const out = []; for (const stmt of statements) out.push(await stmt.run()); sqlite.exec("COMMIT"); return out; } catch (error) { sqlite.exec("ROLLBACK"); throw error; } } };
}

async function build({ now, cimd } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(HOSTED_DDL);
  const t = now ? now() : Math.floor(Date.now() / 1000);
  sqlite.exec(fs.readFileSync(new URL('../migrations/1458_oauth_authorizations_expand.sql', import.meta.url), 'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/1460_agentsam_rc_oauth_tenant_retirement.sql', import.meta.url), 'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/1500_rc_cimd_client_auth.sql', import.meta.url), 'utf8'));
  sqlite.prepare(`INSERT INTO auth_users (id,email,default_account_id) VALUES ('acct_a','account-a@x.test',NULL)`).run();
  sqlite.prepare(`INSERT INTO accounts (id,display_name,email) VALUES ('acct_a','A','a@x.test')`).run();
  sqlite.prepare(`UPDATE auth_users SET default_account_id='acct_a' WHERE id='acct_a'`).run();
  sqlite.prepare(`INSERT INTO auth_users (id,email,default_account_id) VALUES ('user_a','a@x.test','acct_a')`).run();
  sqlite.prepare(`INSERT INTO auth_users (id,email,default_account_id) VALUES ('user_b','b@x.test','acct_a')`).run();
  sqlite.prepare(`INSERT INTO account_memberships (account_id,user_id,status) VALUES ('acct_a','user_a','active')`).run();
  sqlite.prepare(`INSERT INTO identity_oauth_resources (id,audience,display_name,created_at,updated_at) VALUES ('res_rc',?,?,?,?)`).run(RES, 'RC', t, t);
  ['openid', 'terminal.read', 'terminal.execute', 'file.read', 'file.write', ...requiredScopes].forEach((s, i) => {
    sqlite.prepare(`INSERT INTO identity_oauth_scopes (scope,label,description,created_at,updated_at) VALUES (?,?,?,?,?)`).run(s, s, s, t, t);
    sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required,sort_order) VALUES ('res_rc',?,?,?)`).run(s, requiredScopes.includes(s) ? 1 : 0, i);
  });
  const db = d1(sqlite);
  const store = createHostedOAuthStore(db, {
    dcrOwner: { accountId: 'system_dcr' }, dcrClientIdPrefix: 'agentsam_dcr_',
  });
  const sessions = new Map([['sess_a', { id: 'user_a', email: 'a@x.test' }], ['sess_b', { id: 'user_b', email: 'b@x.test' }]]);
  const rc = await createAgentSamRcServer({
    issuer: ORIGIN, resource: RES, store, ...(now ? { now } : {}), signingKey: await generateRcSigningKey({ kid: 'k' }), consentSecret: 'h'.repeat(48), consentStateStore: createHostedConsentStateStore(db),
    dcrClientIdPrefix: 'agentsam_dcr_', ...(cimd ? { cimd } : {}),
    authorizeAccount: async ({ actorId, accountId }) => !!(await db.prepare(`SELECT 1 AS ok FROM account_memberships WHERE user_id = ? AND account_id = ? AND status = 'active'`).bind(actorId, accountId).first()),
    sessions: { sessionFromRequest: async (req) => { const m = /sid=([^;]+)/.exec(req.headers.get('cookie') || ''); const user = m && sessions.get(m[1]); return user ? { user, sessionId: m[1] } : null; } },
    resolveAccount: async () => 'acct_a',
    loginUrl: (n) => ORIGIN + '/login?next=' + encodeURIComponent(n),
    loadProfile: async ({ subject, accountId }) => ({ subject, accountId, name: 'A', email: 'a@x.test', emailVerified: true }),
    connectionStore: async () => [], credentialResolver: { resolve: async () => null },
  });
  return { rc, sqlite };
}
const call = (rc, path, init) => rc.fetch(new Request(ORIGIN + path, init));
const form = (o) => new URLSearchParams(o);

async function flow(rc, { cookie = 'sid=sess_a', scope = 'openid terminal.read', clientId } = {}) {
  const reg = clientId ? { client_id: clientId } : await (await call(rc, '/oauth/mcp/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: [CB], grant_types: ['authorization_code', 'refresh_token'] }) })).json();
  const verifier = 'v'.repeat(43) + 'A';
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CB, state: 's', scope, resource: RES, code_challenge: challenge, code_challenge_method: 'S256', nonce: 'n' });
  const page = await (await call(rc, '/oauth/mcp/authorize?' + q, { headers: { cookie } })).text();
  const done = await call(rc, '/oauth/mcp/consent', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, origin: ORIGIN }, body: form({ authorization_id: /name="authorization_id" value="([^"]+)"/.exec(page)[1], csrf_token: /name="csrf_token" value="([^"]+)"/.exec(page)[1], decision: 'approve' }) });
  return { reg, verifier, done };
}
const exchange = (rc, reg, code, verifier) => call(rc, '/oauth/mcp/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'authorization_code', client_id: reg.client_id, code, code_verifier: verifier, redirect_uri: CB, resource: RES }) });
const mcp = (rc, token, method = 'tools/list') => call(rc, '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }) });

test('hosted adapter: ten-minute authorization codes survive a delayed client handoff', async () => {
  let current = 1_800_000_000;
  const { rc, sqlite } = await build({ now: () => current });
  const { reg, verifier, done } = await flow(rc);
  assert.equal(done.status, 302);
  const code = new URL(done.headers.get('location')).searchParams.get('code');
  const row = sqlite.prepare('SELECT expires_at,created_at FROM oauth_authorizations').get();
  assert.equal(row.expires_at - row.created_at, 600);

  // Simulate the browser/app handoff before the client redeems its PKCE code.
  current += 61;
  const response = await exchange(rc, reg, code, verifier);
  assert.equal(response.status, 200);
  const tokens = await response.json();
  assert.ok(tokens.access_token && tokens.refresh_token && tokens.id_token);
  const authorization = sqlite.prepare('SELECT authorization_code_hash FROM oauth_authorizations').get();
  assert.equal(authorization.authorization_code_hash, null, 'delayed code was consumed once');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM oauth_access_tokens').get().n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM oauth_refresh_tokens').get().n, 1);
  sqlite.close();
});

test('hosted adapter: full lifecycle over account-owned oauth_* tables with no portable identity tables', async () => {
  let skew = 0;
  const { rc, sqlite } = await build({ now: () => Math.floor(Date.now() / 1000) + skew });
  const { reg, verifier, done } = await flow(rc);
  assert.match(reg.client_id, /^agentsam_dcr_/);
  assert.equal(done.status, 302);
  const code = new URL(done.headers.get('location')).searchParams.get('code');
  const tok = await (await exchange(rc, reg, code, verifier)).json();
  assert.ok(tok.access_token && tok.refresh_token && tok.id_token);

  // Authorization record is account-owned, client/resource bound (1458 columns) and single-use.
  const a = sqlite.prepare('SELECT * FROM oauth_authorizations').get();
  assert.equal(a.account_id, 'acct_a'); assert.equal(a.resource_id, 'res_rc'); assert.equal(a.user_id, 'user_a');
  assert.equal(a.client_pk, sqlite.prepare('SELECT id FROM oauth_clients WHERE client_id=?').get(reg.client_id).id);
  assert.equal(a.authorization_code_hash, null, 'code consumed');
  assert.equal(sqlite.prepare('PRAGMA table_info(oauth_clients)').all().some(row => row.name === 'tenant_id'), false);
  assert.equal(sqlite.prepare('PRAGMA table_info(oauth_authorizations)').all().some(row => row.name === 'tenant_id'), false);
  assert.equal(sqlite.prepare('SELECT owner_account_id FROM oauth_clients WHERE client_id=?').get(reg.client_id).owner_account_id, 'system_dcr');
  assert.equal(sqlite.prepare('SELECT audience FROM oauth_access_tokens').get().audience, RES);
  assert.equal(sqlite.prepare("SELECT status FROM oauth_client_grants WHERE account_id='acct_a'").get().status, 'active');
  assert.equal(sqlite.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'identity_oauth_clients' OR name LIKE 'identity_oauth_access%'").get().n, 0, 'no duplicate portable tables');

  assert.equal((await exchange(rc, reg, code, verifier)).status, 400, 'code replay refused');
  assert.equal((await mcp(rc, tok.access_token)).status, 200);
  const ui = await call(rc, '/oauth/mcp/userinfo', { headers: { authorization: 'Bearer ' + tok.access_token } });
  assert.equal(ui.status, 200);
  const expected = new Set(['openid', 'terminal.read', ...requiredScopes]);
  assert.deepEqual(new Set(a.scope.split(' ')), expected);
  assert.deepEqual(new Set(tok.scope.split(' ')), expected);
  for (const query of ['SELECT scopes_json FROM oauth_access_tokens', 'SELECT granted_scopes_json FROM oauth_client_grants']) {
    assert.deepEqual(new Set(JSON.parse(Object.values(sqlite.prepare(query).get())[0])), expected);
  }
  const discovery = await (await call(rc, '/.well-known/openid-configuration')).json();
  assert.ok(discovery.scopes_supported.includes('openid'));
  assert.equal(discovery.issuer, ORIGIN);
  const { keys } = await (await call(rc, new URL(discovery.jwks_uri).pathname)).json();
  const [header, payload, signature] = tok.id_token.split('.');
  const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString());
  const { kid, alg } = decode(header);
  assert.equal(alg, 'RS256');
  const key = await crypto.subtle.importKey('jwk', keys.find(k => k.kid === kid),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key,
    Buffer.from(signature, 'base64url'), Buffer.from(header + '.' + payload)));
  const claims = decode(payload);
  assert.equal(claims.iss, ORIGIN);
  assert.equal(claims.aud, reg.client_id);
  assert.equal(claims.sub, 'user_a');
  assert.equal(claims.nonce, 'n');
  assert.ok(claims.exp > claims.iat);
  assert.equal((await ui.json()).sub, claims.sub);

  const refresh = (rt) => call(rc, '/oauth/mcp/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'refresh_token', client_id: reg.client_id, refresh_token: rt, resource: RES }) });
  const r1 = await refresh(tok.refresh_token);
  assert.equal(r1.status, 200);
  const next = await r1.json();
  assert.deepEqual(new Set(next.scope.split(' ')), expected);
  assert.equal((await refresh(tok.refresh_token)).status, 200, 'lost response: retry inside the window succeeds');
  skew = 31;
  assert.equal((await refresh(tok.refresh_token)).status, 400, 'rotated token replay refused');
  assert.equal((await mcp(rc, next.access_token)).status, 401, 'replay revoked the whole family, including access tokens');
  assert.equal((await mcp(rc, tok.access_token)).status, 401);
});

test('hosted adapter: withdrawn membership, unconsented actors and revocation are enforced', async () => {
  const { rc, sqlite } = await build();
  // user_b has a valid session but no membership in acct_a
  const denied = await flow(rc, { cookie: 'sid=sess_b' });
  assert.equal(new URL(denied.done.headers.get('location')).searchParams.get('error'), 'access_denied');

  const { reg, verifier, done } = await flow(rc);
  const tok = await (await exchange(rc, reg, new URL(done.headers.get('location')).searchParams.get('code'), verifier)).json();
  assert.equal((await mcp(rc, tok.access_token)).status, 200);
  const rev = await call(rc, '/oauth/mcp/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: tok.refresh_token, client_id: reg.client_id }) });
  assert.equal(rev.status, 200);
  assert.equal((await mcp(rc, tok.access_token)).status, 401);
  const again = await flow(rc);
  const t2 = await (await exchange(rc, again.reg, new URL(again.done.headers.get('location')).searchParams.get('code'), again.verifier)).json();
  sqlite.prepare("UPDATE account_memberships SET status='revoked'").run();
  assert.equal((await mcp(rc, t2.access_token)).status, 401, 'membership withdrawn after issuance');
});

const requiredScopes = ['iam:profile', 'mcp:userinfo', 'mcp:tools'];

test('RC discovery defaults to workstation filesystem access and required identity scopes on both metadata routes', async () => {
  const { rc, sqlite } = await build();
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const metadata = await (await call(rc, path)).json();
    // The standalone RC manifest advertises only the terminal/file tool scopes.
    assert.deepEqual(metadata.default_scopes, ['terminal.read', 'file.read', ...requiredScopes]);
    assert.ok(metadata.default_scopes.every(scope => metadata.scopes_supported.includes(scope)), 'defaults must be supported');
    assert.deepEqual([...metadata.scopes_supported].sort(), ['terminal.read', 'terminal.execute', 'file.read', 'file.write', 'openid', ...requiredScopes].sort());
  }
  sqlite.close();
});

test('read-only plugin grant binds actor, account, resource, client and scopes without OIDC', async () => {
  const { verifyRcPluginBinding } = await import('./rc-product-host.js');
  const { rc, sqlite } = await build();
  const { reg, verifier, done } = await flow(rc, { scope: 'terminal.read' });
  const code = new URL(done.headers.get('location')).searchParams.get('code');
  const tok = await (await exchange(rc, reg, code, verifier)).json();
  const pending = { account_id: 'acct_a', client_id: reg.client_id, resource_url: RES };
  const verify = (overrides, scopes = ['terminal.read', ...requiredScopes]) => verifyRcPluginBinding(
    rc.authorizationServer, ORIGIN, tok.access_token, { ...pending, ...overrides }, scopes);
  assert.equal(tok.id_token, undefined);
  assert.deepEqual(await verify({}), ['terminal.read', ...requiredScopes]);
  await assert.rejects(verify({}, ['terminal.read']), /plugin_oauth_identity_mismatch/);
  for (const invalid of [{ account_id: 'user_a' }, { client_id: 'wrong' }, { resource_url: RES + '/other' }]) {
    await assert.rejects(verify(invalid), /plugin_oauth_identity_mismatch/);
  }
  await assert.rejects(verify({}, ['terminal.execute']), /plugin_oauth_identity_mismatch/);
  assert.equal((await mcp(rc, tok.access_token)).status, 200);
  sqlite.close();
});

test('hosted CIMD: advertised, persisted with expiry, cached, refreshed, stale never served', async () => {
  const id = 'https://client.example.test/meta.json';
  let calls = 0; let redirect = CB; let status = 200;
  const fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ client_id: id, client_name: 'Meta', redirect_uris: [redirect] }),
      { status, headers: { 'content-type': 'application/json', 'cache-control': 'max-age=120' } });
  };
  let current = 1_800_000_000;
  const { rc, sqlite } = await build({ now: () => current, cimd: { fetch } });
  const meta = await (await call(rc, '/.well-known/oauth-authorization-server')).json();
  assert.equal(meta.client_id_metadata_document_supported, true);
  const c1 = await rc.authorizationServer.resolveClient(id);
  assert.equal(c1.registrationMethod, 'cimd');
  assert.deepEqual(c1.redirectUris, [CB]);
  const row = sqlite.prepare('SELECT description, owner_account_id FROM oauth_clients WHERE client_id=?').get(id);
  assert.equal(row.description, `agentsam:cimd:v1:expires=${current + 120}`);
  assert.equal(row.owner_account_id, 'system_dcr');
  await rc.authorizationServer.resolveClient(id);
  assert.equal(calls, 1, 'cached within TTL');
  current += 121; redirect = 'https://app.example.test/new-cb';
  assert.deepEqual((await rc.authorizationServer.resolveClient(id)).redirectUris, [redirect]);
  assert.equal(calls, 2, 'refreshed after expiry');
  current += 121; status = 500;
  await assert.rejects(rc.authorizationServer.resolveClient(id), (e) => e.code === 'temporarily_unavailable', 'stale never served; client told to retry');
  sqlite.close();
});

test('hosted CIMD accepts the negotiated public method and completes consent, token, refresh, revoke and MCP discovery', async () => {
  const id = 'https://client.example.test/meta.json';
  const fetch = async () => Response.json({
    client_id: id, redirect_uris: [CB], client_name: 'Interoperability client',
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    response_types: ['code'], jwks_uri: 'https://client.example.test/jwks.json',
    token_endpoint_auth_signing_alg: 'RS256',
  });
  const { rc, sqlite } = await build({ cimd: { fetch } });
  const { reg, verifier, done } = await flow(rc, { clientId: id, scope: 'terminal.read' });
  assert.equal(done.status, 302);
  const response = await exchange(rc, reg, new URL(done.headers.get('location')).searchParams.get('code'), verifier);
  assert.equal(response.status, 200);
  const tokens = await response.json();
  assert.equal((await mcp(rc, tokens.access_token)).status, 200);
  const rotated = await call(rc, '/oauth/mcp/token', { method: 'POST', body: form({ grant_type: 'refresh_token', client_id: id, refresh_token: tokens.refresh_token, resource: RES }) });
  assert.equal(rotated.status, 200);
  const next = await rotated.json();
  assert.equal((await mcp(rc, next.access_token)).status, 200);
  const revoke = await call(rc, '/oauth/mcp/revoke', { method: 'POST', body: form({ token: next.refresh_token, client_id: id }) });
  assert.equal(revoke.status, 200);
  assert.equal((await mcp(rc, next.access_token)).status, 401);
  assert.equal(sqlite.prepare('SELECT token_endpoint_auth_method FROM oauth_clients WHERE client_id=?').get(id).token_endpoint_auth_method, 'none');
  sqlite.close();
});

test('hosted issuer accepts private-key-only CIMD, verifies signed assertions and prevents durable replay', async () => {
  const id = 'https://client.example.test/metadata.json';
  const key = await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const pub = {...await crypto.subtle.exportKey('jwk',key.publicKey),kid:'k',alg:'RS256'};
  let now = 1_800_000_000;
  const fetch = async url => Response.json(url.endsWith('/jwks.json') ? {keys:[pub]} : {
    client_id:id,redirect_uris:[CB],token_endpoint_auth_method:'private_key_jwt',
    token_endpoint_auth_methods_supported:['private_key_jwt'],token_endpoint_auth_signing_alg:'RS256',
    jwks_uri:'https://client.example.test/jwks.json',grant_types:['authorization_code','refresh_token'],
  });
  const {rc,sqlite} = await build({now:()=>now,cimd:{fetch,privateKeyJwt:true}});
  const metadata = await (await call(rc,'/.well-known/openid-configuration')).json();
  assert.ok(metadata.token_endpoint_auth_methods_supported.includes('private_key_jwt'));
  const {reg,verifier,done} = await flow(rc,{clientId:id,scope:'terminal.read'});
  const code = new URL(done.headers.get('location')).searchParams.get('code');
  assert.equal((await exchange(rc,reg,code,verifier)).status,401);
  const lastUsed = () => sqlite.prepare('SELECT last_used_at FROM oauth_clients WHERE client_id=?').get(id).last_used_at;
  assert.equal(lastUsed(), null);
  let seq=0;
  const assertion = async () => {
    const encode = v => Buffer.from(JSON.stringify(v)).toString('base64url');
    const input=encode({alg:'RS256',kid:'k'})+'.'+encode({iss:id,sub:id,aud:ORIGIN,iat:now,exp:now+120,jti:'hosted-'+(++seq)});
    return input+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key.privateKey,new TextEncoder().encode(input))).toString('base64url');
  };
  const post = async (path,params,clientAssertion) => call(rc,path,{method:'POST',body:form({
    ...params,client_id:id,client_assertion_type:'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',client_assertion:clientAssertion,
  })});
  const first=await assertion();
  const response=await post('/oauth/mcp/token',{grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:CB,resource:RES},first);
  assert.equal(response.status,200);
  const tokens=await response.json();
  assert.equal(lastUsed(), now);
  assert.equal((await mcp(rc,tokens.access_token)).status,200);
  const refresh={grant_type:'refresh_token',refresh_token:tokens.refresh_token};
  now += 10;
  assert.equal((await post('/oauth/mcp/token',refresh,first)).status,401);
  assert.equal(lastUsed(), now - 10);
  const next=await (await post('/oauth/mcp/token',refresh,await assertion())).json();
  assert.ok(next.refresh_token);
  assert.equal(lastUsed(), now);
  assert.equal((await post('/oauth/mcp/revoke',{token:next.refresh_token},await assertion())).status,200);
  assert.equal((await mcp(rc,next.access_token)).status,401);
  assert.equal(sqlite.prepare('SELECT token_endpoint_auth_method FROM oauth_clients WHERE client_id=?').get(id).token_endpoint_auth_method,'private_key_jwt');
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM oauth_state_nonces WHERE provider='identity.client-assertion.v1'").get().n,3);
  sqlite.close();
});
