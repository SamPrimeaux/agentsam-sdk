import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyPortableIdentityMigrations } from '../../packages/identity/migrations/apply-portable.js';
import { createAgentSamRcServer, generateRcSigningKey } from '../../src/mcp/server/rc/index.js';

const ORIGIN = 'https://rc.example.test';
const RES = ORIGIN + '/mcp';
const CB = 'https://app.example.test/cb';
const SCOPES = ['openid', 'profile', 'email', 'terminal.read', 'terminal.execute'];
const DAEMON_TOKEN = 'daemon-secret-token-value';

function d1(sqlite) {
  return {
    prepare(sql) {
      const st = sqlite.prepare(sql); let p = [];
      const o = { bind(...a) { p = a; return o; }, async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { const r = st.run(...p); return { success: true, meta: { changes: r.changes } }; } };
      return o;
    }, exec: async (s) => sqlite.exec(s), batch: async () => [],
  };
}

async function build({ cimd = false, daemon, now, terminal, createGovernor } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(sqlite, { includeOAuthServer: true });
  const t = Math.floor(Date.now() / 1000);
  for (const a of ['acct_a', 'acct_b']) sqlite.prepare(`INSERT INTO accounts (id,display_name,email,created_at,updated_at) VALUES (?,?,?,?,?)`).run(a, a, a + '@x.test', t, t);
  for (const u of ['user_a', 'user_b']) sqlite.prepare(`INSERT INTO identity_users (id,email,created_at,updated_at) VALUES (?,?,?,?)`).run(u, u + '@x.test', t, t);
  sqlite.prepare(`INSERT INTO identity_oauth_resources (id,audience,display_name,created_at,updated_at) VALUES ('res_rc',?,?,?,?)`).run(RES, 'AgentSam Remote Control', t, t);
  SCOPES.forEach((s, i) => {
    sqlite.prepare(`INSERT INTO identity_oauth_scopes (scope,label,description,sensitivity,created_at,updated_at) VALUES (?,?,?,?,?,?)`).run(s, `Label for ${s}`, `Describes ${s}`, s === 'terminal.execute' ? 'sensitive' : 'normal', t, t);
    sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required,sort_order) VALUES ('res_rc',?,?,?)`).run(s, s === 'openid' ? 1 : 0, i);
  });
  const members = new Set(['user_a:acct_a', 'user_b:acct_b']);
  const sessions = new Map(); // cookie value -> user
  const key = await generateRcSigningKey({ kid: 'rc-test' });
  const calls = [];
  const connections = [
    { id: 'conn_native', account_id: 'acct_a', instance_id: 'inst_1', name: 'Workstation', runtime_adapter: 'agentsamd', transport: 'direct_https', endpoint_url: 'https://daemon.example.test', auth_mode: 'connection_token', credential_ref: 'cred_native', lane: 'local', is_active: 1, is_default: 0, health_status: 'healthy' },
    { id: 'conn_other', account_id: 'acct_a', instance_id: 'inst_2', name: 'Second machine', runtime_adapter: 'agentsamd', transport: 'direct_https', endpoint_url: 'https://other.example.test', auth_mode: 'connection_token', credential_ref: 'cred_other', lane: 'local', is_active: 1, is_default: 1, health_status: 'healthy' },
    { id: 'conn_legacy', account_id: 'acct_a', instance_id: 'inst_1', name: 'Legacy', runtime_adapter: 'execos_legacy', transport: 'direct_https', endpoint_url: 'https://legacy.example.test', auth_mode: 'connection_token', credential_ref: 'cred_legacy', lane: 'local', is_active: 1, is_default: 0, health_status: 'healthy' },
    { id: 'conn_b', account_id: 'acct_b', instance_id: 'inst_9', name: 'Someone else', runtime_adapter: 'agentsamd', transport: 'direct_https', endpoint_url: 'https://b.example.test', auth_mode: 'connection_token', credential_ref: 'cred_b', lane: 'local', is_active: 1, is_default: 0, health_status: 'healthy' },
  ];
  const rc = await createAgentSamRcServer({
    issuer: ORIGIN, resource: RES, db: d1(sqlite),
    ...(now ? { now } : {}),
    authorizeAccount: async ({ actorId, accountId }) => members.has(`${actorId}:${accountId}`),
    sessions: { sessionFromRequest: async (req) => { const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.get('cookie') || ''); const user = m && sessions.get(m[1]); return user ? { user, sessionId: m[1] } : null; } },
    resolveAccount: async ({ user }) => user.account,
    loginUrl: (next) => `${ORIGIN}/login?next=${encodeURIComponent(next)}`,
    signingKey: key, consentSecret: 'c'.repeat(48),
    loadProfile: async ({ subject, accountId }) => ({ subject, accountId, name: 'User', email: subject + '@x.test', emailVerified: true }),
    connectionStore: async ({ accountId }) => connections.filter((c) => c.account_id === accountId),
    credentialResolver: { resolve: async (q) => ({ value: DAEMON_TOKEN + ':' + q.credentialRef, source: 'test' }) },
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (daemon) return daemon(url, init);
      return new Response(JSON.stringify({ exit_code: 0, stdout: 'hello\n', stderr: '', duration_ms: 3 }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    ...(cimd ? { cimd: { fetch: async () => { throw new Error('no network'); } } } : {}),
    ...(terminal ? { terminal } : {}),
    ...(createGovernor ? { createGovernor } : {}),
  });
  sessions.set('sess_a', { id: 'user_a', email: 'user_a@x.test', account: 'acct_a' });
  sessions.set('sess_b', { id: 'user_b', email: 'user_b@x.test', account: 'acct_a' }); // user_b is NOT a member of acct_a
  return { rc, sqlite, members, calls, sessions };
}

const req = (rc, path, init) => rc.fetch(new Request(ORIGIN + path, init));
async function connect(rc, { scope, cookie = 'sid=sess_a', decision = 'approve', tamper } = {}) {
  const reg = await (await req(rc, '/oauth/mcp/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: [CB], grant_types: ['authorization_code', 'refresh_token'] }) })).json();
  const verifier = 'v'.repeat(43) + 'A';
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CB, state: 's1', scope, resource: RES, code_challenge: challenge, code_challenge_method: 'S256', nonce: 'n1' });
  const consentPage = await req(rc, '/oauth/mcp/authorize?' + q, { headers: { cookie } });
  return { reg, verifier, q, consentPage, cookie, decision, tamper };
}
const formOf = (html) => ({ authorization_id: /name="authorization_id" value="([^"]+)"/.exec(html)[1], csrf_token: /name="csrf_token" value="([^"]+)"/.exec(html)[1] });
async function consent(rc, c, over = {}) {
  const f = { ...formOf(await c.consentPage.clone().text()), decision: c.decision, ...over };
  return req(rc, '/oauth/mcp/consent', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: c.cookie, origin: ORIGIN }, body: new URLSearchParams(f) });
}
async function tokens(rc, scope) {
  const c = await connect(rc, { scope });
  assert.equal(c.consentPage.status, 200);
  const done = await consent(rc, c);
  assert.equal(done.status, 302);
  const loc = new URL(done.headers.get('location'));
  assert.equal(loc.searchParams.get('iss'), ORIGIN);
  const res = await req(rc, '/oauth/mcp/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: c.reg.client_id, code: loc.searchParams.get('code'), code_verifier: c.verifier, redirect_uri: CB, resource: RES }) });
  assert.equal(res.status, 200);
  return { ...(await res.json()), client_id: c.reg.client_id };
}

test('authorization codes survive a delayed external client handoff', async () => {
  let current = 1_800_000_000;
  const { rc, sqlite } = await build({ now: () => current });
  const c = await connect(rc, { scope: 'openid terminal.read' });
  assert.equal(c.consentPage.status, 200);
  const approved = await consent(rc, c);
  assert.equal(approved.status, 302);
  const redirect = new URL(approved.headers.get('location'));
  const code = sqlite.prepare('SELECT expires_at, created_at FROM identity_oauth_authorization_codes').get();
  assert.ok(code, 'approval must persist an authorization code');
  assert.equal(code.expires_at - code.created_at, 600);

  // Browser handoff delay must not invalidate a still-single-use PKCE code.
  current += 61;
  const exchanged = await req(rc, '/oauth/mcp/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: c.reg.client_id,
      code: redirect.searchParams.get('code'),
      code_verifier: c.verifier,
      redirect_uri: CB,
      resource: RES,
    }),
  });
  assert.equal(exchanged.status, 200, await exchanged.text());
});

const rpc = (rc, token, method, params, id = 1) => req(rc, '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
const tool = async (rc, token, name, args) => { const r = await rpc(rc, token, 'tools/call', { name, arguments: args }); const text = await r.text(); const data = text.split('\n').find((l) => l.startsWith('data:')); return JSON.parse(data ? data.slice(5) : text).result; };

test('discovery is served and CIMD is not advertised without a secure fetch transport', async () => {
  const { rc } = await build();
  const as = await (await req(rc, '/.well-known/oauth-authorization-server')).json();
  assert.equal(as.client_id_metadata_document_supported, undefined);
  assert.equal(as.registration_endpoint, ORIGIN + '/oauth/mcp/register');
  assert.equal(as.jwks_uri, ORIGIN + '/.well-known/jwks.json');
  const oidc = await (await req(rc, '/.well-known/openid-configuration')).json();
  assert.equal(oidc.userinfo_endpoint, ORIGIN + '/oauth/mcp/userinfo');
  assert.deepEqual(oidc.id_token_signing_alg_values_supported, ['RS256']);
  assert.equal((await (await req(rc, '/.well-known/jwks.json')).json()).keys[0].d, undefined);
  const prm = await (await req(rc, '/.well-known/oauth-protected-resource')).json();
  assert.equal(prm.resource, RES);
  assert.ok(prm.default_scopes.includes('openid'));
  assert.ok(prm.scopes_supported.includes('openid'));
  assert.ok(!prm.default_scopes.includes('terminal.execute'));
  assert.ok(as.scopes_supported.includes('terminal.execute'));
  const withCimd = await build({ cimd: true });
  assert.equal((await (await req(withCimd.rc, '/.well-known/oauth-authorization-server')).json()).client_id_metadata_document_supported, true);
});

test('authorize requires a real session; consent is explicit, signed and bound to that session', async () => {
  const { rc } = await build();
  const anon = await connect(rc, { scope: 'openid terminal.read', cookie: '' });
  assert.equal(anon.consentPage.status, 302);
  assert.match(anon.consentPage.headers.get('location'), /\/login\?next=/);

  const c = await connect(rc, { scope: 'openid terminal.read' });
  assert.equal(c.consentPage.status, 200);
  const html = await c.consentPage.clone().text();
  assert.match(html, /terminal\.read/);
  assert.match(html, /Label for terminal\.read/, 'registry label is shown');
  assert.match(html, /Describes terminal\.read/, 'registry description is shown, not the raw scope');
  assert.equal(c.consentPage.headers.get('x-frame-options'), 'DENY');

  const denied = await consent(rc, { ...c, decision: 'deny' });
  assert.equal(new URL(denied.headers.get('location')).searchParams.get('error'), 'access_denied');
  assert.equal((await consent(rc, c, { csrf_token: 'x'.repeat(43) })).status, 403, 'bad CSRF');
  const [p, s] = formOf(html).authorization_id.split('.');
  assert.equal((await consent(rc, c, { authorization_id: p + '.' + s.slice(0, -2) + 'AA' })).status, 400, 'tampered ticket');
  const other = await consent(rc, { ...c, cookie: 'sid=sess_b' });
  assert.ok([401, 403].includes(other.status), 'ticket from another session');
  const cross = await req(rc, '/oauth/mcp/consent', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: c.cookie, origin: 'https://evil.example' }, body: new URLSearchParams({ ...formOf(html), decision: 'approve' }) });
  assert.equal(cross.status, 403, 'cross-origin post');
});

test('consent accepts the opaque Origin a browser sends under no-referrer only with same-origin Fetch Metadata', async () => {
  const { rc } = await build();
  const post = async (headers) => {
    const c = await connect(rc, { scope: 'openid terminal.read' });
    const html = await c.consentPage.clone().text();
    assert.equal(c.consentPage.headers.get('referrer-policy'), 'same-origin');
    return req(rc, '/oauth/mcp/consent', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: c.cookie, ...headers }, body: new URLSearchParams({ ...formOf(html), decision: 'approve' }) });
  };
  const ok = await post({ origin: 'null', 'sec-fetch-site': 'same-origin' });
  assert.equal(ok.status, 302);
  assert.ok(new URL(ok.headers.get('location')).searchParams.get('code'), 'authorization code issued');
  assert.equal((await post({ origin: 'null' })).status, 403, 'opaque origin without fetch metadata');
  assert.equal((await post({ origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403, 'opaque origin, cross-site');
  assert.equal((await post({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' })).status, 403, 'foreign origin');
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403, 'cross-site without origin');
});

test('account membership is enforced at consent: a signed-in actor who is not a member cannot authorize', async () => {
  const { rc } = await build();
  const c = await connect(rc, { scope: 'openid terminal.read', cookie: 'sid=sess_b' });
  const done = await consent(rc, c);
  assert.equal(new URL(done.headers.get('location')).searchParams.get('error'), 'access_denied');
});

test('openid/profile/email grant identity only; terminal execution needs its own consented scope', async () => {
  const { rc, calls } = await build();
  const idOnly = await tokens(rc, 'openid profile email');
  assert.ok(idOnly.id_token);
  const ui = await req(rc, '/oauth/mcp/userinfo', { headers: { authorization: 'Bearer ' + idOnly.access_token } });
  assert.equal((await ui.json()).email, 'user_a@x.test');
  const denied = await tool(rc, idOnly.access_token, 'rc.terminal.run', { connection_id: 'conn_native', command: 'echo hi' });
  assert.equal(denied.structuredContent.error, 'insufficient_scope');
  assert.equal(calls.length, 0);
});

test('native execution: explicit connection runs on that connection with its own credential', async () => {
  const { rc, calls } = await build();
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const listed = await tool(rc, t.access_token, 'rc.machines.list', {});
  const ids = listed.structuredContent.connections.map((c) => c.id).sort();
  assert.deepEqual(ids, ['conn_legacy', 'conn_native', 'conn_other'], "another account's connection is never listed");

  const run = await tool(rc, t.access_token, 'rc.terminal.run', { connection_id: 'conn_native', command: 'echo hello' });
  assert.equal(run.structuredContent.stdout, 'hello\n');
  assert.equal(run.structuredContent.connection_id, 'conn_native');
  assert.equal(run.structuredContent.runtime_adapter, 'agentsamd');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://daemon.example.test/v1/exec');
  assert.equal(calls[0].init.headers['X-Agentsamd-Token'], DAEMON_TOKEN + ':cred_native', 'credential for the selected connection only');
});

test('an explicit connection never falls back: unknown, foreign, non-native and missing selections fail clearly', async () => {
  const { rc, calls } = await build();
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const code = async (args) => (await tool(rc, t.access_token, 'rc.terminal.run', args)).structuredContent?.error;
  assert.equal(await code({ connection_id: 'conn_missing', command: 'id' }), 'runtime_connection_not_found');
  assert.equal(await code({ connection_id: 'conn_b', command: 'id' }), 'runtime_connection_not_found', 'another account\'s connection');
  assert.equal(await code({ connection_id: 'conn_legacy', command: 'id' }), 'runtime_adapter_unsupported', 'ExecOS is a separate provider, not a fallback');
  const noId = await rpc(rc, t.access_token, 'tools/call', { name: 'rc.terminal.run', arguments: { command: 'id' } });
  assert.match(await noId.text(), /connection_id|required|invalid/i);
  assert.equal(calls.length, 0, 'nothing executed anywhere');
});

test('refresh rotation and revocation work through the product endpoints', async () => {
  const { rc } = await build();
  const t = await tokens(rc, 'openid terminal.read');
  const post = (path, body) => req(rc, path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const r = await post('/oauth/mcp/token', { grant_type: 'refresh_token', client_id: t.client_id, refresh_token: t.refresh_token, resource: RES });
  assert.equal(r.status, 200);
  const next = await r.json();
  assert.equal((await post('/oauth/mcp/token', { grant_type: 'refresh_token', client_id: t.client_id, refresh_token: t.refresh_token, resource: RES })).status, 400, 'replay refused');
  assert.equal((await rpc(rc, next.access_token, 'tools/list', {})).status, 401, 'replay revoked the family');
});

test('consent cannot authorize twice or after the selected account changes', async () => {
  const { rc, members, sessions } = await build();
  const c = await connect(rc, { scope:'openid terminal.read' });
  const results = await Promise.all([consent(rc,c),consent(rc,c)]);
  assert.deepEqual(results.map(r=>r.status).sort(), [302,400]);
  const changed = await connect(rc, { scope:'openid terminal.read' });
  members.add('user_a:acct_b');
  sessions.get('sess_a').account = 'acct_b';
  assert.equal((await consent(rc,changed)).status,403);
});

test('machine file tools run on the selected connection, edit is hash-guarded, and they need terminal.execute', async () => {
  const files = new Map([['/home/u/a.txt', 'one two three']]);
  const sha = async (text) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const daemon = async (url, init) => {
    const u = new URL(url); const body = init.body ? JSON.parse(init.body) : {}; const path = u.searchParams.get('path') || body.path;
    if (u.pathname === '/v1/fs/read') return files.has(path) ? json(200, { ok: true, path, content: files.get(path), sha256: await sha(files.get(path)) }) : json(404, { ok: false, error: { code: 'filesystem_not_found', message: 'missing' } });
    if (u.pathname === '/v1/fs/patch') {
      const cur = files.get(path);
      if (body.expected_sha256 !== await sha(cur)) return json(409, { ok: false, error: { code: 'version_conflict', message: 'changed' } });
      if (!cur.includes(body.old_text)) return json(409, { ok: false, error: { code: 'filesystem_patch_not_found', message: 'old_text was not found' } });
      files.set(path, cur.replace(body.old_text, body.new_text)); return json(200, { ok: true, path, patched: true });
    }
    if (u.pathname === '/v1/fs/write') { files.set(path, body.content); return json(200, { ok: true, path, written: true }); }
    if (u.pathname === '/v1/fs/list') return json(200, { ok: true, path, entries: [{ name: 'a.txt', type: 'file' }] });
    if (u.pathname === '/v1/fs/mkdir' || u.pathname === '/v1/fs/rename') return json(200, { ok: true, path });
    return json(404, { ok: false, error: { code: 'not_found', message: u.pathname } });
  };
  const { rc, calls } = await build({ daemon });

  const readOnly = await tokens(rc, 'openid terminal.read');
  for (const [name, args] of [['rc.fs.read', { path: '/home/u/a.txt' }], ['rc.fs.write', { path: '/home/u/b.txt', content: 'x' }], ['rc.fs.edit', { path: '/home/u/a.txt', old_text: 'one', new_text: '1' }], ['rc.fs.list', {}], ['rc.fs.mkdir', { path: '/home/u/d' }], ['rc.fs.move', { path: '/a', new_path: '/b' }]]) {
    const denied = await tool(rc, readOnly.access_token, name, { connection_id: 'conn_native', ...args });
    assert.equal(denied.structuredContent.error, 'insufficient_scope', name);
  }
  assert.equal(calls.length, 0, 'no scope, no daemon call');

  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const read = await tool(rc, t.access_token, 'rc.fs.read', { connection_id: 'conn_native', path: '/home/u/a.txt' });
  assert.equal(read.structuredContent.content, 'one two three');
  assert.equal(calls[0].init.headers['X-Agentsamd-Token'], DAEMON_TOKEN + ':cred_native', 'selected connection credential');
  assert.match(calls[0].url, /^https:\/\/daemon\.example\.test\/v1\/fs\/read\?/);
  assert.equal(read.structuredContent.account_id, undefined, 'account id is not echoed');

  const edit = await tool(rc, t.access_token, 'rc.fs.edit', { connection_id: 'conn_native', path: '/home/u/a.txt', old_text: 'two', new_text: '2' });
  assert.equal(edit.structuredContent.patched, true);
  assert.equal(files.get('/home/u/a.txt'), 'one 2 three');
  const patch = calls.find((c) => c.url.includes('/v1/fs/patch'));
  assert.equal(JSON.parse(patch.init.body).expected_sha256, await sha('one two three'), 'edit sends the hash of what it just read');

  const missing = await tool(rc, t.access_token, 'rc.fs.edit', { connection_id: 'conn_native', path: '/home/u/a.txt', old_text: 'nope', new_text: 'x' });
  assert.equal(missing.structuredContent.error, 'filesystem_patch_not_found');
  assert.equal(files.get('/home/u/a.txt'), 'one 2 three', 'a failed edit changes nothing');

  assert.equal((await tool(rc, t.access_token, 'rc.fs.write', { connection_id: 'conn_native', path: '/home/u/b.txt', content: 'hi', overwrite: false })).structuredContent.written, true);
  assert.equal(files.get('/home/u/b.txt'), 'hi');
  assert.equal((await tool(rc, t.access_token, 'rc.fs.list', { connection_id: 'conn_native' })).structuredContent.entries[0].name, 'a.txt');
  assert.equal((await tool(rc, t.access_token, 'rc.fs.mkdir', { connection_id: 'conn_native', path: '/home/u/d' })).structuredContent.ok, true);
  assert.equal((await tool(rc, t.access_token, 'rc.fs.move', { connection_id: 'conn_native', path: '/home/u/b.txt', new_path: '/home/u/c.txt' })).structuredContent.ok, true);
  assert.equal(JSON.parse(calls.at(-1).init.body).new_path, '/home/u/c.txt');

  const before = calls.length;
  for (const id of ['conn_b', 'conn_missing']) {
    assert.equal((await tool(rc, t.access_token, 'rc.fs.read', { connection_id: id, path: '/etc/hosts' })).structuredContent.error, 'runtime_connection_not_found', id);
  }
  assert.equal((await tool(rc, t.access_token, 'rc.fs.read', { connection_id: 'conn_legacy', path: '/etc/hosts' })).structuredContent.error, 'runtime_operation_unsupported', 'execos_legacy is not a fallback');
  assert.equal(calls.length, before, 'foreign, unknown and non-native connections never reach a daemon');
});

test('rc.terminal.run executes through the shared executor with the host binding, approval and ledger', async () => {
  const ledger = [];
  const ledgerDb = { prepare(sql) { let args = []; const st = { bind(...a) { args = a; return st; }, async run() { if (/INSERT INTO agentsam_tool_call_log/.test(sql)) ledger.push({ id: args[0], account_id: args[1], tool_key: args[5], status: args[6], error_code: args[8], source_client: args[14] }); return { success: true }; } }; return st; } };
  const dispatched = [];
  let approve = false;
  const registered = { id: 'tool_terminal_local', tool_key: 'agentsam_terminal_local', handler_key: 'terminal.execute', requires_approval: 1 };
  const terminal = {
    resolve: async ({ accountId, principal, connection }) => ({
      tool: registered, db: ledgerDb, context: { sourceClient: 'agentsamrc-mcp' },
      authorizeTool: ({ tool: t, context }) => t === registered && context.accountId === accountId && principal.scopes.includes('terminal.execute'),
      requireApproval: () => approve,
      dispatch: async ({ args, context }) => {
        dispatched.push({ args, context, connection: connection.id });
        return { job_id: 'tjob_abcdefgh1234', connection_id: args.connection_id, runtime_adapter: 'agentsamd', exit_code: 0, stdout: '/Users/test\n', stderr: '', timed_out: false, duration_ms: 4, output_available: true };
      },
    }),
  };
  const { rc, calls } = await build({ terminal });
  const t = await tokens(rc, 'openid terminal.read terminal.execute');

  const blocked = await tool(rc, t.access_token, 'rc.terminal.run', { connection_id: 'conn_native', command: 'pwd' });
  assert.equal(blocked.structuredContent.error, 'AGENTSAM_TOOL_NOT_APPROVED');
  assert.equal(dispatched.length, 0, 'an unapproved call never reaches the machine');
  assert.deepEqual(ledger.map((r) => [r.tool_key, r.status, r.source_client]), [['agentsam_terminal_local', 'blocked', 'agentsamrc-mcp']]);

  approve = true;
  const run = await tool(rc, t.access_token, 'rc.terminal.run', { connection_id: 'conn_native', command: 'pwd', cwd: '/Users/test' });
  assert.equal(run.isError, undefined);
  assert.equal(run.structuredContent.stdout, '/Users/test\n');
  assert.equal(run.structuredContent.exit_code, 0);
  assert.equal(run.structuredContent.job_id, 'tjob_abcdefgh1234');
  assert.equal(run.structuredContent.tool_key, 'agentsam_terminal_local');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].connection, 'conn_native');
  assert.deepEqual({ command: dispatched[0].args.command, cwd: dispatched[0].args.cwd, connection_id: dispatched[0].args.connection_id }, { command: 'pwd', cwd: '/Users/test', connection_id: 'conn_native' });
  assert.equal(dispatched[0].context.accountId, 'acct_a');
  const success = ledger.at(-1);
  assert.deepEqual([success.status, success.account_id, success.source_client], ['success', 'acct_a', 'agentsamrc-mcp']);
  assert.equal(run.structuredContent.tool_call_id, success.id, 'the result names its ledger row');
  assert.equal(dispatched[0].context.toolCallId, success.id, 'the terminal job is written against the same ledger row');
  assert.equal(calls.length, 0, 'the standalone runtime client is not used when a host binding is present');
});

test('rc.terminal.run refuses a result from a connection other than the one selected', async () => {
  const terminal = { resolve: async () => ({ tool: { tool_key: 'agentsam_terminal_local', handler_key: 'terminal.execute' }, dispatch: async () => ({ connection_id: 'conn_other', exit_code: 0, stdout: 'x', stderr: '' }) }) };
  const { rc } = await build({ terminal });
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const run = await tool(rc, t.access_token, 'rc.terminal.run', { connection_id: 'conn_native', command: 'pwd' });
  assert.equal(run.structuredContent.error, 'runtime_connection_mismatch');
});

test('an injected governor gates rc.terminal.run (cwd, approval, single claim) and takes over rc.fs.*', async () => {
  const dispatched = [];
  const gated = [];
  let verdict = { error: { isError: true, content: [{ type: 'text', text: 'approval_required' }], structuredContent: { error: 'approval_required', approval_id: 'appr_rc_x' } } };
  const fsCalls = [];
  const registered = { id: 'tool_terminal_local', tool_key: 'agentsam_terminal_local', handler_key: 'terminal.execute', requires_approval: 1 };
  const terminal = { resolve: async () => ({ tool: registered, authorizeTool: () => true, requireApproval: () => true,
    dispatch: async ({ args, context }) => { dispatched.push({ args, context }); return { connection_id: args.connection_id, runtime_adapter: 'agentsamd', exit_code: 0, stdout: 'ok', stderr: '' }; } }) };
  const createGovernor = () => ({
    terminalGate: async (input) => { gated.push(input); return verdict; },
    fsOp: async (input) => { fsCalls.push(input); return { content: [{ type: 'text', text: '{}' }], structuredContent: { routed: input.mcpName } }; },
  });
  const { rc, calls } = await build({ terminal, createGovernor });
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const run = (args) => tool(rc, t.access_token, 'rc.terminal.run', { connection_id: 'conn_native', command: 'pwd', ...args });

  assert.equal((await run({})).structuredContent.error, 'cwd_required', 'no default directory');
  assert.equal(gated.length, 0, 'cwd is checked before any approval is filed');

  const pending = await run({ cwd: '/Users/test' });
  assert.equal(pending.structuredContent.error, 'approval_required');
  assert.equal(dispatched.length, 0, 'nothing runs without an approved claim');
  assert.equal(gated[0].tool, registered);
  assert.equal(gated[0].connection.id, 'conn_native');

  verdict = { claim: 'claim:one' };
  const approved = await run({ cwd: '/Users/test' });
  assert.equal(approved.isError, undefined);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].context.idempotencyKey, 'claim:one', 'the claim travels with the execution');

  const read = await tool(rc, t.access_token, 'rc.fs.read', { connection_id: 'conn_native', path: '/a' });
  assert.equal(read.structuredContent.routed, 'rc.fs.read');
  const move = await tool(rc, t.access_token, 'rc.fs.move', { connection_id: 'conn_native', path: '/a', new_path: '/b' });
  assert.equal(move.structuredContent.routed, 'rc.fs.move');
  assert.equal(fsCalls[1].operation, 'filesystem.rename');
  assert.equal(calls.length, 0, 'the runtime client is not called directly when a governor is present');
});
