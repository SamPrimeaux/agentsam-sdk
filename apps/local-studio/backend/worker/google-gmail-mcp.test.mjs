import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { completeGmailOAuth, beginGmailOAuth, getGmailMcpAccessToken } from './gmail-service.js';
import { callGoogleWorkspaceMcpTool, listGoogleWorkspaceMcpTools } from './plugin-mcp-client.js';
import {
  executeGoogleGmailMcpTool,
  resolveGoogleGmailMcpEndpoint,
  resumeGoogleGmailMcpApproval,
  syncGoogleGmailMcpTools,
} from './google-gmail-mcp.js';
import { handleAgentControlRequest } from './agent-control-service.js';
import { createLocalStudioPluginRuntime } from './plugin-registry.js';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';

const ENDPOINT = 'https://gmailmcp.googleapis.com/mcp/v1';
const ORIGIN = 'https://agentsam.inneranimalmedia.com';
const ACCOUNT = 'au_test';
const EMAIL = 'info@inneranimals.com';
const ALL_GMAIL_SCOPES = [
  'openid', 'email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.settings.basic',
];

function rpc(id, result) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function rpcError(id, error) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function recorder(handler) {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), headers: init.headers, body });
    return handler(body, calls.length);
  };
  return { calls, fetcher };
}

async function withFetch(fetcher, callback) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetcher;
  try { return await callback(); } finally { globalThis.fetch = previous; }
}


/** Run `callback` with console output captured. Nothing leaks to the test runner's output. */
async function captureConsole(callback) {
  const logs = [];
  const originals = {};
  for (const level of ['log', 'info', 'warn', 'error']) {
    originals[level] = console[level];
    console[level] = (...args) => { logs.push({ level, args }); };
  }
  try {
    const result = await callback();
    return { result, logs };
  } finally {
    for (const level of Object.keys(originals)) console[level] = originals[level];
  }
}

/** The only console event OAuth completion may emit in these fixtures: the best-effort tool sync was skipped. */
function assertOnlySyncSkipped(logs, reasonPattern) {
  assert.ok(logs.length >= 1, 'expected the google_gmail_mcp_sync_skipped event');
  for (const entry of logs) {
    assert.equal(entry.level, 'warn');
    assert.equal(entry.args[0], 'google_gmail_mcp_sync_skipped');
    assert.match(String(entry.args[1]), reasonPattern);
  }
}

