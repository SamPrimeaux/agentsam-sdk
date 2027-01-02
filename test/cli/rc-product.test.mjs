import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyPortableIdentityMigrations } from '../../packages/identity/migrations/apply-portable.js';
import { compileSuperbash, SUPERBASH_TOOL_KEY } from '../../packages/agentsam-rc/src/superbash.js';
import { createAgentSamRcServer, generateRcSigningKey, RC_TOOLS } from '../../src/mcp/server/rc/index.js';

const ORIGIN = 'https://rc.example.test';
const RES = ORIGIN + '/mcp';
const CB = 'https://app.example.test/cb';
const SCOPES = ['openid', 'profile', 'email', 'terminal.read', 'terminal.execute', 'terminal.manage', 'file.read', 'file.write', 'container.read', 'container.manage', 'container.execute'];
const DAEMON_TOKEN = 'daemon-secret-token-value';
// Operations are discovered from what the machine advertises, never assumed.
const MACHINE_FS = { schema: 'agentsam.machine-fs.v1', operations: ['list', 'read', 'stat', 'hash', 'write', 'create', 'patch', 'rename', 'remove', 'mkdir', 'search'] };
const MACHINE_CAPABILITIES = { 'process.control': true, 'pty.sessions': true, 'pty.io': true };

function d1(sqlite) {
  return {
    prepare(sql) {
      const st = sqlite.prepare(sql); let p = [];
      const o = { bind(...a) { p = a; return o; }, async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { const r = st.run(...p); return { success: true, meta: { changes: r.changes } }; } };
      return o;
    }, exec: async (s) => sqlite.exec(s), batch: async () => [],
  };
}

// The RC server delegates scope enforcement to the machine-tool binding (the hosted
// binding's own tests cover it). Test stand-ins honor the same contract: a principal
// missing a scope the tool requires is rejected with code `insufficient_scope`.
function assertScopesGranted(principal, mcpName) {
  const granted = new Set(principal?.scopes || []);
  const required = RC_TOOLS.find((item) => item.name === mcpName)?.required_scopes || [];
  const missing = required.filter((scope) => !granted.has(scope));
  if (missing.length) throw Object.assign(new Error('insufficient_scope'), { code: 'insufficient_scope', missing_scopes: missing });
}

