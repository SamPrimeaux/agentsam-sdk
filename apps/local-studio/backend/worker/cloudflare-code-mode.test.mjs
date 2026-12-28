import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudflareProvider, buildApiUrl, callCloudflareMcpTool, createAgentSamMcpConnectors, resolveCloudflareCodeModeConnection, searchCloudflareApi } from './cloudflare-code-mode.js';
import { createCloudflarePluginOAuthStore } from './cloudflare-plugin-oauth.js';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';
import { ensurePluginOAuthInstallation, savePluginOAuthGrant } from './plugin-oauth-store.js';

class FakeMcpConnector {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}

const plugin = {
  id: 'plugin-github',
  plugin_key: 'github',
  display_name: 'GitHub',
  installation_id: 'install-github-1',
  installation_key: 'primary',
  is_enabled: 1,
  setup_status: 'connected',
  health_status: 'healthy',
};

const readTool = {
  plugin_key: 'github',
  tool_key: 'github.search_repositories',
  tool_name: 'search_repositories',
  display_name: 'Search repositories',
  description: 'Search repositories without changing them.',
  dispatch_target: 'mcp',
  connector_access_class: 'read',
  risk_level: 'low',
  requires_approval: 0,
  requires_confirmation: 0,
  is_active: 1,
  input_schema: { type: 'object', properties: { query: { type: 'string' } } },
};

test('Code Mode exposes only connected read-only AgentSam MCP tools and records nested calls', async () => {
  const dispatched = [];
  const receipts = [];
  const connectors = await createAgentSamMcpConnectors({
    env: { DB: {} },
    executionContext: { waitUntil() {}, passThroughOnException() {} },
    McpConnector: FakeMcpConnector,
    plugins: [
      plugin,
      { ...plugin, plugin_key: 'drive', installation_id: 'install-drive', setup_status: 'configured' },
    ],
    tools: [
      readTool,
      { ...readTool, tool_key: 'github.delete_repository', connector_access_class: 'write', risk_level: 'high' },
      { ...readTool, tool_key: 'github.create_issue', connector_access_class: 'write', risk_level: 'medium' },
      { ...readTool, plugin_key: 'drive', tool_key: 'drive.search', connector_access_class: 'read' },
    ],
    context: { accountId: 'acct_1', agentRunId: 'run_1', conversationId: 'chat_1' },
    dispatch: async (call) => { dispatched.push(call); return { repositories: [{ name: 'agentsam-sdk' }] }; },
    recordCall: async (receipt) => receipts.push(receipt),
  });

  assert.equal(connectors.length, 1);
  assert.match(connectors[0].name(), /^mcp_github_primary_[a-z0-9]+$/);
  const connection = connectors[0].connection;
  assert.deepEqual(connection.tools.map((tool) => tool.name), ['github.search_repositories']);
  assert.deepEqual((await connection.client.listTools()).tools.map((tool) => tool.name), ['github.search_repositories']);
  const result = await connection.client.callTool({ name: 'github.search_repositories', arguments: { query: 'agentsam' } });
  assert.deepEqual(result.structuredContent, { repositories: [{ name: 'agentsam-sdk' }] });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].context.pluginInstallationId, 'install-github-1');
  assert.equal(dispatched[0].context.sourceClient, 'cloudflare-code-mode');
  assert.equal(receipts[0].status, 'success');
});

test('Code Mode records nested MCP failures without exposing write tools', async () => {
  const receipts = [];
  const connectors = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins: [plugin],
    tools: [readTool],
    dispatch: async () => { throw Object.assign(new Error('provider failed'), { code: 'provider_unavailable' }); },
    recordCall: async (receipt) => receipts.push(receipt),
  });
  await assert.rejects(
    connectors[0].connection.client.callTool({ name: readTool.tool_key, arguments: {} }),
    /provider failed/,
  );
  assert.equal(receipts[0].status, 'error');
});


test('MCP connector namespaces remain distinct for repeated plugin installations', async () => {
  const plugins = [
    plugin,
    { ...plugin, id: 'plugin-github-2', installation_id: 'install-github-2' },
  ];
  const connectors = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins,
    tools: [readTool],
    dispatch: async () => ({ ok: true }),
  });
  const repeated = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins,
    tools: [readTool],
    dispatch: async () => ({ ok: true }),
  });
  assert.equal(connectors.length, 2);
  assert.notEqual(connectors[0].name(), connectors[1].name());
  assert.deepEqual(connectors.map((connector) => connector.name()), repeated.map((connector) => connector.name()));
});