/** Connect Gmail through the real OAuth store and add the registry tables the MCP adapter writes. */
async function connectedFixture({ grantedScopes = ALL_GMAIL_SCOPES, requiredScopes = ALL_GMAIL_SCOPES } = {}) {
  const fixture = createPluginOAuthTestFixture();
  const { sqlite } = fixture;
  sqlite.exec(fs.readFileSync(new URL('../../../../test/fixtures/acp-production-d1-schema.sql', import.meta.url), 'utf8'));
  sqlite.prepare('INSERT INTO accounts (id) VALUES (?)').run(ACCOUNT);
  sqlite.exec(`
    ALTER TABLE agentsam_plugins ADD COLUMN endpoint_url TEXT;
    ALTER TABLE agentsam_plugins ADD COLUMN transport TEXT;
    UPDATE agentsam_plugins SET transport='remote_jsonrpc' WHERE plugin_key='google-gmail';
    CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY, domain TEXT, is_active INTEGER DEFAULT 1);
    INSERT INTO agentsam_capabilities VALUES ('email.read','email',1),('email.draft','email',1),('email.send','email',1),('email.modify','email',1),('email.settings','email',1);
    CREATE TABLE agentsam_tools(
      id TEXT PRIMARY KEY DEFAULT ('tool_' || lower(hex(randomblob(8)))), tool_name TEXT UNIQUE, display_name TEXT,
      tool_category TEXT, handler_type TEXT, description TEXT, input_schema TEXT, output_schema TEXT,
      mcp_service_url TEXT, handler_config TEXT, intent_tags TEXT, intent_category_tags TEXT, is_global INTEGER,
      tool_key TEXT, capability_key TEXT, handler_key TEXT, task_type TEXT, domain TEXT, capability_tier TEXT,
      oauth_visible INTEGER, plugin_key TEXT, plugin_id TEXT, sort_priority INTEGER, is_active INTEGER DEFAULT 1,
      account_id TEXT, connector_priority INTEGER, updated_at INTEGER);
    CREATE TABLE agentsam_tool_policy(
      tool_id TEXT PRIMARY KEY, risk_level TEXT, requires_approval INTEGER, requires_confirmation INTEGER,
      dispatch_target TEXT, oauth_visible INTEGER, connector_visible INTEGER, connector_priority INTEGER,
      connector_access_class TEXT, updated_at INTEGER);
    CREATE TABLE agentsam_tool_capabilities(tool_id TEXT, capability_key TEXT, requirement_type TEXT, is_primary INTEGER);
  `);
  sqlite.prepare("UPDATE agentsam_plugins SET endpoint_url=?, config_json=json_set(config_json,'$.oauth_permissions.required_scopes',json(?)) WHERE plugin_key='google-gmail'")
    .run(ENDPOINT, JSON.stringify(requiredScopes));
  if (typeof fixture.env.DB.batch !== 'function') {
    fixture.env.DB.batch = async (statements) => { for (const statement of statements) await statement.run(); return []; };
  }
  const started = await beginGmailOAuth(new Request(ORIGIN + '/api/work/gmail/oauth/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), fixture.env, ACCOUNT);
  const authorize = new URL((await started.json()).authorize_url);
  const state = authorize.searchParams.get('state');
  const googleFetch = async (input) => {
    if (String(input).includes('/token')) {
      return Response.json({ access_token: 'gmail-access-token', refresh_token: 'gmail-refresh-token', expires_in: 3600, scope: grantedScopes.join(' ') });
    }
    if (String(input).includes('userinfo')) return Response.json({ email: EMAIL });
    throw new Error('unexpected_google_request:' + input);
  };
  const { result: response, logs } = await captureConsole(() => withFetch(googleFetch, () => completeGmailOAuth(
    new Request(ORIGIN + '/api/oauth/google/callback?code=c&state=' + encodeURIComponent(state)), fixture.env)));
  assert.equal(response.status, 302);
  // The fixture has no live Google MCP, so OAuth completion's best-effort sync must report itself skipped (and nothing else).
  assertOnlySyncSkipped(logs, grantedScopes.includes('https://www.googleapis.com/auth/gmail.send')
    ? /^unexpected_google_request:/ : /^gmail_scope_missing$/);
  return fixture;
}

const CATALOG = [
  { name: 'search_threads', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'send_message', description: 'Send', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
  { name: 'create_draft', description: 'Draft', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
];

const catalogHandler = (tools = CATALOG) => (body) => {
  if (body.method === 'server/discover') return rpc(body.id, { serverInfo: { name: 'gmail-mcp' } });
  if (body.method === 'tools/list') return rpc(body.id, { tools });
  throw new Error('unexpected_method:' + body.method);
};

// --- transport -------------------------------------------------------------------------------

test('Google transport is stateless: no initialize, namespaced _meta, protocol header, bearer token', async () => {
  let listCalls = 0;
  const { calls, fetcher } = recorder((body) => {
    if (body.method === 'server/discover') return rpc(body.id, { serverInfo: { name: 'gmail-mcp' } });
    listCalls += 1;
    return rpc(body.id, { tools: [{ name: 't' + listCalls }], nextCursor: listCalls < 2 ? 'page2' : undefined });
  });
  const result = await listGoogleWorkspaceMcpTools(ENDPOINT, 'tok', fetcher);
  assert.equal(result.discovery.serverInfo.name, 'gmail-mcp');
  assert.deepEqual(result.tools.map((tool) => tool.name), ['t1', 't2']);
  assert.deepEqual(calls.map((call) => call.body.method), ['server/discover', 'tools/list', 'tools/list']);
  assert.equal(calls[2].body.params.cursor, 'page2');
  for (const call of calls) {
    assert.equal(call.headers.authorization, 'Bearer tok');
    assert.equal(call.headers['mcp-protocol-version'], '2026-07-28');
    assert.equal(call.headers['mcp-session-id'], undefined);
    assert.equal(call.body.params._meta['io.modelcontextprotocol/protocolVersion'], '2026-07-28');
    assert.deepEqual(call.body.params._meta['io.modelcontextprotocol/clientCapabilities'], { elicitation: { form: {} } });
  }
});

test('Google transport parses event-stream responses and matches the request id', async () => {
  const fetcher = async (_url, init) => {
    const id = JSON.parse(init.body).id;
    const stream = 'event: ping\ndata: not-json\n\n'
      + 'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: 'other', result: { wrong: true } }) + '\n\n'
      + 'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ok' }] } }) + '\n\n';
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const result = await callGoogleWorkspaceMcpTool(ENDPOINT, 'tok', 'search_threads', { query: 'x' }, {}, fetcher);
  assert.deepEqual(result.content, [{ type: 'text', text: 'ok' }]);
});