async function build({ cimd = false, daemon, now, machineTools, identityResource } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(sqlite, { includeOAuthServer: true });
  const t = Math.floor(Date.now() / 1000);
  for (const a of ['acct_a', 'acct_b']) sqlite.prepare(`INSERT INTO accounts (id,display_name,email,created_at,updated_at) VALUES (?,?,?,?,?)`).run(a, a, a + '@x.test', t, t);
  for (const u of ['user_a', 'user_b']) sqlite.prepare(`INSERT INTO identity_users (id,email,created_at,updated_at) VALUES (?,?,?,?)`).run(u, u + '@x.test', t, t);
  sqlite.prepare(`INSERT INTO identity_oauth_resources (id,audience,display_name,created_at,updated_at) VALUES ('res_rc',?,?,?,?)`).run(RES, 'AgentSam Remote Control', t, t);
  SCOPES.forEach((s, i) => {
    sqlite.prepare(`INSERT INTO identity_oauth_scopes (scope,label,description,sensitivity,created_at,updated_at) VALUES (?,?,?,?,?,?)`).run(s, `Label for ${s}`, `Describes ${s}`, s === 'terminal.execute' || s === 'container.execute' ? 'sensitive' : s === 'file.write' || s === 'container.manage' ? 'elevated' : 'normal', t, t);
    sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required,sort_order) VALUES ('res_rc',?,?,?)`).run(s, s === 'openid' ? 1 : 0, i);
  });
  const members = new Set(['user_a:acct_a', 'user_b:acct_b']);
  const sessions = new Map(); // cookie value -> user
  const key = await generateRcSigningKey({ kid: 'rc-test' });
  const calls = [];
  const unwrapRuntimeResult = (value) => value && typeof value === 'object'
    && Object.prototype.hasOwnProperty.call(value, 'result') ? value.result : value;
  const machineToolsFactory = machineTools === undefined ? ({ runtime }) => ({
    async execute({ accountId, principal, connection, mcpName, toolKey, args }) {
      assertScopesGranted(principal, mcpName);
      // Machine selection belongs to the binding: resolve the explicitly selected connection
      // from the account's rows and refuse non-native adapters instead of falling back.
      const explicit = args?.connection_id
        ? (await runtime.list({ accountId })).find((c) => c.id === args.connection_id)
        : null;
      if (args?.connection_id && !explicit) {
        throw Object.assign(new Error('runtime_connection_not_found'), { code: 'runtime_connection_not_found' });
      }
      if (explicit && (explicit.runtime_adapter || explicit.runtimeAdapter) !== 'agentsamd') {
        throw Object.assign(new Error('runtime_adapter_unsupported'), { code: 'runtime_adapter_unsupported' });
      }
      connection = connection || explicit;
      let result;
      if (toolKey === 'agentsam.rc.machines.list') {
        const rows = await runtime.list({ accountId });
        result = rows.filter((c) => (c.runtime_adapter || c.runtimeAdapter) === 'agentsamd').map((c) => ({
          instanceId: c.instance_id,
          name: c.name,
          connections: [{
            connectionId: c.id,
            name: c.name,
            runtimeAdapter: c.runtime_adapter || c.runtimeAdapter,
            executionLane: c.lane,
            isActive: Boolean(c.is_active),
            isDefault: Boolean(c.is_default),
            health: c.health_status,
          }],
        }));
      } else if (toolKey === SUPERBASH_TOOL_KEY) {
        const selected = (await runtime.list({ accountId })).find(c => c.id === args.connection_id);
        if (!selected) return { ok: false, error: 'runtime_connection_not_found' };
        result = unwrapRuntimeResult(await runtime.execute({ accountId, lane: selected.lane || selected.execution_lane, connectionId: selected.id, job: { ...compileSuperbash(args), timeout_ms: args.timeout_ms } }));
      } else if (['agentsam_terminal_local', 'agentsam_terminal_remote', 'agentsam_terminal_sandbox'].includes(toolKey)) {
        const lane = ({
          agentsam_terminal_local: 'local',
          agentsam_terminal_remote: 'remote',
          agentsam_terminal_sandbox: 'sandbox',
        })[toolKey];
        const rows = await runtime.list({ accountId, lane });
        const selected = connection || rows
          .filter((c) => (c.runtime_adapter || c.runtimeAdapter) === 'agentsamd' && (c.lane || c.execution_lane) === lane)
          .sort((a, b) => Number(b.is_default) - Number(a.is_default) || Number(a.priority ?? 999) - Number(b.priority ?? 999))[0];
        if (!selected) return { ok: false, error: 'runtime_connection_missing' };
        result = unwrapRuntimeResult(await runtime.execute({
          accountId,
          lane,
          connectionId: args.connection_id || selected.id,
          job: { command: args.command, cwd: args.cwd || '', timeout_ms: args.timeout_ms },
        }));
      } else {
        const operation = ({
          'agentsam.rc.fs.list': 'filesystem.list',
          'agentsam.rc.fs.read': 'filesystem.read',
          'agentsam.rc.fs.write': 'filesystem.write',
          'agentsam.rc.fs.edit': 'filesystem.patch',
          'agentsam.rc.fs.mkdir': 'filesystem.mkdir',
          'agentsam.rc.fs.move': 'filesystem.rename',
          'agentsam.rc.fs.search': 'filesystem.search',
          'agentsam.rc.fs.stat': 'filesystem.stat',
          'agentsam.rc.fs.remove': 'filesystem.remove',
          'agentsam.rc.process.list': 'process.list',
          'agentsam.rc.process.kill': 'process.kill',
        })[toolKey];
        if (toolKey === 'agentsam.rc.fs.edit') {
          const read = unwrapRuntimeResult(await runtime.invoke({
            accountId, lane: connection.lane, connectionId: connection.id,
            operation: 'filesystem.read', input: { path: args.path, max_bytes: 8 * 1024 * 1024 },
          }));
          if (!read?.sha256) return { ok: false, error: 'filesystem_read_receipt_missing' };
          result = unwrapRuntimeResult(await runtime.invoke({
            accountId, lane: connection.lane, connectionId: connection.id,
            operation, input: { ...args, expected_sha256: read.sha256 },
          }));
        } else {
          result = unwrapRuntimeResult(await runtime.invoke({ accountId, lane: connection.lane, connectionId: connection.id, operation, input: args }));
        }
      }
      return {
        ok: true, result, execution_id: 'exec_test',
        job_id: ['agentsam_terminal_local', 'agentsam_terminal_remote', 'agentsam_terminal_sandbox'].includes(toolKey) ? (result?.job_id || 'tjob_test') : null,
        execution_step_id: 'estep_test', tool_call_id: 'atcl_test', tool_key: toolKey,
      };
    },
  }) : machineTools;
  const connections = [
    { id: 'conn_native', account_id: 'acct_a', instance_id: 'inst_1', name: 'Workstation', runtime_adapter: 'agentsamd', provider: 'local', substrate: 'host', filesystem_capabilities: MACHINE_FS, capabilities: MACHINE_CAPABILITIES, transport: 'direct_https', endpoint_url: 'https://daemon.example.test', auth_mode: 'connection_token', credential_ref: 'cred_native', lane: 'local', is_active: 1, is_default: 0, health_status: 'healthy' },
    { id: 'conn_other', account_id: 'acct_a', instance_id: 'inst_2', name: 'Second machine', runtime_adapter: 'agentsamd', provider: 'local', substrate: 'host', filesystem_capabilities: MACHINE_FS, capabilities: MACHINE_CAPABILITIES, transport: 'direct_https', endpoint_url: 'https://other.example.test', auth_mode: 'connection_token', credential_ref: 'cred_other', lane: 'local', is_active: 1, is_default: 1, health_status: 'healthy' },
    { id: 'conn_legacy', account_id: 'acct_a', instance_id: 'inst_1', name: 'Legacy', runtime_adapter: 'execos_legacy', provider: 'local', substrate: 'host', transport: 'direct_https', endpoint_url: 'https://legacy.example.test', auth_mode: 'connection_token', credential_ref: 'cred_legacy', lane: 'local', is_active: 1, is_default: 0, health_status: 'healthy' },
    { id: 'conn_b', account_id: 'acct_b', instance_id: 'inst_9', name: 'Someone else', runtime_adapter: 'agentsamd', provider: 'local', substrate: 'host', filesystem_capabilities: MACHINE_FS, capabilities: MACHINE_CAPABILITIES, transport: 'direct_https', endpoint_url: 'https://b.example.test', auth_mode: 'connection_token', credential_ref: 'cred_b', lane: 'local', is_active: 1, is_default: 0, health_status: 'healthy' },
  ];
  const rc = await createAgentSamRcServer({
    issuer: ORIGIN, resource: RES, identityResource, db: d1(sqlite),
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
    ...(machineToolsFactory !== undefined ? { machineTools: machineToolsFactory } : {}),
  });
  sessions.set('sess_a', { id: 'user_a', email: 'user_a@x.test', account: 'acct_a' });
  sessions.set('sess_b', { id: 'user_b', email: 'user_b@x.test', account: 'acct_a' }); // user_b is NOT a member of acct_a
  return { rc, sqlite, members, calls, sessions };
}

const req = (rc, path, init) => rc.fetch(new Request(ORIGIN + path, init));
async function connect(rc, { scope, registeredScope, cookie = 'sid=sess_a', decision = 'approve', tamper } = {}) {
  const clientMetadata = { client_name: 'ChatGPT', redirect_uris: [CB], grant_types: ['authorization_code', 'refresh_token'] };
  if (registeredScope) clientMetadata.scope = registeredScope;
  const reg = await (await req(rc, '/oauth/mcp/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(clientMetadata) })).json();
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
async function tokens(rc, scope, registeredScope) {
  const c = await connect(rc, { scope, registeredScope });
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
const rpcResult = async (rc, token, method, params) => {
  const response = await rpc(rc, token, method, params);
  const body = await response.text();
  const data = body.split(/\r?\n/).find((line) => line.startsWith('data:'));
  return JSON.parse(data ? data.slice(5).trim() : body);
};
const tool = async (rc, token, name, args) => (await rpcResult(rc, token, 'tools/call', { name, arguments: args })).result;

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
  assert.ok(prm.default_scopes.includes('file.read'));
  assert.ok(!prm.default_scopes.includes('file.write'));
  assert.ok(!prm.default_scopes.includes('terminal.execute'));
  assert.ok(as.scopes_supported.includes('terminal.execute'));
  assert.ok(as.scopes_supported.includes('file.read'));
  assert.ok(as.scopes_supported.includes('file.write'));
  const withCimd = await build({ cimd: true });
  assert.equal((await (await req(withCimd.rc, '/.well-known/oauth-authorization-server')).json()).client_id_metadata_document_supported, true);
});

test('the authenticated RC catalog exposes only control tools, not machine or container administration', async () => {
  const { rc } = await build();
  const t = await tokens(rc, 'openid terminal.read terminal.execute file.read file.write');
  const listed = await rpcResult(rc, t.access_token, 'tools/list', {});
  const names = listed.result.tools.map(tool => tool.name).sort();
  const expected = [
    'rc.machines.list',
    'rc.fs.list',
    'rc.fs.read',
    'rc.fs.write',
    'rc.fs.edit',
    'rc.fs.mkdir',
    'rc.fs.move',
    'rc.fs.search',
    'rc.fs.stat',
    'rc.fs.remove',
    'rc.process.list',
    'rc.process.kill',
    'rc.session.start',
    'rc.session.list',
    'rc.session.input',
    'rc.session.output',
    'rc.session.signal',
    'rc.session.close',
    'agentsam_terminal_sandbox',
    'agentsam_terminal_local',
    'agentsam_terminal_remote',
    'agentsam_terminal_output_get',
    'rc.terminal.run',
    'sam.superbash',
  ].sort();
  assert.deepEqual(names, expected);
  assert.equal(names.length, 24);
  const health = await (await req(rc, '/health')).json();
  assert.equal(health.tool_count, 24);
  assert.ok(!names.some(name => name.startsWith('rc.machine.') || name.startsWith('container.')));

  const readOnly = await tokens(rc, 'openid terminal.read');
  const denied = await tool(rc, readOnly.access_token, 'rc.fs.write', {
    connection_id: 'conn_native', path: '/tmp/test-file', content: 'denied',
  });
  assert.equal(denied.structuredContent.error, 'insufficient_scope');
});

test('default RC authorization requests read-only filesystem access while keeping writes and terminal execution opt-in', async () => {
  const { rc } = await build();
  const metadata = await (await req(rc, '/.well-known/oauth-protected-resource')).json();
  const defaultScope = [...new Set(metadata.default_scopes)].join(' ');
  const t = await tokens(rc, defaultScope, defaultScope);
  const granted = new Set(t.scope.split(' '));
  assert.ok(granted.has('file.read'));
  assert.equal(granted.has('file.write'), false);
  assert.ok(granted.has('terminal.read'));
  assert.equal(granted.has('terminal.execute'), false);
  assert.equal(granted.has('terminal.manage'), false, 'machine management remains outside RC');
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
  const denied = await tool(rc, idOnly.access_token, 'agentsam_terminal_local', { connection_id: 'conn_native', command: 'echo hi' });
  assert.equal(denied.structuredContent.error, 'insufficient_scope');
  assert.equal(calls.length, 0);
});

test('approval-required terminal calls preserve a resumable approval receipt', async () => {
  const machineTools = {
    execute: async () => ({
      ok: false,
      error: 'approval_required',
      approval_id: 'appr_test',
      execution_id: 'exec_test',
      job_id: 'tjob_test',
      execution_step_id: 'estep_test',
    }),
  };
  const { rc } = await build({ machineTools });
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const run = await tool(rc, t.access_token, 'agentsam_terminal_local', {
    connection_id: 'conn_native',
    command: 'pwd',
  });

  assert.notEqual(run.isError, true, 'approval is a resumable wait state, not a failed MCP call');
  assert.equal(run.structuredContent.status, 'approval_required');
  assert.ok(run.content[0].text.includes(run.structuredContent.approval_id), 'text-only clients must see the approval id');
  assert.equal(run.structuredContent.error, 'approval_required');
  assert.equal(run.structuredContent.approval_id, 'appr_test');
  assert.equal(run.structuredContent.execution_id, 'exec_test');
  assert.equal(run.structuredContent.job_id, 'tjob_test');
  assert.equal(run.structuredContent.execution_step_id, 'estep_test');
});

test('native execution: explicit connection runs on that connection with its own credential', async () => {
  const { rc, calls } = await build();
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const listed = await tool(rc, t.access_token, 'rc.machines.list', {});
  const ids = listed.structuredContent.machines.flatMap((machine) => machine.connections.map((c) => c.connectionId)).sort();
  assert.deepEqual(ids, ['conn_native', 'conn_other'], "RC lists only account-owned agentsamd connections");

  const run = await tool(rc, t.access_token, 'agentsam_terminal_local', { connection_id: 'conn_native', command: 'echo hello' });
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
  const code = async (args) => (await tool(rc, t.access_token, 'agentsam_terminal_local', args)).structuredContent?.error;
  assert.equal(await code({ connection_id: 'conn_missing', command: 'id' }), 'runtime_connection_not_found');
  assert.equal(await code({ connection_id: 'conn_b', command: 'id' }), 'runtime_connection_not_found', 'another account\'s connection');
  assert.equal(await code({ connection_id: 'conn_legacy', command: 'id' }), 'runtime_adapter_unsupported', 'ExecOS is a separate provider, not a fallback');
  const defaulted = await tool(rc, t.access_token, 'agentsam_terminal_local', { command: 'id' });
  assert.equal(defaulted.structuredContent.connection_id, 'conn_other', 'lane tools use the account-selected default when no connection is supplied');
  assert.equal(calls.length, 1, 'the selected default machine is the only execution target');
});

test('refresh rotation and revocation work through the product endpoints', async () => {
  let skew = 0;
  const { rc } = await build({ now: () => Math.floor(Date.now() / 1000) + skew });
  const t = await tokens(rc, 'openid terminal.read');
  const post = (path, body) => req(rc, path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const r = await post('/oauth/mcp/token', { grant_type: 'refresh_token', client_id: t.client_id, refresh_token: t.refresh_token, resource: RES });
  assert.equal(r.status, 200);
  const next = await r.json();
  skew = 31; // past the retry window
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

test('machine file tools default to read access while writes remain separately consented', async () => {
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
  for (const [name, args] of [['rc.fs.read', { path: '/home/u/a.txt' }], ['rc.fs.list', {}], ['rc.fs.write', { path: '/home/u/b.txt', content: 'x' }], ['rc.fs.edit', { path: '/home/u/a.txt', old_text: 'one', new_text: '1' }], ['rc.fs.mkdir', { path: '/home/u/d' }], ['rc.fs.move', { path: '/a', new_path: '/b' }]]) {
    const denied = await tool(rc, readOnly.access_token, name, { connection_id: 'conn_native', ...args });
    assert.equal(denied.structuredContent.error, 'insufficient_scope', name);
  }
  assert.equal(calls.length, 0, 'no scope, no daemon call');

  const fileReadOnly = await tokens(rc, 'openid terminal.read file.read');
  const readOnlyFile = await tool(rc, fileReadOnly.access_token, 'rc.fs.read', { connection_id: 'conn_native', path: '/home/u/a.txt' });
  assert.equal(readOnlyFile.structuredContent.content, 'one two three');
  const list = await tool(rc, fileReadOnly.access_token, 'rc.fs.list', { connection_id: 'conn_native' });
  assert.equal(list.structuredContent.entries[0].name, 'a.txt');
  const writeDenied = await tool(rc, fileReadOnly.access_token, 'rc.fs.write', { connection_id: 'conn_native', path: '/home/u/b.txt', content: 'x' });
  assert.equal(writeDenied.structuredContent.error, 'insufficient_scope', 'file.write remains separately consented');

  const fileWriteOnly = await tokens(rc, 'openid terminal.read file.write');
  const readDenied = await tool(rc, fileWriteOnly.access_token, 'rc.fs.read', { connection_id: 'conn_native', path: '/home/u/a.txt' });
  assert.equal(readDenied.structuredContent.error, 'insufficient_scope', 'file.read is not implied by file.write');
  const writeAllowed = await tool(rc, fileWriteOnly.access_token, 'rc.fs.write', { connection_id: 'conn_native', path: '/home/u/write-only.txt', content: 'x' });
  assert.equal(writeAllowed.structuredContent.written, true);

  const t = await tokens(rc, 'openid terminal.read file.read file.write');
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
  assert.equal((await tool(rc, t.access_token, 'rc.fs.read', { connection_id: 'conn_legacy', path: '/etc/hosts' })).structuredContent.error, 'runtime_adapter_unsupported', 'execos_legacy is not a fallback');
  assert.equal(calls.length, before, 'foreign, unknown and non-native connections never reach a daemon');
});

test('RC machine execution fails closed without the host registry binding', async () => {
  const { rc } = await build({ machineTools: null });
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const run = await tool(rc, t.access_token, 'agentsam_terminal_local', { connection_id: 'conn_native', command: 'pwd' });
  assert.equal(run.structuredContent.error, 'rc_machine_tool_binding_required');
});

test('RC rejects a machine receipt from a connection other than the selected one', async () => {
  const machineTools = () => ({
    execute: async () => ({
      ok: true,
      result: { connection_id: 'conn_other', exit_code: 0, stdout: 'x', stderr: '' },
      job_id: 'tjob_wrong', execution_step_id: 'estep_wrong', tool_call_id: 'atcl_wrong',
      tool_key: 'agentsam_terminal_local',
    }),
  });
  const { rc } = await build({ machineTools });
  const t = await tokens(rc, 'openid terminal.read terminal.execute');
  const run = await tool(rc, t.access_token, 'agentsam_terminal_local', { connection_id: 'conn_native', command: 'pwd' });
  assert.equal(run.structuredContent.error, 'runtime_connection_mismatch');
});

test('legacy terminal calls reach the canonical registered lane and exact authorized machine', async () => {
  const { rc, calls } = await build();
  const token = await tokens(rc, 'openid terminal.read terminal.execute');
  const result = await tool(rc, token.access_token, 'rc.terminal.run', {
    connection_id: 'conn_native', command: 'echo hello',
  });
  assert.equal(result.structuredContent.tool_key, 'agentsam_terminal_local');
  assert.equal(result.structuredContent.connection_id, 'conn_native');
  assert.equal(result.structuredContent.stdout, 'hello\n');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://daemon.example.test/v1/exec');
  for (const connection_id of ['conn_b', 'conn_missing']) {
    const denied = await tool(rc, token.access_token, 'rc.terminal.run', { connection_id, command: 'pwd' });
    assert.equal(denied.structuredContent.error, 'runtime_connection_not_found');
  }
  const read = await tokens(rc, 'openid terminal.read');
  const denied = await tool(rc, read.access_token, 'rc.terminal.run', { connection_id: 'conn_native', command: 'pwd' });
  assert.equal(denied.structuredContent.error, 'insufficient_scope');
  assert.equal(calls.length, 1);
});

test('Superbash is a registered scoped tool with explicit cwd, immutable command and normalized receipt', async () => {
  const { rc, calls } = await build();
  const token = await tokens(rc, 'openid terminal.read terminal.execute');
  const script = "printf '%s\\n' \"quoted 'script'\"";
  const args = { connection_id: 'conn_native', cwd: '/home/u', script };
  const result = await tool(rc, token.access_token, 'sam.superbash', args);
  assert.equal(result.structuredContent.operation, 'sam.superbash');
  assert.equal(result.structuredContent.status, 'completed');
  assert.equal(result.structuredContent.tool_key, SUPERBASH_TOOL_KEY);
  assert.equal(result.structuredContent.connection_id, 'conn_native');
  assert.match(result.structuredContent.script_sha256, /^[0-9a-f]{64}$/);
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.cwd, '/home/u');
  assert.match(body.args.at(-1), /bash --noprofile --norc -e -o pipefail -c/);
  for (const connection_id of ['conn_b', 'conn_missing']) {
    assert.equal((await tool(rc, token.access_token, 'sam.superbash', { ...args, connection_id })).structuredContent.error, 'runtime_connection_not_found');
  }
  const read = await tokens(rc, 'openid terminal.read');
  assert.equal((await tool(rc, read.access_token, 'sam.superbash', args)).structuredContent.error, 'insufficient_scope');
  assert.equal((await tool(rc, token.access_token, 'sam.superbash', { ...args, cwd: '.' })).structuredContent.error, 'superbash_absolute_cwd_required');
  assert.equal(calls.length, 1, 'denied calls must never reach native runtime');
});

test('Superbash preserves canonical approval resume with the exact compiled script', async () => {
  let pending;
  const machineTools = () => ({
    execute: async ({ principal, toolKey, mcpName, args, approvalId }) => {
      assertScopesGranted(principal, mcpName);
      assert.equal(toolKey, SUPERBASH_TOOL_KEY);
      if (!approvalId) {
        pending = structuredClone(args);
        return { ok: false, error: 'approval_required', approval_id: 'appr_superbash', job_id: 'tjob_superbash' };
      }
      assert.equal(approvalId, 'appr_superbash');
      if (JSON.stringify(args) !== JSON.stringify(pending)) return { ok: false, error: 'approval_request_mismatch' };
      return { ok: true, result: { connection_id: 'conn_native', exit_code: 0, stdout: 'approved', stderr: '' },
        execution_id: 'exec_test', job_id: 'tjob_superbash', tool_key: toolKey };
    },
  });
  const { rc } = await build({ machineTools });
  const token = await tokens(rc, 'openid terminal.read terminal.execute');
  const args = { connection_id: 'conn_native', cwd: '/home/u', script: "printf '%s' approved", timeout_ms: 3000 };
  const first = await tool(rc, token.access_token, 'sam.superbash', args);
  assert.equal(first.structuredContent.status, 'approval_required');
  assert.equal(first.structuredContent.approval_id, 'appr_superbash');
  const modified = await tool(rc, token.access_token, 'sam.superbash', { ...args, script: 'echo changed', approval_id: 'appr_superbash' });
  assert.equal(modified.structuredContent.error, 'approval_request_mismatch');
  const resumed = await tool(rc, token.access_token, 'sam.superbash', { ...args, approval_id: 'appr_superbash' });
  assert.equal(resumed.structuredContent.status, 'completed');
  assert.equal(resumed.structuredContent.stdout, 'approved');
  assert.equal(resumed.structuredContent.job_id, 'tjob_superbash');
});

test('machine tools for search, process control and terminal sessions reach the registry with their own scopes', async () => {
  const calls = [];
  const machineTools = ({ runtime }) => ({
    execute: async ({ principal, toolKey, mcpName, args }) => {
      assertScopesGranted(principal, mcpName);
      calls.push({ toolKey, mcpName, args });
      return { ok: true, result: { ok: true }, execution_id: 'exec_t', execution_step_id: 'estep_t', tool_call_id: 'atcl_t', tool_key: toolKey };
    },
  });
  const { rc } = await build({ machineTools });
  const full = await tokens(rc, 'openid terminal.read terminal.execute file.read file.write');
  const runs = [
    ['rc.fs.search', { connection_id: 'conn_native', path: '/home/u', q: 'TODO', mode: 'content' }, 'agentsam.rc.fs.search'],
    ['rc.fs.stat', { connection_id: 'conn_native', path: '/home/u/a.txt' }, 'agentsam.rc.fs.stat'],
    ['rc.fs.remove', { connection_id: 'conn_native', path: '/home/u/old', recursive: true }, 'agentsam.rc.fs.remove'],
    ['rc.process.list', { connection_id: 'conn_native', q: 'node' }, 'agentsam.rc.process.list'],
    ['rc.process.kill', { connection_id: 'conn_native', pid: 4242, signal: 'term' }, 'agentsam.rc.process.kill'],
    ['rc.session.start', { connection_id: 'conn_native', cwd: '/home/u' }, 'agentsam.rc.session.start'],
    ['rc.session.list', {}, 'agentsam.rc.session.list'],
    ['rc.session.input', { session_id: 'tsess_1', data: 'ls', enter: true }, 'agentsam.rc.session.input'],
    ['rc.session.output', { session_id: 'tsess_1', offset: 10 }, 'agentsam.rc.session.output'],
    ['rc.session.signal', { session_id: 'tsess_1', signal: 'int' }, 'agentsam.rc.session.signal'],
    ['rc.session.close', { session_id: 'tsess_1' }, 'agentsam.rc.session.close'],
  ];
  for (const [name, args, toolKey] of runs) {
    const out = await tool(rc, full.access_token, name, args);
    assert.equal(out.structuredContent.ok, true, name);
    const call = calls.at(-1);
    assert.equal(call.mcpName, name);
    assert.equal(call.toolKey, toolKey);
    for (const [key, value] of Object.entries(args)) assert.deepEqual(call.args[key], value, name + '.' + key);
  }

  // Reading is separate from acting: a read-only grant can list and read, never type or kill.
  const readOnly = await tokens(rc, 'openid terminal.read file.read');
  for (const [name, args] of [
    ['rc.session.list', {}],
    ['rc.session.output', { session_id: 'tsess_1' }],
    ['rc.process.list', { connection_id: 'conn_native' }],
    ['rc.fs.search', { connection_id: 'conn_native', path: '/home/u', q: 'x' }],
  ]) assert.equal((await tool(rc, readOnly.access_token, name, args)).structuredContent.ok, true, name);
  for (const [name, args] of [
    ['rc.session.start', { connection_id: 'conn_native' }],
    ['rc.session.input', { session_id: 'tsess_1', data: 'x' }],
    ['rc.session.signal', { session_id: 'tsess_1', signal: 'kill' }],
    ['rc.process.kill', { connection_id: 'conn_native', pid: 4242 }],
    ['rc.fs.remove', { connection_id: 'conn_native', path: '/home/u/a' }],
  ]) assert.equal((await tool(rc, readOnly.access_token, name, args)).structuredContent.error, 'insufficient_scope', name);
});

test('the sign-in resource shares identity only and its token cannot open MCP', async () => {
  const audience = ORIGIN + '/identity';
  const { rc, sqlite } = await build({ identityResource: audience });
  sqlite.prepare(`INSERT INTO identity_oauth_resources (id,audience,display_name,created_at,updated_at) VALUES ('res_id',?,'Sign in',1,1)`).run(audience);
  for (const s of ['openid', 'profile', 'email']) sqlite.prepare(`INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required,sort_order) VALUES ('res_id',?,?,1)`).run(s, s === 'openid' ? 1 : 0);
  const reg = await (await req(rc, '/oauth/mcp/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'App', redirect_uris: [CB], scope: 'openid profile email' }) })).json();
  const verifier = 'v'.repeat(43) + 'A';
  const code_challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CB, state: 's', scope: 'openid profile email', nonce: 'n1', code_challenge, code_challenge_method: 'S256' });
  const c = { consentPage: await req(rc, '/oauth/mcp/authorize?' + q, { headers: { cookie: 'sid=sess_a' } }), cookie: 'sid=sess_a', decision: 'approve' };
  assert.equal(c.consentPage.status, 200);
  const code = new URL((await consent(rc, c)).headers.get('location')).searchParams.get('code');
  const res = await req(rc, '/oauth/mcp/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: reg.client_id, code, code_verifier: verifier, redirect_uri: CB }) });
  const token = await res.json();
  assert.equal(res.status, 200, JSON.stringify(token));
  assert.deepEqual(token.scope.split(' ').sort(), ['email', 'openid', 'profile']);
  assert.equal(JSON.parse(Buffer.from(token.id_token.split('.')[1], 'base64url')).nonce, 'n1');
  const who = await (await req(rc, '/oauth/mcp/userinfo', { headers: { authorization: 'Bearer ' + token.access_token } })).json();
  assert.deepEqual([who.sub, who.email, who.email_verified], ['user_a', 'user_a@x.test', true]);
  assert.equal((await rpc(rc, token.access_token, 'tools/list', {})).status, 401);
  // A request for tools still has to name its resource.
  q.set('scope', 'openid mcp:tools');
  assert.match((await req(rc, '/oauth/mcp/authorize?' + q, { headers: { cookie: 'sid=sess_a' } })).headers.get('location') || '', /error=invalid_target/);
});