test('MCP connector tool-name collisions receive stable unique Code Mode identifiers', async () => {
  const connectors = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins: [plugin],
    tools: [
      { ...readTool, tool_key: 'github.foo-bar' },
      { ...readTool, tool_key: 'github.foo_bar' },
    ],
    dispatch: async () => ({ ok: true }),
  });
  const connector = connectors[0];
  const left = connector.toolName({ name: 'github.foo-bar' });
  const right = connector.toolName({ name: 'github.foo_bar' });
  assert.notEqual(left, right);
  assert.match(left, /^github_foo_bar_[a-z0-9]+$/);
  assert.match(right, /^github_foo_bar_[a-z0-9]+$/);
});

const OWNER='au_customer';
const A='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const C='cccccccccccccccccccccccccccccccc';
const SCOPES=['offline_access','workers-scripts.read','analytics.read'];

async function fixture(t) {
  const f=createPluginOAuthTestFixture({ providers:[{
    id:'plg_cloudflare',pluginKey:'cloudflare',provider:'cloudflare',
    connectUrl:'/api/connections/cloudflare/start',defaults:['offline_access'],
    available:SCOPES,required:[],
  }] });
  t.after(()=>f.sqlite.close());
  async function add(owner, providerAccountId, token) {
    const {plugin,installation}=await ensurePluginOAuthInstallation(f.env,{
      accountId:owner,pluginKey:'cloudflare',providerKey:'cloudflare',
      instanceKey:providerAccountId,providerAccountId,
    });
    const expiresAt=Math.floor(Date.now()/1000)+3600;
    await savePluginOAuthGrant(f.env,{
      accountId:owner,pluginId:plugin.id,installationId:installation.id,
      grantKind:'provider',providerKey:'cloudflare',providerAccountId,
      clientId:f.env.CLOUDFLARE_OAUTH_CLIENT_ID,
      credentials:{access_token:token,refresh_token:'test-refresh',expires_at:expiresAt},
      scopes:SCOPES,expiresAt,
    });
    return installation;
  }
  return {...f,add};
}

test('Code Mode resolves selected account through canonical grant on raw Worker env',async t=>{
  const f=await fixture(t);
  await f.add(OWNER,A,'test-a');
  await f.add(OWNER,B,'test-b');
  await f.add('au_other_customer',C,'test-c');
  f.env.CLOUDFLARE_API_TOKEN='platform-token-must-not-be-used';
  assert.equal(f.env.pluginOAuthStore,undefined);
  const neverFetch=()=>assert.fail('fresh grants require no network refresh');
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,OWNER,{fetchImpl:neverFetch}),
    {code:'cloudflare_account_selection_required'});
  const selected=await resolveCloudflareCodeModeConnection(f.env,OWNER,{accountId:B,fetchImpl:neverFetch});
  assert.deepEqual(selected,{accountId:B,accessToken:'test-b'});
  const canonical=await createCloudflarePluginOAuthStore(f.env).resolveAccessToken(OWNER,{connectionId:B});
  assert.deepEqual(canonical.grantedScopes,SCOPES);
  assert.ok(!f.log.some(entry=>entry.sql.includes('user_oauth_tokens')));
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,OWNER,{accountId:C}),
    {code:'cloudflare_account_not_found'});
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,'au_no_grant',{}),
    {code:'cloudflare_connection_missing'});
});

test('explicit malformed account selector never falls back to another grant',async t=>{
  const f=await fixture(t);
  await f.add(OWNER,A,'test-a');
  const store=createCloudflarePluginOAuthStore(f.env);
  await assert.rejects(store.resolveAccessToken(OWNER,{connectionId:'not-an-account'}),
    {code:'cloudflare_account_identifier_required'});
  assert.equal(await store.loadConnection(OWNER,{connectionId:'not-an-account'}),null);
});