test('Google transport maps HTTP, JSON-RPC, endpoint and credential failures to stable codes', async () => {
  await assert.rejects(
    callGoogleWorkspaceMcpTool(ENDPOINT, 'tok', 't', {}, {}, async () => new Response('denied', { status: 403 })),
    (error) => error.code === 'google_mcp_http_error' && error.status === 403 && error.message === 'google_mcp_http_403');
  await assert.rejects(
    callGoogleWorkspaceMcpTool(ENDPOINT, 'tok', 't', {}, {}, async (_url, init) => rpcError(JSON.parse(init.body).id, { code: -32602, message: 'bad params' })),
    (error) => error.code === 'google_mcp_rpc_error' && error.rpcCode === -32602);
  await assert.rejects(callGoogleWorkspaceMcpTool('https://evil.example.com/mcp', 'tok', 't', {}, {}, async () => { throw new Error('must not fetch'); }),
    /google_mcp_endpoint_invalid/);
  await assert.rejects(callGoogleWorkspaceMcpTool(ENDPOINT, '', 't', {}, {}, async () => { throw new Error('must not fetch'); }),
    /google_mcp_access_token_required/);
});

// --- sync ------------------------------------------------------------------------------------

test('sync registers provider tools in the existing registry with DB capabilities and no new tables', async () => {
  const fixture = await connectedFixture();
  try {
    const listTables = () => fixture.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((row) => row.name);
    const tablesBefore = listTables();
    const { calls, fetcher } = recorder(catalogHandler());
    const result = await syncGoogleGmailMcpTools(fixture.env, ACCOUNT, EMAIL, fetcher);
    assert.equal(result.count, 3);
    assert.ok(calls.every((call) => call.headers.authorization === 'Bearer gmail-access-token'));
    const tools = fixture.sqlite.prepare("SELECT tool_name, plugin_key, capability_key, mcp_service_url, json_extract(handler_config,'$.provider') AS provider FROM agentsam_tools ORDER BY tool_name").all();
    assert.deepEqual(tools.map((tool) => tool.tool_name), ['agentsam_gmail_mcp_create_draft', 'agentsam_gmail_mcp_search_threads', 'agentsam_gmail_mcp_send_message']);
    assert.deepEqual(tools.map((tool) => tool.capability_key), ['email.draft', 'email.read', 'email.send']);
    assert.ok(tools.every((tool) => tool.plugin_key === 'google-gmail' && tool.provider === 'google_gmail' && tool.mcp_service_url === ENDPOINT));
    const policies = fixture.sqlite.prepare('SELECT connector_access_class, dispatch_target FROM agentsam_tool_policy').all();
    assert.equal(policies.length, 3);
    assert.ok(policies.every((policy) => policy.dispatch_target === 'mcp'));
    assert.deepEqual(listTables(), tablesBefore);
    // Re-sync is idempotent and deactivates tools Google no longer lists.
    await syncGoogleGmailMcpTools(fixture.env, ACCOUNT, EMAIL, recorder(catalogHandler(CATALOG.slice(0, 2))).fetcher);
    const active = fixture.sqlite.prepare('SELECT tool_name FROM agentsam_tools WHERE is_active=1 ORDER BY tool_name').all().map((row) => row.tool_name);
    assert.deepEqual(active, ['agentsam_gmail_mcp_search_threads', 'agentsam_gmail_mcp_send_message']);
  } finally { fixture.sqlite.close(); }
});

// --- execute / scope failure / approval ---------------------------------------------------------

async function syncedTool(fixture, name) {
  await syncGoogleGmailMcpTools(fixture.env, ACCOUNT, EMAIL, recorder(catalogHandler()).fetcher);
  const row = fixture.sqlite.prepare('SELECT * FROM agentsam_tools WHERE tool_name=?').get('agentsam_gmail_mcp_' + name);
  return { ...row, handler_config: JSON.parse(row.handler_config) };
}

const OWNER = { installation_key: EMAIL, endpoint_url: ENDPOINT };

test('execute calls the provider with the account token and strips account_email', async () => {
  const fixture = await connectedFixture();
  try {
    const tool = await syncedTool(fixture, 'search_threads');
    const { calls, fetcher } = recorder((body) => rpc(body.id, { content: [{ type: 'text', text: 'threads' }], structuredContent: { n: 1 } }));
    const result = await executeGoogleGmailMcpTool(fixture.env, ACCOUNT, tool, { query: 'is:unread', account_email: EMAIL }, {}, OWNER, fetcher);
    assert.equal(result.provider, 'google_gmail');
    assert.equal(result.tool, 'search_threads');
    assert.deepEqual(result.structuredContent, { n: 1 });
    assert.deepEqual(calls[0].body.params.arguments, { query: 'is:unread' });
    assert.equal(calls[0].body.params.name, 'search_threads');
    assert.equal(calls[0].headers.authorization, 'Bearer gmail-access-token');
  } finally { fixture.sqlite.close(); }
});