test('disabled installation cannot execute even with unexpired token',async t=>{
  const f=await fixture(t);
  const installation=await f.add(OWNER,A,'test-a');
  const store=createCloudflarePluginOAuthStore(f.env);
  f.sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id=?")
    .run(installation.id);
  await assert.rejects(store.resolveAccessToken(OWNER,{connectionId:A}),
    {code:'cloudflare_connection_disabled'});
  await assert.rejects(resolveCloudflareCodeModeConnection(f.env,OWNER,{accountId:A}),
    {code:'cloudflare_connection_disabled'});
});

const OPENAPI_FIXTURE = {
  paths: {
    '/accounts/{account_id}/workers/scripts': {
      get: { operationId: 'list-workers-scripts', summary: 'List Workers scripts', tags: ['Workers'] },
      post: { operationId: 'create-workers-script', summary: 'Create Workers script', tags: ['Workers'] },
    },
    '/accounts/{account_id}/d1/database': {
      get: { operationId: 'list-d1-databases', summary: 'List D1 databases', tags: ['D1'] },
      delete: { operationId: 'delete-d1-database', summary: 'Delete D1 database', tags: ['D1'] },
    },
  },
};
const specFetch = async () => ({ ok: true, status: 200, json: async () => OPENAPI_FIXTURE });

test('discovery exposes only operations permitted by the shared grant access class', async () => {
  const readOnly = await searchCloudflareApi('workers scripts d1', {
    fetchImpl: specFetch, grantedScopes: ['workers-scripts.read', 'd1.read'], accountId: 'a'.repeat(32),
  });
  assert.deepEqual(readOnly.results.map((row) => row.method), ['GET', 'GET']);
  assert.ok(readOnly.results.every((row) => row.access === 'read' && row.permitted === true));
  assert.equal(readOnly.grant.write_operations_permitted, false);
  assert.equal(readOnly.grant.granted_scope_count, 2);

  const noGrant = await searchCloudflareApi('workers scripts', { fetchImpl: specFetch });
  assert.deepEqual(noGrant.results.map((row) => row.method), ['GET']);
  assert.equal(noGrant.grant, null);

  const writable = await searchCloudflareApi('workers scripts', {
    fetchImpl: specFetch, grantedScopes: ['workers-scripts.read', 'workers-scripts.write'],
  });
  assert.deepEqual(writable.results.map((row) => row.method).sort(), ['GET', 'POST']);
  assert.equal(writable.grant.write_operations_permitted, true);
});

test('docs handler executes the read-only MCP docs tool', async () => {
  const calls = [];
  const result = await callCloudflareMcpTool('docs', { query: 'workers' }, {
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true, status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ result: { content: [{ type: 'text', text: 'docs result' }] } }),
      };
    },
  });
  assert.equal(calls[0].url, 'https://mcp.cloudflare.com/mcp');
  assert.equal(calls[0].body.params.name, 'docs');
  assert.equal(result.content[0].text, 'docs result');
});

test('selected Cloudflare account binds explicit account routes and rejects API path escapes', () => {
  assert.equal(buildApiUrl({path:'/accounts/{account_id}/workers/scripts'}, A).pathname, '/client/v4/accounts/'+A+'/workers/scripts');
  assert.throws(() => buildApiUrl({path:'/accounts/'+B+'/workers/scripts'}, A), /cloudflare_account_scope_mismatch/);
  assert.throws(() => buildApiUrl({path:'/../../other'}, A), /cloudflare_api_relative_path_required/);
  assert.equal(buildApiUrl({path:'/zones'}, A).pathname, '/client/v4/zones');
});

test('Cloudflare Code Mode read authority cannot execute a write without action approval', async () => {
  const calls=[];
  const fetchImpl=async(url,opts)=>{calls.push(opts.method);return Response.json({success:true,result:{id:'fixture'}});};
  const connection={accountId:'abc',accessToken:'fixture'};
  const read=cloudflareProvider(connection,{fetchImpl}).tools.request.execute;
  assert.equal((await read({path:'/accounts/abc/workers/scripts'})).ok,true);
  await assert.rejects(()=>read({method:'POST',path:'/accounts/abc/workers/scripts'}),/write_requires_action_approval/);
  assert.deepEqual(calls,['GET']);
  const approved=cloudflareProvider(connection,{fetchImpl,allowWrites:true}).tools.request.execute;
  assert.equal((await approved({method:'POST',path:'/accounts/abc/workers/scripts'})).ok,true);
  assert.deepEqual(calls,['GET','POST']);
});