test('a missing OAuth scope is a grant failure, never an approval request', async () => {
  const fixture = await connectedFixture({ grantedScopes: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly'] });
  try {
    const tool = { tool_name: 'agentsam_gmail_mcp_send_message', handler_key: 'send_message', handler_config: { provider: 'google_gmail', remote_tool: 'send_message' } };
    const fetcher = async () => { throw new Error('provider must not be called without the grant'); };
    await assert.rejects(
      executeGoogleGmailMcpTool(fixture.env, ACCOUNT, tool, {}, {}, OWNER, fetcher),
      (error) => error.code === 'gmail_scope_missing' && error.failureOrigin === 'grant'
        && error.missing_scopes.includes('https://www.googleapis.com/auth/gmail.send'));
    assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_approval_queue').get().n, 0);
    await assert.rejects(getGmailMcpAccessToken(fixture.env, ACCOUNT, 'nobody@example.com'), (error) => error.failureOrigin === 'grant');
  } finally { fixture.sqlite.close(); }
});

const approvalResult = {
  resultType: 'input_required',
  requestState: 'opaque-state-1',
  inputRequests: { approval_choice: { params: { message: 'Send this email?', requestedSchema: { properties: { approval_choice: {
    title: 'Allow send?', enum: ['ALLOW_ONCE', 'DENY_ONCE'], enumNames: ['Allow once', 'Deny'] } } } } } },
};

test('input_required becomes an approval-queue row; the decision resumes with the exact provider enum', async () => {
  const fixture = await connectedFixture();
  try {
    const tool = await syncedTool(fixture, 'send_message');
    const gate = recorder((body) => rpc(body.id, approvalResult));
    const pending = await executeGoogleGmailMcpTool(fixture.env, ACCOUNT, tool, { to: 'a@example.com', subject: 'Hi', account_email: EMAIL }, {}, OWNER, gate.fetcher);
    assert.equal(pending.status, 'approval_required');
    assert.deepEqual(pending.choices.map((choice) => choice.value), ['ALLOW_ONCE', 'DENY_ONCE']);
    const row = fixture.sqlite.prepare('SELECT * FROM agentsam_approval_queue WHERE id=?').get(pending.approval_id);
    assert.equal(row.account_id, ACCOUNT);
    assert.equal(row.status, 'pending');
    const metadata = JSON.parse(row.metadata_json);
    assert.equal(metadata.provider_action, 'google_gmail_mcp');
    assert.equal(metadata.request_state, 'opaque-state-1');
    assert.equal(metadata.account_email, EMAIL);

    const resume = recorder((body) => rpc(body.id, { content: [{ type: 'text', text: 'sent' }] }));
    const approved = await resumeGoogleGmailMcpApproval(fixture.env, ACCOUNT, metadata, 'approved', 'ALLOW_ONCE', resume.fetcher);
    assert.equal(approved.decision, 'approved');
    assert.equal(resume.calls[0].body.params.requestState, 'opaque-state-1');
    assert.deepEqual(resume.calls[0].body.params.inputResponses.approval_choice, { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } });

    const denied = await resumeGoogleGmailMcpApproval(fixture.env, ACCOUNT, metadata, 'denied', '', resume.fetcher);
    assert.equal(denied.choice, 'DENY_ONCE');
    assert.equal(denied.decision, 'denied');
    // A free-form choice never reaches Google: unknown values fall back to the user's decision.
    const guarded = await resumeGoogleGmailMcpApproval(fixture.env, ACCOUNT, metadata, 'approved', 'ALLOW_FOREVER', resume.fetcher);
    assert.equal(guarded.choice, 'ALLOW_ONCE');
    await assert.rejects(resumeGoogleGmailMcpApproval(fixture.env, ACCOUNT, { provider_action: 'other' }, 'approved', '', resume.fetcher), /google_gmail_mcp_approval_not_found/);
  } finally { fixture.sqlite.close(); }
});

// --- resume through the existing approval decision route -------------------------------------------

test('deciding the approval on the agent-control route resumes the provider call (existing approval machinery)', async () => {
  const fixture = await connectedFixture();
  try {
    const tool = await syncedTool(fixture, 'send_message');
    const pending = await executeGoogleGmailMcpTool(fixture.env, ACCOUNT, tool, { to: 'a@example.com', account_email: EMAIL }, {}, OWNER,
      recorder((body) => rpc(body.id, approvalResult)).fetcher);
    const resume = recorder((body) => rpc(body.id, { content: [{ type: 'text', text: 'sent' }] }));
    const response = await handleAgentControlRequest(new Request(ORIGIN + '/api/agent-control/v1/approvals/' + pending.approval_id + '/decision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', provider_choice: 'ALLOW_ONCE' }),
    }), fixture.env, ACCOUNT, ACCOUNT, { authenticatedSession: true, providerFetch: resume.fetcher });
    const payload = await response.json();
    assert.equal(response.status, 202, JSON.stringify(payload));
    assert.equal(payload.provider_result.decision, 'approved');
    assert.equal(resume.calls.length, 1);
    assert.equal(resume.calls[0].body.params.requestState, 'opaque-state-1');
    assert.equal(resume.calls[0].body.params.inputResponses.approval_choice.content.approval_choice, 'ALLOW_ONCE');
    assert.equal(fixture.sqlite.prepare('SELECT status FROM agentsam_approval_queue WHERE id=?').get(pending.approval_id).status, 'approved');
  } finally { fixture.sqlite.close(); }
});

// --- governed dispatch (the wiring) ------------------------------------------------------------------

test('the governed plugin runtime dispatches google-gmail tools to the Gmail MCP adapter', async () => {
  const fixture = await connectedFixture();
  try {
    await syncedTool(fixture, 'search_threads');
    const { calls, fetcher } = recorder((body) => rpc(body.id, { content: [{ type: 'text', text: 'via runtime' }] }));
    // The registry view selects the full production column set; widen the minimal fixture tables on demand.
    const tableForAlias = { p: 'agentsam_plugins', i: 'agentsam_plugin_installations', t: 'agentsam_tools' };
    let runtime;
    for (let attempt = 0; attempt < 80 && !runtime; attempt += 1) {
      try {
        runtime = await createLocalStudioPluginRuntime(fixture.env, ACCOUNT, { mcpFetch: fetcher, materializeCloudflare: false });
      } catch (error) {
        const missing = /no such column: (?:(\w+)\.)?(\w+)/.exec(String(error?.message));
        if (!missing) throw error;
        fixture.sqlite.exec(`ALTER TABLE ${tableForAlias[missing[1]] || 'agentsam_plugins'} ADD COLUMN ${missing[2]} TEXT`);
      }
    }
    assert.ok(runtime, 'plugin runtime loads');
    const tool = runtime.tools.find((row) => row.tool_name === 'agentsam_gmail_mcp_search_threads');
    assert.ok(tool, 'synced Gmail tool is visible in the account registry');
    const result = await runtime.execute(tool.tool_key, { query: 'x' }, { accountId: ACCOUNT });
    assert.equal(result.provider, 'google_gmail');
    assert.equal(calls[0].url, ENDPOINT);
    assert.equal(calls[0].body.params.name, 'search_threads');
  } finally { fixture.sqlite.close(); }
});

// --- all 30 provider tools: registry conformance, governed dispatch, approval, scopes --------------------

const PROVIDER_FIXTURE = JSON.parse(fs.readFileSync(new URL('../../../../test/fixtures/google-gmail-mcp-tools-list.json', import.meta.url), 'utf8'));
const PROVIDER_NAMES = PROVIDER_FIXTURE.tools.map((tool) => tool.name).sort();
// Rows that already existed in prod before migration 1499.
const PRE_1499 = ['apply_sensitive_message_label', 'apply_sensitive_thread_label', 'create_draft', 'create_label', 'get_thread',
  'label_message', 'label_thread', 'list_drafts', 'list_labels', 'search_threads', 'unlabel_message', 'unlabel_thread'];
// What the fake provider elicits approval for (Google decides this server-side; the adapter must surface it).
const ELICITS_APPROVAL = (name) => /^(send_message|reply|forward|create_filter|update_draft)$|^(trash|untrash|mark|unmark)_/.test(name);

function migrationToolNames() {
  const sql = fs.readFileSync(new URL('../migrations/1499_google_gmail_mcp_all_tools.sql', import.meta.url), 'utf8');
  return [...sql.matchAll(/^\s*\('([a-z_]+)','[^']*','(?:low|medium|high)','email\.[a-z]+',[01],'(?:read|write)'\)/gm)].map((m) => m[1]);
}

async function loadRuntime(fixture, fetcher) {
  const tableForAlias = { p: 'agentsam_plugins', i: 'agentsam_plugin_installations', t: 'agentsam_tools' };
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      return await createLocalStudioPluginRuntime(fixture.env, ACCOUNT, { mcpFetch: fetcher, materializeCloudflare: false });
    } catch (error) {
      const missing = /no such column: (?:(\w+)\.)?(\w+)/.exec(String(error?.message));
      if (!missing) throw error;
      fixture.sqlite.exec(`ALTER TABLE ${tableForAlias[missing[1]] || 'agentsam_plugins'} ADD COLUMN ${missing[2]} TEXT`);
    }
  }
  throw new Error('plugin runtime did not load');
}

test('conformance: migration 1499 plus the pre-existing rows cover exactly Google\'s tools/list fixture', () => {
  assert.equal(PROVIDER_NAMES.length, 30);
  const added = migrationToolNames().sort();
  assert.equal(added.length, 18);
  assert.deepEqual([...PRE_1499, ...added].sort(), PROVIDER_NAMES);
});

test('conformance: syncing the provider fixture registers all 30 tools keyed by provider name with DB capabilities', async () => {
  const fixture = await connectedFixture();
  try {
    const synced = await syncGoogleGmailMcpTools(fixture.env, ACCOUNT, EMAIL, recorder(catalogHandler(PROVIDER_FIXTURE.tools)).fetcher);
    assert.equal(synced.count, 30);
    const rows = fixture.sqlite.prepare('SELECT tool_name, handler_key, capability_key, mcp_service_url FROM agentsam_tools WHERE is_active=1 ORDER BY handler_key').all();
    assert.deepEqual(rows.map((row) => row.handler_key), PROVIDER_NAMES);
    for (const row of rows) {
      assert.equal(row.tool_name, 'agentsam_gmail_mcp_' + row.handler_key);
      assert.equal(row.mcp_service_url, ENDPOINT);
    }
    const capability = Object.fromEntries(rows.map((row) => [row.handler_key, row.capability_key]));
    for (const name of ['create_filter', 'list_filters']) assert.equal(capability[name], 'email.settings');
    for (const name of ['send_message', 'reply', 'forward']) assert.equal(capability[name], 'email.send');
    for (const name of ['create_draft', 'update_draft']) assert.equal(capability[name], 'email.draft');
    for (const name of ['get_draft', 'get_message', 'get_thread', 'search_threads', 'list_drafts', 'list_labels']) assert.equal(capability[name], 'email.read');
    assert.equal(capability.trash_thread, 'email.modify');
    // Drift: a tool Google stops listing is deactivated, never silently kept callable.
    await syncGoogleGmailMcpTools(fixture.env, ACCOUNT, EMAIL, recorder(catalogHandler(PROVIDER_FIXTURE.tools.slice(1))).fetcher);
    assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE is_active=1').get().n, 29);
  } finally { fixture.sqlite.close(); }
});

test('all 30 tools resolve and execute through the governed runtime; approval-gated tools surface approval_required', async () => {
  const fixture = await connectedFixture();
  try {
    await syncGoogleGmailMcpTools(fixture.env, ACCOUNT, EMAIL, recorder(catalogHandler(PROVIDER_FIXTURE.tools)).fetcher);
    const { calls, fetcher } = recorder((body) => {
      const name = body.params?.name;
      return ELICITS_APPROVAL(name)
        ? rpc(body.id, approvalResult)
        : rpc(body.id, { content: [{ type: 'text', text: 'ok:' + name }], structuredContent: { name } });
    });
    const runtime = await loadRuntime(fixture, fetcher);
    const seen = [];
    for (const name of PROVIDER_NAMES) {
      const tool = runtime.tools.find((row) => row.tool_name === 'agentsam_gmail_mcp_' + name);
      assert.ok(tool, name + ' is visible in the account registry');
      const result = await runtime.execute(tool.tool_key, {}, { accountId: ACCOUNT });
      assert.equal(calls.at(-1).body.params.name, name, name + ' dispatched under its provider name');
      seen.push(name);
      if (ELICITS_APPROVAL(name)) {
        assert.equal(result.status, 'approval_required', name);
        assert.deepEqual(result.choices.map((choice) => choice.value), ['ALLOW_ONCE', 'DENY_ONCE']);
      } else {
        assert.equal(result.provider, 'google_gmail', name);
        assert.equal(result.structuredContent.name, name);
      }
    }
    assert.deepEqual(seen.sort(), PROVIDER_NAMES);
    const pending = fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_approval_queue WHERE status='pending'").get().n;
    assert.equal(pending, PROVIDER_NAMES.filter(ELICITS_APPROVAL).length);
  } finally { fixture.sqlite.close(); }
});

test('all 30 tools report gmail_scope_missing as a grant failure before any provider call or approval', async () => {
  const fixture = await connectedFixture({ grantedScopes: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly'] });
  try {
    const fetcher = async () => { throw new Error('provider must not be called without the grant'); };
    for (const name of PROVIDER_NAMES) {
      const tool = { tool_name: 'agentsam_gmail_mcp_' + name, handler_key: name, handler_config: { provider: 'google_gmail', remote_tool: name } };
      await assert.rejects(executeGoogleGmailMcpTool(fixture.env, ACCOUNT, tool, {}, {}, OWNER, fetcher),
        (error) => error.code === 'gmail_scope_missing' && error.failureOrigin === 'grant'
          && error.missing_scopes.includes('https://www.googleapis.com/auth/gmail.settings.basic'), name);
    }
    assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_approval_queue').get().n, 0);
  } finally { fixture.sqlite.close(); }
});

// --- per-connection endpoint -----------------------------------------------------------------------------

const SELF_ENDPOINT = 'https://gmailmcp.googleapis.com/mcp/v1self';
const ENDPOINT_CATALOG = { default: ENDPOINT, unattended: SELF_ENDPOINT };

test('endpoint selection is per connection, comes from the plugin catalog, and defaults to the registry endpoint', async () => {
  const fixture = await connectedFixture();
  try {
    const tool = await syncedTool(fixture, 'search_threads');
    const run = async (owner) => {
      const { calls, fetcher } = recorder((body) => rpc(body.id, { content: [] }));
      await executeGoogleGmailMcpTool(fixture.env, ACCOUNT, tool, { query: 'x' }, {}, owner, fetcher);
      return calls[0].url;
    };
    const base = { ...OWNER, config: { mcp: { endpoints: ENDPOINT_CATALOG } } };
    assert.equal(await run(base), ENDPOINT);
    assert.equal(await run({ ...base, install_config: { mcp: { endpoint: 'default' } } }), ENDPOINT);
    assert.equal(await run({ ...base, install_config: { mcp: { endpoint: 'unattended' } } }), SELF_ENDPOINT);
    // Raw registry rows carry JSON strings rather than hydrated objects.
    assert.equal(await run({ ...OWNER, config_json: JSON.stringify({ mcp: { endpoints: ENDPOINT_CATALOG } }),
      install_config_json: JSON.stringify({ mcp: { endpoint: 'unattended' } }) }), SELF_ENDPOINT);
    await assert.rejects(run({ ...base, install_config: { mcp: { endpoint: 'nope' } } }), /google_gmail_mcp_endpoint_unknown:nope/);
    assert.equal(resolveGoogleGmailMcpEndpoint(OWNER, tool), ENDPOINT);
  } finally { fixture.sqlite.close(); }
});

test('an approval created on the unattended endpoint resumes on that same endpoint', async () => {
  const fixture = await connectedFixture();
  try {
    const tool = await syncedTool(fixture, 'send_message');
    const owner = { ...OWNER, config: { mcp: { endpoints: ENDPOINT_CATALOG } }, install_config: { mcp: { endpoint: 'unattended' } } };
    const gate = recorder((body) => rpc(body.id, approvalResult));
    const pending = await executeGoogleGmailMcpTool(fixture.env, ACCOUNT, tool, { account_email: EMAIL }, {}, owner, gate.fetcher);
    assert.equal(gate.calls[0].url, SELF_ENDPOINT);
    const metadata = JSON.parse(fixture.sqlite.prepare('SELECT metadata_json FROM agentsam_approval_queue WHERE id=?').get(pending.approval_id).metadata_json);
    const resume = recorder((body) => rpc(body.id, { content: [] }));
    await resumeGoogleGmailMcpApproval(fixture.env, ACCOUNT, metadata, 'approved', 'ALLOW_ONCE', resume.fetcher);
    assert.equal(resume.calls[0].url, SELF_ENDPOINT);
  } finally { fixture.sqlite.close(); }
});

// --- console events are asserted, not printed --------------------------------------------------------------

test('OAuth completion emits exactly the sync-skipped event for each grant shape, and console capture restores console', async () => {
  const before = console.warn;
  const full = await connectedFixture();        // asserts unexpected_google_request:* internally
  full.sqlite.close();
  const partial = await connectedFixture({ grantedScopes: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly'] });
  partial.sqlite.close();                       // asserts gmail_scope_missing internally
  assert.equal(console.warn, before);
  const { logs } = await captureConsole(async () => { console.warn('probe', 1); });
  assert.deepEqual(logs, [{ level: 'warn', args: ['probe', 1] }]);
});
