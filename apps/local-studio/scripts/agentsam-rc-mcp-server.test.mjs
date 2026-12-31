import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleAgentSamRcMcpServer, ensureAgentSamRcMcpDefinition, resolveStudioMcpRoutePaths } from '../backend/worker/agentsam-rc-mcp-server.js';
import { createLocalStudioPluginRuntime } from '../backend/worker/plugin-registry.js';
import { resolveManifestRouteNamespace } from '../backend/worker/manifest-route-namespace.js';
import { mintStudioCredential } from '../backend/worker/agentsam-credentials-mint.js';
import { migrationEngine } from './migration-plan.mjs';
import { resolveAuthorizedTerminalTool } from '../backend/worker/terminal-tool-authorization.js';

const ORIGIN = 'https://studio.customer.example';
const APP_MANIFEST = JSON.parse(readFileSync(new URL('../agentsam.app.json', import.meta.url), 'utf8'));
const MCP_ROUTES = resolveManifestRouteNamespace(APP_MANIFEST, 'mcp');
const ROUTES = resolveStudioMcpRoutePaths(MCP_ROUTES);
const MCP_PLUGIN_KEY = APP_MANIFEST.integrations?.mcp?.plugin_key;
const A = 'au_alpha';
const B = 'au_bravo';
const callbackUrl = ORIGIN + '/api/plugins/oauth/callback';
const DEFAULT_READ_SCOPES = ['terminal.read'];
const WRITE_SCOPE = 'terminal.manage';

const handlers = {
  'test.echo': async ({ args, context }) => ({ echo: args.message, account_id: context.accountId }),
  'test.write': async ({ args, context }) => ({ written: args.value, account_id: context.accountId }),
  'test.alpha': async ({ args, context }) => ({ owner: 'alpha', value: args.value, account_id: context.accountId }),
  'test.bravo': async ({ args, context }) => ({ owner: 'bravo', value: args.value, account_id: context.accountId }),
};

function fixture({ withRcPlugin = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '0001_agentsam_plugin_runtime.sql',
    '0022_agentsam_plugin_registry.sql',
    '0023_agentsam_plugin_install_health.sql',
    '20261202_plugin_built_in_and_categories.sql',
  ]) {
    sqlite.exec(readFileSync(new URL('../../../migrations/d1/' + file, import.meta.url), 'utf8'));
  }
  sqlite.exec(readFileSync(new URL('../backend/migrations/1348_agentsam_public_plugin_oauth.sql', import.meta.url), 'utf8'));
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,display_name TEXT);
    CREATE TABLE agentsam_api_credentials(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,credential_hash TEXT NOT NULL UNIQUE,prefix TEXT NOT NULL,label TEXT NOT NULL,
      authority_type TEXT NOT NULL DEFAULT 'service',client_type TEXT NOT NULL DEFAULT 'ci',subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,scopes_json TEXT NOT NULL DEFAULT '[]',max_files INTEGER,max_embed_chars INTEGER,
      allowed_embedding_profiles_json TEXT,created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),expires_at_unix INTEGER,
      revoked_at_unix INTEGER,last_used_at_unix INTEGER,minted_by TEXT,rotated_from TEXT
    );
    INSERT INTO accounts(id,email,display_name) VALUES
      ('${A}','alpha@example.test','Alpha'),('${B}','bravo@example.test','Bravo');
    CREATE TABLE agentsam_account_policy(
      account_id TEXT PRIMARY KEY,approval_mode TEXT NOT NULL DEFAULT 'ask',mcp_enabled INTEGER NOT NULL DEFAULT 1,
      network_enabled INTEGER NOT NULL DEFAULT 1,max_tool_risk TEXT NOT NULL DEFAULT 'medium',
      require_tool_allowlist INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO agentsam_account_policy(account_id,approval_mode,mcp_enabled,network_enabled,max_tool_risk,require_tool_allowlist)
      VALUES ('${A}','auto',1,1,'medium',1),('${B}','auto',1,1,'medium',1);
    CREATE TABLE agentsam_mcp_allowlist(
      id TEXT PRIMARY KEY,user_id TEXT NOT NULL,workspace_id TEXT NOT NULL DEFAULT '',tool_key TEXT NOT NULL,
      agentsam_tools_id TEXT,notes TEXT,is_allowed INTEGER NOT NULL DEFAULT 1,requires_approval INTEGER NOT NULL DEFAULT 0,
      preference TEXT NOT NULL DEFAULT 'allow',granted_by TEXT,max_calls_per_day INTEGER,agent_id TEXT,risk_level_override TEXT,
      UNIQUE(user_id,workspace_id,tool_key)
    );
    CREATE TABLE projects(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT,client_name TEXT,project_type TEXT,status TEXT,
      tech_stack TEXT,design_system_version TEXT,launch_date TEXT,priority INTEGER,created_at TEXT,updated_at TEXT,account_id TEXT
    );
    CREATE TABLE agentsam_agent_run(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,source_client TEXT,surface TEXT,model_key TEXT,
      created_at_unix INTEGER,started_at_unix INTEGER,completed_at_unix INTEGER,latency_ms INTEGER,
      model_call_count INTEGER,tool_call_count INTEGER,input_tokens INTEGER,output_tokens INTEGER,cost_usd REAL,error_code TEXT
    );
    CREATE TABLE agentsam_workflows(
      id TEXT PRIMARY KEY,workflow_key TEXT NOT NULL,revision INTEGER,scope_type TEXT,account_id TEXT,display_name TEXT,description TEXT,
      entry_node_key TEXT,lifecycle TEXT,input_schema_json TEXT,output_schema_json TEXT,created_at INTEGER,updated_at INTEGER,project_id TEXT
    );
    CREATE TABLE agentsam_workflow_nodes(
      id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,node_key TEXT NOT NULL,node_kind TEXT NOT NULL,title TEXT NOT NULL,
      description TEXT,resolution_mode TEXT,capability_key TEXT,pinned_tool_id TEXT,timeout_ms INTEGER,config_json TEXT DEFAULT '{}',
      input_schema_json TEXT DEFAULT '{}',output_schema_json TEXT DEFAULT '{}',retry_policy_json TEXT DEFAULT '{}',ui_json TEXT DEFAULT '{}',
      created_at INTEGER,updated_at INTEGER
    );
    CREATE TABLE agentsam_workflow_edges(
      id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,from_node_key TEXT NOT NULL,to_node_key TEXT NOT NULL,
      condition_type TEXT,priority INTEGER,is_fallback INTEGER,created_at INTEGER,updated_at INTEGER
    );
    CREATE TABLE agentsam_workflow_runs(
      id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,account_id TEXT NOT NULL,trigger_kind TEXT,status TEXT,waiting_reason TEXT,
      input_json TEXT DEFAULT '{}',output_json TEXT DEFAULT '{}',error_json TEXT DEFAULT '{}',created_at INTEGER,
      started_at INTEGER,completed_at INTEGER,project_id TEXT
    );
    CREATE TABLE terminal_instances(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,name TEXT,provider TEXT,substrate TEXT,provider_product TEXT,lifecycle TEXT,
      hostname TEXT,platform TEXT,arch TEXT,hw_model TEXT,status TEXT,expires_at INTEGER,last_seen_at INTEGER,created_at INTEGER,updated_at INTEGER
    );
    CREATE TABLE terminal_connections(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,instance_id TEXT NOT NULL,name TEXT,runtime_adapter TEXT,transport TEXT,
      auth_mode TEXT,is_default INTEGER,is_active INTEGER,priority INTEGER,health_status TEXT,health_checked_at INTEGER
    );
    CREATE TABLE agentsam_approval_queue(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,approval_type TEXT,risk_level TEXT,status TEXT,action_summary TEXT,
      workflow_key TEXT,tool_name TEXT,tool_key TEXT,capability_key TEXT,workflow_run_id TEXT,created_at INTEGER,expires_at INTEGER
    );
    CREATE TABLE agentsam_tool_policy(
      tool_id TEXT PRIMARY KEY,risk_level TEXT NOT NULL DEFAULT 'low',requires_approval INTEGER NOT NULL DEFAULT 0,
      requires_confirmation INTEGER NOT NULL DEFAULT 0,dispatch_target TEXT NOT NULL DEFAULT 'internal',
      oauth_visible INTEGER NOT NULL DEFAULT 0,sort_priority INTEGER NOT NULL DEFAULT 50,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      connector_visible INTEGER NOT NULL DEFAULT 0,connector_priority INTEGER,
      connector_access_class TEXT NOT NULL DEFAULT 'read',max_calls_per_session INTEGER
    );
  `);
  sqlite.exec(readFileSync(new URL('../backend/migrations/1409_studio_mcp_capabilities.sql', import.meta.url), 'utf8'));
  if (withRcPlugin) {
    sqlite.exec(readFileSync(new URL('../backend/migrations/1430_agentsam_remote_control_registry.sql', import.meta.url), 'utf8'));
    const rcPluginId = sqlite.prepare('SELECT id FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY).id;
    const addInstallation = sqlite.prepare(`INSERT INTO agentsam_plugin_installations
      (account_id,plugin_id,instance_key,enabled,setup_status,config_json)
      VALUES (?,?,'catalog-v1',1,'unconfigured','{}')`);
    addInstallation.run(A, rcPluginId);
    addInstallation.run(B, rcPluginId);
  }

  const capabilityRows = [
    ['platform.audit', 'platform', 'audit', 'Read audit summaries.', 0],
    ['agent.read', 'agent', 'read', 'Read agent activity.', 0],
    ['workflow.read', 'workflow', 'read', 'Read account-owned workflows.', 0],
    ['work.project.read', 'work.project', 'read', 'Read account-owned projects.', 0],
    ['terminal.read', 'terminal', 'read', 'Read execution job status and retained terminal output.', 0],
    ['terminal.execute', 'terminal', 'execute', 'Execute a command on an account-selected runtime connection.', 1],
    ['terminal.manage', 'terminal', 'manage', 'Manage paired devices and runtime connection lifecycle.', 1],
    ['file.read', 'file', 'read', 'Read files through the registered machine runtime.', 0],
    ['file.write', 'file', 'write', 'Write files through the registered machine runtime.', 1],
    ['cloudflare.read', 'cloudflare', 'read', 'Read connected Cloudflare resources.', 0],
  ];
  const insertCapability = sqlite.prepare(`
    INSERT OR IGNORE INTO agentsam_capabilities(capability_key,domain,verb,description,is_mutating)
    VALUES (?,?,?,?,?)
  `);
  for (const row of capabilityRows) insertCapability.run(...row);

  const insertTool = sqlite.prepare(`
    INSERT INTO agentsam_tools(
      id,tool_name,display_name,tool_category,handler_type,description,input_schema,handler_config,intent_tags,
      risk_level,requires_approval,requires_confirmation,is_active,is_degraded,sort_priority,is_global,tool_key,
      capability_key,handler_key,task_type,domain,capability_tier,oauth_visible,dispatch_target,connector_visible,
      connector_priority,connector_access_class,account_id,plugin_key,plugin_id,updated_at_unix
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const addTool = ({ id, name, key, handler, capability, accountId = null, oauthVisible = 1, access = 'read',
    risk = 'low', requiresApproval = 0, active = 1, degraded = 0, schema = null, pluginKey = MCP_PLUGIN_KEY }) => {
    insertTool.run(
      id, name, key.split('.').at(-1), 'test', 'integrations', `Test tool ${key}`,
      JSON.stringify(schema || { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false }),
      JSON.stringify({ mcp_annotations: { readOnlyHint: access === 'read', idempotentHint: access === 'read' } }),
      '[]', risk, requiresApproval, 0, active, degraded, 10, 1, key, capability, handler, 'tool_use',
      capability.split('.')[0], 'common', oauthVisible, 'native', 0, 10, access, accountId, pluginKey, null, Math.floor(Date.now() / 1000),
    );
    sqlite.prepare(`INSERT INTO agentsam_tool_capabilities(tool_id,capability_key,requirement_type,is_primary)
      VALUES (?,?,'required',1)`).run(id, capability);
    sqlite.prepare(`INSERT INTO agentsam_tool_policy(
      tool_id,risk_level,requires_approval,requires_confirmation,dispatch_target,oauth_visible,connector_access_class
    ) VALUES (?,?,?,0,'internal',?,?)`).run(id, risk, requiresApproval, oauthVisible, access);
  };
  addTool({ id: 'ast_echo', name: 'test_echo', key: 'agentsam.test.echo', handler: 'test.echo', capability: 'terminal.read',
    schema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'], additionalProperties: false } });
  addTool({ id: 'ast_write', name: 'test_write', key: 'agentsam.test.write', handler: 'test.write', capability: WRITE_SCOPE,
    access: 'write', risk: 'medium', requiresApproval: 1, accountId: A,
    schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false } });
  addTool({ id: 'ast_alpha', name: 'test_alpha', key: 'agentsam.test.alpha', handler: 'test.alpha', capability: 'terminal.read', accountId: A });
  addTool({ id: 'ast_bravo', name: 'test_bravo', key: 'agentsam.test.bravo', handler: 'test.bravo', capability: 'terminal.read', accountId: B });
  addTool({ id: 'ast_cloudflare_read', name: 'cloudflare_read', key: 'cloudflare.read', handler: 'cloudflare.read', capability: 'cloudflare.read', accountId: A, pluginKey: 'cloudflare' });
  addTool({ id: 'ast_unowned_global', name: 'global_internal', key: 'agentsam.core.internal', handler: 'test.echo', capability: 'terminal.read', pluginKey: null });
  addTool({ id: 'ast_hidden', name: 'test_hidden', key: 'agentsam.test.hidden', handler: 'test.echo', capability: 'terminal.read', accountId: A, oauthVisible: 0 });
  addTool({ id: 'ast_degraded', name: 'test_degraded', key: 'agentsam.test.degraded', handler: 'test.echo', capability: 'terminal.read', accountId: A, degraded: 1 });
  addTool({ id: 'ast_inactive', name: 'test_inactive', key: 'agentsam.test.inactive', handler: 'test.echo', capability: 'terminal.read', accountId: A, active: 0 });
  addTool({ id: 'ast_terminal_local', name: 'agentsam_terminal_local', key: 'agentsam_terminal_local', handler: 'terminal_local', capability: 'terminal.execute', access: 'write', risk: 'high' });
  addTool({ id: 'ast_terminal_remote', name: 'agentsam_terminal_remote', key: 'agentsam_terminal_remote', handler: 'terminal_remote', capability: 'terminal.execute', access: 'write', risk: 'high' });
  addTool({ id: 'ast_terminal_sandbox', name: 'agentsam_terminal_sandbox', key: 'agentsam_terminal_sandbox', handler: 'terminal_sandbox', capability: 'terminal.execute', access: 'write', risk: 'high' });
  addTool({ id: 'ast_rc_fs_list', name: 'rc_fs_list', key: 'agentsam.rc.fs.list', handler: 'filesystem.list', capability: 'file.read', access: 'read' });
  addTool({ id: 'ast_rc_fs_read', name: 'rc_fs_read', key: 'agentsam.rc.fs.read', handler: 'filesystem.read', capability: 'file.read', access: 'read' });
  addTool({ id: 'ast_rc_fs_write', name: 'rc_fs_write', key: 'agentsam.rc.fs.write', handler: 'filesystem.write', capability: 'file.write', access: 'write', risk: 'high', requiresApproval: 1 });
  addTool({ id: 'ast_rc_fs_edit', name: 'rc_fs_edit', key: 'agentsam.rc.fs.edit', handler: 'filesystem.patch', capability: 'file.write', access: 'write', risk: 'high', requiresApproval: 1 });
  addTool({ id: 'ast_rc_fs_mkdir', name: 'rc_fs_mkdir', key: 'agentsam.rc.fs.mkdir', handler: 'filesystem.mkdir', capability: 'file.write', access: 'write', risk: 'high', requiresApproval: 1 });
  addTool({ id: 'ast_rc_fs_move', name: 'rc_fs_move', key: 'agentsam.rc.fs.move', handler: 'filesystem.rename', capability: 'file.write', access: 'write', risk: 'high', requiresApproval: 1 });
  addTool({ id: 'ast_rc_terminal_alias', name: 'rc_terminal_alias', key: 'agentsam.rc.terminal.run.alias', handler: 'terminal.execute', capability: 'terminal.execute', access: 'write', risk: 'high', requiresApproval: 1 });
  addTool({ id: 'ast_terminal_output', name: 'agentsam_terminal_output_get', key: 'agentsam_terminal_output_get', handler: 'terminal.output.get', capability: 'terminal.read', oauthVisible: 0 });

  if (withRcPlugin) {
    const rcPluginId = sqlite.prepare('SELECT id FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY).id;
    sqlite.prepare('UPDATE agentsam_tools SET plugin_id=? WHERE plugin_key=?').run(rcPluginId, MCP_PLUGIN_KEY);
  }

  // OAuth scope consent is the only plugin-level grant; no tool allowlist fixtures.

  sqlite.exec(`CREATE VIEW v_agentsam_tools_runtime AS
    SELECT tools.*,
      COALESCE((SELECT json_group_array(json_object(
        'capability_key',mapping.capability_key,'requirement_type',mapping.requirement_type,'is_primary',mapping.is_primary
      )) FROM agentsam_tool_capabilities mapping WHERE mapping.tool_id=tools.id),'[]') AS capabilities_json
    FROM agentsam_tools tools;`);

  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let params = [];
      const bound = {
        bind(...values) { params = values; return bound; },
        first() { return statement.get(...params) || null; },
        all() { return { results: statement.all(...params) }; },
        run() { const result = statement.run(...params); return { success: true, meta: { changes: result.changes } }; },
      };
      return bound;
    },
    async batch(statements) {
      const output = [];
      sqlite.exec('BEGIN');
      try {
        for (const statement of statements) output.push(statement.run());
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
      return output;
    },
  };
  return { sqlite, env: { DB, VAULT_MASTER_KEY: 'v1.' + Buffer.alloc(32, 9).toString('base64') } };
}

const ctxFor = (user = A, extra = {}) => ({
  routes: MCP_ROUTES,
  loginPath: '/auth/login',
  sessionUser: async () => user,
  sessionAccount: async () => user,
  handlers,
  ...extra,
});

const networkTo = (env, ctx) => async (url, init = {}) => {
  const response = await handleAgentSamRcMcpServer(new Request(url, init), env, ctx);
  return response || new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
};
const rpc = (env, ctx, token, method, params, id = 1) => networkTo(env, ctx)(ORIGIN + ROUTES.endpoint, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
  body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
});

function allowForm(query, selectedScopes = DEFAULT_READ_SCOPES) {
  const form = new URLSearchParams(query);
  const requested = form.get('scope') || DEFAULT_READ_SCOPES.join(' ');
  form.delete('scope');
  form.set('decision', 'allow');
  form.set('requested_scopes', requested);
  for (const scope of selectedScopes) if (requested.split(/\s+/).includes(scope)) form.append('scope', scope);
  return form;
}

async function authorizeAndExchange(env, ctx, { verifierSeed = 'v'.repeat(50), scopes = DEFAULT_READ_SCOPES } = {}) {
  const net = networkTo(env, ctx);
  const registration = await net(ORIGIN + ROUTES.register, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'MCP test client', redirect_uris: ['https://client.example/cb'] }),
  });
  assert.equal(registration.status, 201);
  const { client_id } = await registration.json();
  const challenge = createHash('sha256').update(verifierSeed).digest('base64url');
  const query = new URLSearchParams({
    response_type: 'code', client_id, redirect_uri: 'https://client.example/cb',
    code_challenge: challenge, code_challenge_method: 'S256', state: 'st1',
    resource: ORIGIN + ROUTES.endpoint, scope: scopes.join(' '),
  });
  return { net, client_id, challenge, query, verifier: verifierSeed };
}

async function exchangeAuthorizationCode(net, clientId, code, verifier) {
  return net(ORIGIN + ROUTES.token, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId,
      redirect_uri: 'https://client.example/cb', code_verifier: verifier }),
  });
}

test('the Local Studio manifest owns the Remote Control identity and nested MCP routes', () => {
  assert.equal(MCP_PLUGIN_KEY, 'agentsam-rc');
  assert.equal(MCP_ROUTES.endpoint, '/mcp');
  assert.equal(MCP_ROUTES.oauth.authorize, '/oauth/mcp/authorize');
  assert.equal(MCP_ROUTES.oauth.legacy.register, '/mcp-oauth/register');
  assert.equal(ROUTES.authorize, '/oauth/mcp/authorize');
  assert.equal(ROUTES.protectedResourceMetadata, '/.well-known/oauth-protected-resource/mcp');
});

test('the studio publishes standard OAuth and protected-resource discovery metadata', async () => {
  const { env } = fixture();
  const net = networkTo(env, ctxFor());
  const protectedMetadata = await (await net(ORIGIN + ROUTES.protectedResourceMetadata)).json();
  assert.equal(protectedMetadata.resource, ORIGIN + ROUTES.endpoint);
  assert.deepEqual(protectedMetadata.authorization_servers, [ORIGIN]);
  assert.ok(protectedMetadata.scopes_supported.includes('terminal.read'));
  assert.ok(protectedMetadata.scopes_supported.includes(WRITE_SCOPE));
  assert.ok(protectedMetadata.default_scopes.includes('terminal.read'));
  assert.equal(protectedMetadata.default_scopes.includes(WRITE_SCOPE), false);
  assert.equal(protectedMetadata.scopes_supported.includes('cloudflare.read'), false, 'provider scopes must stay with their own plugin');
  assert.equal(protectedMetadata.scopes_supported.includes('cloudflare.read'), false, 'provider scopes must stay with their own plugin');
  const authorizationMetadata = await (await net(ORIGIN + ROUTES.authorizationServerMetadata)).json();
  assert.equal(authorizationMetadata.issuer, ORIGIN);
  assert.deepEqual(authorizationMetadata.code_challenge_methods_supported, ['S256']);
  assert.equal(authorizationMetadata.registration_endpoint, ORIGIN + ROUTES.register);
  assert.equal(authorizationMetadata.authorization_endpoint, ORIGIN + ROUTES.authorize);
  assert.equal(authorizationMetadata.token_endpoint, ORIGIN + ROUTES.token);
  assert.ok(authorizationMetadata.scopes_supported.includes(WRITE_SCOPE));
  const unauthorized = await rpc(env, ctxFor(), null, 'tools/list', {});
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
});

test('OAuth consent exposes only capabilities required by tools authorized for the account', async () => {
  const { env } = fixture();
  const { net, query } = await authorizeAndExchange(env, ctxFor(A), {
    scopes: ['terminal.read', WRITE_SCOPE, 'terminal.execute'],
  });
  const response = await net(ORIGIN + ROUTES.authorize + '?' + query);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /terminal.read/);
  assert.match(html, /terminal.manage/);
  assert.doesNotMatch(html, /terminal.execute/);
  assert.doesNotMatch(html, /cloudflare.read/);
});

test('OAuth registration, account consent, PKCE, credential storage and revocation work end to end', async () => {
  const { sqlite, env } = fixture();
  const ctx = ctxFor(A);
  sqlite.prepare(`UPDATE agentsam_plugin_installations SET enabled=0,setup_status='unconfigured' WHERE account_id=?`).run(A);
  const { net, client_id, query, verifier } = await authorizeAndExchange(env, ctx);

  const consent = await net(ORIGIN + ROUTES.authorize + '?' + query);
  assert.equal(consent.status, 200);
  const consentHtml = await consent.text();
  assert.match(consentHtml, /MCP test client wants to connect to AgentSam Remote Control/);
  assert.doesNotMatch(consentHtml, /to AgentSam\?/);
  const loggedOut = await handleAgentSamRcMcpServer(new Request(ORIGIN + ROUTES.authorize + '?' + query), env, {
    ...ctx, sessionUser: async () => null, sessionAccount: async () => null,
  });
  assert.equal(loggedOut.status, 302);
  assert.match(loggedOut.headers.get('location'), /auth\/login/);

  const evil = new URLSearchParams(query);
  evil.set('redirect_uri', 'https://evil.example/cb');
  assert.equal((await net(ORIGIN + ROUTES.authorize + '?' + evil)).status, 400);
  const plain = new URLSearchParams(query);
  plain.set('code_challenge_method', 'plain');
  assert.match((await net(ORIGIN + ROUTES.authorize + '?' + plain)).headers.get('location'), /error=invalid_request/);

  const form = allowForm(query);
  const csrf = await net(ORIGIN + ROUTES.authorize, {
    method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, body: form,
  });
  assert.equal(csrf.status, 403);
  const denied = new URLSearchParams(query);
  denied.set('decision', 'deny');
  const deny = await net(ORIGIN + ROUTES.authorize, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: denied,
  });
  assert.match(deny.headers.get('location'), /error=access_denied/);

  const allow = await net(ORIGIN + ROUTES.authorize, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: form,
  });
  const callback = new URL(allow.headers.get('location'));
  assert.equal(callback.origin + callback.pathname, 'https://client.example/cb');
  assert.equal(callback.searchParams.get('state'), 'st1');
  assert.equal(callback.searchParams.get('iss'), ORIGIN);
  const code = callback.searchParams.get('code');
  assert.equal((await exchangeAuthorizationCode(net, client_id, code, 'w'.repeat(50))).status, 400);
  assert.equal((await exchangeAuthorizationCode(net, client_id, code, verifier)).status, 400); // wrong verifier burns code

  const fresh = await net(ORIGIN + ROUTES.authorize, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: form,
  });
  const freshCode = new URL(fresh.headers.get('location')).searchParams.get('code');
  const tokenResponse = await exchangeAuthorizationCode(net, client_id, freshCode, verifier);
  const grant = await tokenResponse.json();
  assert.equal(tokenResponse.status, 200);
  const installAfterConsent = sqlite.prepare(`SELECT enabled,setup_status FROM agentsam_plugin_installations WHERE account_id=?`).get(A);
  assert.deepEqual({ ...installAfterConsent }, { enabled: 1, setup_status: 'connected' });
  assert.match(grant.access_token, /^aak_/);
  assert.equal(grant.scope, DEFAULT_READ_SCOPES.join(' '));
  const stored = sqlite.prepare('SELECT * FROM agentsam_api_credentials').get();
  assert.equal(stored.account_id, A);
  assert.notEqual(stored.credential_hash, grant.access_token);
  assert.ok(stored.expires_at_unix > 0);

  const initialized = await (await rpc(env, ctx, grant.access_token, 'initialize', { protocolVersion: '2025-11-25' })).json();
  assert.equal(initialized.result.protocolVersion, '2025-11-25');
  const list = await (await rpc(env, ctx, grant.access_token, 'tools/list', {})).json();
  assert.deepEqual(list.result.tools.map((tool) => tool.name).sort(), ['agentsam.test.alpha', 'agentsam.test.echo']);
  const broadKey = await mintStudioCredential(env, { accountId: A, kind: 'account', scopes: ['terminal.read', 'cloudflare.read'] });
  const broadList = await (await rpc(env, ctx, broadKey.secret_once, 'tools/list', {})).json();
  assert.equal(broadList.result.tools.some((tool) => tool.name === 'cloudflare.read'), false, 'RC must not expose tools owned by Cloudflare even when a token carries that scope');
  const called = await (await rpc(env, ctx, grant.access_token, 'tools/call', {
    name: 'agentsam.test.echo', arguments: { message: 'hello' },
  })).json();
  assert.deepEqual(called.result.structuredContent, { echo: 'hello', account_id: A });

  sqlite.prepare('UPDATE agentsam_api_credentials SET revoked_at_unix=unixepoch()').run();
  assert.equal((await rpc(env, ctx, grant.access_token, 'tools/list', {})).status, 401);
});

test('tools/list and tools/call project only active, OAuth-visible, scoped and account-authorized registry tools', async () => {
  const { env } = fixture();
  const alphaKey = await mintStudioCredential(env, { accountId: A, kind: 'account', scopes: ['terminal.read'] });
  const alphaList = await (await rpc(env, ctxFor(A), alphaKey.secret_once, 'tools/list', {})).json();
  assert.deepEqual(alphaList.result.tools.map((tool) => tool.name).sort(), ['agentsam.test.alpha', 'agentsam.test.echo']);
  assert.deepEqual(alphaList.result.tools.find((tool) => tool.name === 'agentsam.test.echo').inputSchema.required, ['message']);
  assert.equal(alphaList.result.tools.find((tool) => tool.name === 'agentsam.test.echo').annotations.readOnlyHint, true);

  const writeWithoutScope = await (await rpc(env, ctxFor(A), alphaKey.secret_once, 'tools/call', {
    name: 'agentsam.test.write', arguments: { value: 'blocked by scope' },
  })).json();
  assert.equal(writeWithoutScope.error.code, -32602);

  const bravoKey = await mintStudioCredential(env, { accountId: B, kind: 'account', scopes: ['terminal.read'] });
  const bravoList = await (await rpc(env, ctxFor(B), bravoKey.secret_once, 'tools/list', {})).json();
  assert.deepEqual(bravoList.result.tools.map((tool) => tool.name).sort(), ['agentsam.test.bravo', 'agentsam.test.echo']);
  assert.equal(bravoList.result.tools.some((tool) => tool.name === 'agentsam.test.alpha'), false);
});

test('legacy Local Studio MCP never lists or executes canonical RC machine tools', async () => {
  const { env } = fixture();
  const key = await mintStudioCredential(env, {
    accountId: A, kind: 'account',
    scopes: ['terminal.read', 'terminal.execute', 'file.read', 'file.write'],
  });
  const listed = await (await rpc(env, ctxFor(A), key.secret_once, 'tools/list', {})).json();
  const names = listed.result.tools.map((tool) => tool.name);
  for (const machineTool of [
    'agentsam_terminal_local', 'agentsam_terminal_remote', 'agentsam_terminal_sandbox',
    'agentsam.rc.fs.list', 'agentsam.rc.fs.read', 'agentsam.rc.fs.write',
    'agentsam.rc.fs.edit', 'agentsam.rc.fs.mkdir', 'agentsam.rc.fs.move',
    'agentsam.rc.terminal.run.alias',
  ]) {
    assert.equal(names.includes(machineTool), false, machineTool + ' belongs to the canonical RC product');
  }
  assert.equal(names.includes('agentsam.test.echo'), true, 'unrelated Local Studio MCP tools remain available');

  for (const machineTool of ['agentsam_terminal_local', 'agentsam.rc.fs.read']) {
    const called = await (await rpc(env, ctxFor(A), key.secret_once, 'tools/call', {
      name: machineTool, arguments: {},
    })).json();
    assert.equal(called.error.code, -32601);
    assert.match(called.error.message, /canonical RC product/);
  }
  const alternateHandler = await (await rpc(env, ctxFor(A), key.secret_once, 'tools/call', {
    name: 'agentsam.rc.terminal.run.alias', arguments: {},
  })).json();
  assert.equal(alternateHandler.error.code, -32602, 'renaming a terminal handler cannot bypass the canonical product boundary');
});

test('shared authorization is not action approval: consequential plugin writes need a decision and kill switches still block', async () => {
  const { sqlite, env } = fixture();
  // Shared OAuth establishes authority. Consequential actions still need
  // a separate risk-based execution decision, not another OAuth grant.
  sqlite.prepare("UPDATE agentsam_account_policy SET approval_mode='ask' WHERE account_id=?").run(A);
  const writeKey = await mintStudioCredential(env, { accountId: A, kind: 'account', scopes: [WRITE_SCOPE] });
  const list = await (await rpc(env, ctxFor(A), writeKey.secret_once, 'tools/list', {})).json();
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ['agentsam.test.write']);

  let approvalRequests = 0;
  const asked = await (await rpc(env, ctxFor(A, { requireApproval: async () => { approvalRequests += 1; return false; } }),
    writeKey.secret_once, 'tools/call', { name: 'agentsam.test.write', arguments: { value: 'authorized change' } })).json();
  assert.equal(asked.result.isError,true);
  assert.equal(approvalRequests, 1, 'the write is blocked until action approval');
  const deniedReceipt=sqlite.prepare("SELECT status FROM agentsam_tool_call_log WHERE account_id=? AND tool_key='agentsam.test.write' ORDER BY rowid DESC LIMIT 1").get(A);
  assert.equal(deniedReceipt.status,'blocked');
  const approved=await (await rpc(env,ctxFor(A,{requireApproval:async()=>true}),writeKey.secret_once,'tools/call',{name:'agentsam.test.write',arguments:{value:'authorized change'}})).json();
  assert.deepEqual(approved.result.structuredContent,{written:'authorized change',account_id:A});
  const receipt = sqlite.prepare(`SELECT status,source_client FROM agentsam_tool_call_log
    WHERE account_id=? AND tool_key='agentsam.test.write' ORDER BY rowid DESC LIMIT 1`).get(A);
  assert.equal(receipt.status, 'success');
  assert.equal(receipt.source_client, 'agentsamrc-mcp');

  // The account kill switch remains a hard restriction even for plugin tools.
  sqlite.prepare("UPDATE agentsam_account_policy SET mcp_enabled=0 WHERE account_id=?").run(A);
  const blockedList = await (await rpc(env, ctxFor(A), writeKey.secret_once, 'tools/list', {})).json();
  assert.deepEqual(blockedList.result.tools, []);
  const blocked = await (await rpc(env, ctxFor(A), writeKey.secret_once, 'tools/call', {
    name: 'agentsam.test.write', arguments: { value: 'must not write' }, id: 2,
  })).json();
  assert.equal(blocked.error.code, -32602);
});

test('the Remote Control plugin definition is registered without seeding platform capabilities or tools', async () => {
  const { sqlite, env } = fixture();
  const capabilityCount = sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_capabilities').get().count;
  const toolCount = sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_tools').get().count;
  await ensureAgentSamRcMcpDefinition(env, A, ORIGIN, MCP_ROUTES);
  await ensureAgentSamRcMcpDefinition(env, A, ORIGIN, MCP_ROUTES);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY).count, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_capabilities').get().count, capabilityCount);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_tools').get().count, toolCount);
  const plugin = sqlite.prepare('SELECT * FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY);
  assert.equal(plugin.endpoint_url, ORIGIN + ROUTES.endpoint);
  assert.equal(plugin.oauth_connect_url, null, 'the retired direct-connect URL is not advertised');
  const metadata = JSON.parse(plugin.metadata_json);
  assert.equal(metadata.connect_label, 'Connect AgentSam');
  assert.equal('connect_url' in metadata, false);
  assert.equal('docs_url' in metadata, false);
  assert.equal(JSON.parse(plugin.config_json).scope_source, 'agentsam_tool_capabilities');
  assert.equal(JSON.parse(plugin.config_json).tool_source, 'v_agentsam_tools_runtime');
  const registeredCapabilities = JSON.parse(plugin.capabilities_json);
  assert.deepEqual(registeredCapabilities.sort(), ['file.read', 'file.write', 'terminal.manage', 'terminal.read', 'terminal.execute'].sort());
});

test('the Remote Control registry migration registers only the MCP identity, not capabilities or executable tools', () => {
  const { sqlite } = fixture({ withRcPlugin: false });
  const capabilityCount = sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_capabilities').get().count;
  const toolCount = sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_tools').get().count;
  sqlite.exec(readFileSync(new URL('../backend/migrations/1430_agentsam_remote_control_registry.sql', import.meta.url), 'utf8'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY).count, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_capabilities').get().count, capabilityCount);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_tools').get().count, toolCount);
  const plugin = sqlite.prepare('SELECT * FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY);
  assert.equal(plugin.transport, 'remote_jsonrpc');
  assert.equal(plugin.auth_type, 'oauth');
});

test('AgentSamRC machine tools are registered to the canonical plugin, account-authorized, and preserve deliberate disables', () => {
  const { sqlite } = fixture();
  sqlite.prepare(`UPDATE agentsam_plugin_installations SET enabled=0,setup_status='unconfigured',config_json='{}'
    WHERE account_id=?`).run(A);
  sqlite.prepare(`UPDATE agentsam_plugin_installations SET enabled=0,setup_status='unconfigured',config_json='{"user_disabled":1}'
    WHERE account_id=?`).run(B);
  sqlite.prepare(`DELETE FROM agentsam_mcp_allowlist WHERE tool_key IN
    ('agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox','agentsam_terminal_output_get',
     'agentsam.rc.machines.list','agentsam.rc.machine.pair','agentsam.rc.machine.update','agentsam.rc.machine.rotate',
     'agentsam.rc.machine.revoke','agentsam.rc.machine.remove','agentsam.rc.machine.tunnel')`).run();
  sqlite.prepare(`UPDATE agentsam_tools SET plugin_key=NULL,plugin_id=NULL
    WHERE tool_key IN ('agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox','agentsam_terminal_output_get')`).run();
  for (const toolKey of ['agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox']) {
    const tool = sqlite.prepare('SELECT id FROM agentsam_tools WHERE tool_key=?').get(toolKey);
    sqlite.prepare(`INSERT OR IGNORE INTO agentsam_tool_policy(tool_id,risk_level,requires_approval,connector_access_class)
      VALUES (?,'high',0,'write')`).run(tool.id);
  }
  sqlite.exec(readFileSync(new URL('../backend/migrations/1452_agentsam_rc_machine_tools.sql', import.meta.url), 'utf8'));
  const rcPlugin = sqlite.prepare('SELECT id,config_json,capabilities_json FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY);
  const tools = sqlite.prepare(`SELECT tool_key,plugin_key,plugin_id,capability_key,handler_key
    FROM agentsam_tools
    WHERE tool_key='agentsam.rc.machines.list' OR tool_key LIKE 'agentsam.rc.machine.%'
    ORDER BY tool_key`).all();
  assert.equal(tools.length, 7);
  assert.ok(tools.every(tool => tool.plugin_key === MCP_PLUGIN_KEY && tool.plugin_id === rcPlugin.id));
  const terminalTools = sqlite.prepare(`SELECT tool_key,plugin_key,plugin_id FROM agentsam_tools
    WHERE tool_key IN ('agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox','agentsam_terminal_output_get')
    ORDER BY tool_key`).all();
  assert.equal(terminalTools.length, 4);
  assert.ok(terminalTools.every(tool => tool.plugin_key === MCP_PLUGIN_KEY && tool.plugin_id === rcPlugin.id));
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM agentsam_tools WHERE tool_key IN
    ('agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox','agentsam_terminal_output_get')`).get().count, 4);
  assert.ok(tools.some(tool => tool.tool_key === 'agentsam.rc.machines.list' && tool.capability_key === 'terminal.read'));
  assert.ok(tools.some(tool => tool.tool_key === 'agentsam.rc.machine.pair' && tool.handler_key === 'terminal.machine.pair'));
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM agentsam_tool_capabilities tc
    JOIN agentsam_tools t ON t.id=tc.tool_id WHERE t.plugin_key=?
      AND (t.tool_key='agentsam.rc.machines.list' OR t.tool_key LIKE 'agentsam.rc.machine.%')
      AND tc.requirement_type='required'`).get(MCP_PLUGIN_KEY).count, 7);
  const capabilities = JSON.parse(rcPlugin.capabilities_json);
  assert.ok(capabilities.includes('terminal.read'));
  assert.ok(capabilities.includes('terminal.manage'));
  assert.ok(capabilities.includes('terminal.execute'));
  assert.equal(JSON.parse(rcPlugin.config_json).scope_source, 'agentsam_tool_capabilities');
  assert.ok(!JSON.parse(rcPlugin.capabilities_json).includes('agentsam.core.internal'));
  assert.equal(sqlite.prepare(`SELECT enabled FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=?`)
    .get(A, rcPlugin.id).enabled, 0);
  assert.equal(sqlite.prepare(`SELECT enabled FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=?`)
    .get(B, rcPlugin.id).enabled, 0);
  const rcGrantCountSql = `SELECT COUNT(*) AS count FROM agentsam_mcp_allowlist WHERE user_id=? AND
    ((tool_key='agentsam.rc.machines.list' OR tool_key LIKE 'agentsam.rc.machine.%')
      OR tool_key IN ('agentsam_terminal_local','agentsam_terminal_remote','agentsam_terminal_sandbox','agentsam_terminal_output_get'))`;
  assert.equal(sqlite.prepare(rcGrantCountSql).get(A).count, 11);
  assert.equal(sqlite.prepare(rcGrantCountSql).get(B).count, 0);
  const terminalExecPolicy = sqlite.prepare(`SELECT policy.requires_approval FROM agentsam_tool_policy policy
    JOIN agentsam_tools tool ON tool.id=policy.tool_id WHERE tool.tool_key='agentsam_terminal_local'`).get();
  assert.equal(terminalExecPolicy.requires_approval, 1);
  const terminalAllowlistApproval = sqlite.prepare(`SELECT requires_approval FROM agentsam_mcp_allowlist
    WHERE user_id=? AND tool_key='agentsam_terminal_local'`).get(A);
  assert.equal(terminalAllowlistApproval.requires_approval, 1);
  const pairGrant = sqlite.prepare(`SELECT is_allowed,requires_approval,preference FROM agentsam_mcp_allowlist
    WHERE user_id=? AND tool_key='agentsam.rc.machine.pair'`).get(A);
  assert.deepEqual({ ...pairGrant }, { is_allowed: 1, requires_approval: 1, preference: 'allow' });
});

test('Remote Control migration preserves OAuth grants and installations by plugin ID when renaming the legacy identity', () => {
  const { sqlite } = fixture({ withRcPlugin: false });
  const insertPlugin = (id, pluginKey, displayName) => sqlite.prepare(`
    INSERT INTO agentsam_plugins (id,plugin_key,family_key,version,provider_key,plugin_kind,category,display_name,transport,auth_type)
    VALUES (?,?, 'connections','1.0.0','agentsam','mcp','developer-tools',?,'remote_jsonrpc','oauth')
  `).run(id, pluginKey, displayName);
  insertPlugin('plg_legacy_mcp', 'agentsam-studio-mcp', 'Legacy Studio MCP');
  insertPlugin('plg_remote_control', 'agentsam-rc', 'AgentSam Remote Control');
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations (account_id,plugin_id,instance_key,enabled,setup_status)
    VALUES ('acct_owner','plg_legacy_mcp','catalog-v1',1,'connected')`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_oauth_grants
    (account_id,plugin_id,client_id,resource_url,issuer_url,credentials_ciphertext,scopes_json,expires_at)
    VALUES ('acct_owner','plg_legacy_mcp','client-1','https://studio.example/mcp','https://studio.example','ciphertext','[]',9999999999)`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_oauth_states
    (state_hash,account_id,plugin_id,client_id,verifier_ciphertext,scopes_json,resource_url,redirect_uri,source_client,expires_at)
    VALUES ('state-1','acct_owner','agentsam-studio-mcp','client-1','verifier','[]','https://studio.example/mcp','https://client.example/callback','as-code',9999999999)`).run();

  sqlite.exec(readFileSync(new URL('../backend/migrations/1430_agentsam_remote_control_registry.sql', import.meta.url), 'utf8'));

  assert.equal(sqlite.prepare(`SELECT plugin_id FROM agentsam_plugin_installations WHERE account_id='acct_owner' AND instance_key='catalog-v1'`).get().plugin_id, 'plg_remote_control');
  assert.equal(sqlite.prepare(`SELECT plugin_id FROM agentsam_plugin_oauth_grants WHERE account_id='acct_owner'`).get().plugin_id, 'plg_remote_control');
  assert.equal(sqlite.prepare(`SELECT plugin_id FROM agentsam_plugin_oauth_states WHERE state_hash='state-1'`).get().plugin_id, 'agentsam-rc');
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM agentsam_plugins WHERE plugin_key='agentsam-studio-mcp'`).get().count, 0);
});

test('terminal tools resolve account-selected runtime lanes instead of embedding providers or machine IDs', () => {
  const { sqlite } = fixture();
  sqlite.exec(readFileSync(new URL('../backend/migrations/1430_agentsam_remote_control_registry.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../backend/migrations/1431_agentsam_terminal_runtime_registry.sql', import.meta.url), 'utf8'));
  for (const [toolKey, lane] of [
    ['agentsam_terminal_local', 'local'],
    ['agentsam_terminal_remote', 'remote'],
    ['agentsam_terminal_sandbox', 'sandbox'],
  ]) {
    const tool = sqlite.prepare('SELECT * FROM agentsam_tools WHERE tool_key=?').get(toolKey);
    assert.equal(tool.handler_type, 'terminal');
    assert.equal(tool.handler_key, 'terminal.execute');
    assert.equal(tool.dispatch_target, 'internal');
    assert.equal(tool.connector_access_class, 'write');
    assert.equal(JSON.parse(tool.handler_config).execution_lane, lane);
    const schema = JSON.parse(tool.input_schema);
    assert.deepEqual(schema.required, ['command']);
    assert.equal(schema.properties.connection_id.type, 'string');
    assert.equal(schema.properties.command.type, 'string');
    assert.equal(Object.hasOwn(schema.properties, 'provider'), false);
    assert.equal(Object.hasOwn(schema.properties, 'machine_id'), false);
    assert.equal(/cloudflare|google_cloud|docker|execos|gcp|container_image/i.test(tool.handler_config), false);
  }
  const output = sqlite.prepare('SELECT * FROM agentsam_tools WHERE tool_key=?').get('agentsam_terminal_output_get');
  assert.equal(output.capability_key, 'terminal.read');
  assert.equal(output.connector_access_class, 'read');
  assert.equal(output.handler_key, 'terminal.output.get');
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS count FROM agentsam_tool_capabilities
    WHERE tool_id=? AND capability_key='terminal.read' AND requirement_type='required'`).get(output.id).count, 1);
});

test('OAuth consent derives selectable permissions from the active capability registry and leaves writes opt-in', async () => {
  const { env } = fixture();
  const ctx = ctxFor(A);
  const scopes = [...DEFAULT_READ_SCOPES, WRITE_SCOPE];
  const { net, client_id, query, verifier } = await authorizeAndExchange(env, ctx, { scopes });
  const consent = await net(ORIGIN + ROUTES.authorize + '?' + query);
  const html = await consent.text();
  assert.match(html, /terminal\.manage/);
  assert.match(html, /Read only/);
  const form = allowForm(query, scopes);
  const allow = await net(ORIGIN + ROUTES.authorize, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: form,
  });
  const code = new URL(allow.headers.get('location')).searchParams.get('code');
  const token = await exchangeAuthorizationCode(net, client_id, code, verifier);
  const grant = await token.json();
  assert.equal(token.status, 200);
  assert.ok(grant.scope.split(' ').includes(WRITE_SCOPE));
  const list = await (await rpc(env, ctx, grant.access_token, 'tools/list', {})).json();
  assert.ok(list.result.tools.some((tool) => tool.name === 'agentsam.test.write'));
});

test('global RC tools execute their registered internal handlers instead of recursing through remote MCP', async () => {
  const { sqlite, env } = fixture();
  sqlite.exec(readFileSync(new URL('../backend/migrations/1431_agentsam_terminal_runtime_registry.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../backend/migrations/1452_agentsam_rc_machine_tools.sql', import.meta.url), 'utf8'));

  const pluginId = sqlite.prepare('SELECT id FROM agentsam_plugins WHERE plugin_key=?').get(MCP_PLUGIN_KEY).id;
  sqlite.prepare(`UPDATE agentsam_plugin_installations
    SET enabled=1,setup_status='connected'
    WHERE account_id=? AND plugin_id=? AND instance_key='catalog-v1'`).run(A, pluginId);

  const registered = sqlite.prepare(`SELECT account_id,dispatch_target,handler_key,handler_config
    FROM agentsam_tools WHERE tool_key='agentsam.rc.machines.list'`).get();
  assert.equal(registered.account_id, null);
  assert.equal(registered.dispatch_target, 'internal');
  assert.equal(registered.handler_key, 'terminal.machine.list');
  assert.equal(registered.handler_config, '{}');

  let handlerCalls = 0;
  const ctx = ctxFor(A, {
    handlers: {
      ...handlers,
      'terminal.machine.list': async ({ context }) => {
        handlerCalls += 1;
        return { account_id: context.accountId, machines: [] };
      },
    },
    mcpFetch: async () => {
      throw new Error('global RC tools must not be sent back through the remote MCP client');
    },
  });

  const { net, client_id, query, verifier } = await authorizeAndExchange(env, ctx, { scopes: DEFAULT_READ_SCOPES });
  const allow = await net(ORIGIN + ROUTES.authorize, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    body: allowForm(query, DEFAULT_READ_SCOPES),
  });
  assert.equal(allow.status, 302);
  const code = new URL(allow.headers.get('location')).searchParams.get('code');
  const tokenResponse = await exchangeAuthorizationCode(net, client_id, code, verifier);
  assert.equal(tokenResponse.status, 200);
  const token = await tokenResponse.json();

  const list = await (await rpc(env, ctx, token.access_token, 'tools/list', {})).json();
  assert.ok(list.result.tools.some((tool) => tool.name === 'agentsam.rc.machines.list'));

  const called = await (await rpc(env, ctx, token.access_token, 'tools/call', {
    name: 'agentsam.rc.machines.list',
    arguments: {},
  })).json();
  assert.deepEqual(called.result.structuredContent, { account_id: A, machines: [] });
  assert.equal(handlerCalls, 1);
  const health = sqlite.prepare(`SELECT check_kind,check_source,status FROM agentsam_plugin_health_checks
    WHERE plugin_id=? AND account_id=? ORDER BY started_at DESC LIMIT 1`).get(pluginId, A);
  assert.deepEqual({ ...health }, {
    check_kind: 'tool_execution',
    check_source: 'tool_call',
    status: 'healthy',
  });
  sqlite.close();
});

test('manifest-defined legacy OAuth aliases continue to serve the canonical handlers', async () => {
  const { env } = fixture();
  const net = networkTo(env, ctxFor());
  const metadata = await (await net(ORIGIN + ROUTES.authorizationServerMetadata)).json();
  assert.equal(metadata.registration_endpoint, ORIGIN + ROUTES.register);
  assert.equal(metadata.authorization_endpoint, ORIGIN + ROUTES.authorize);
  assert.equal(metadata.token_endpoint, ORIGIN + ROUTES.token);
  const body = JSON.stringify({ client_name: 'Legacy client', redirect_uris: ['https://client.example/cb'] });
  const canonical = await net(ORIGIN + ROUTES.register, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  });
  const legacy = await net(ORIGIN + ROUTES.legacyRegister, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  });
  assert.equal(legacy.status, canonical.status);
  assert.ok(legacy.status < 300);
  assert.ok((await legacy.json()).client_id);
  assert.equal((await net(ORIGIN + '/mcp-oauth/nope')).status, 404);
});


test('Remote Control, terminal runtime, and Google Cloud registry migrations are D1-only', () => {
  for (const file of [
    '1430_agentsam_remote_control_registry.sql',
    '1431_agentsam_terminal_runtime_registry.sql',
    '1432_google_cloud_oauth_connection.sql',
  ]) {
    const sql = readFileSync(new URL('../backend/migrations/' + file, import.meta.url), 'utf8');
    assert.equal(migrationEngine(sql), 'd1', file + ' must not run against the Postgres migration target');
  }
});

test('RC terminal resolver uses the persisted tool policy and required capability', async () => {
  const { sqlite, env } = fixture();
  sqlite.prepare(`UPDATE agentsam_tools SET handler_key='terminal.execute', requires_approval=1,
    handler_config='{"execution_lane":"local"}' WHERE id='ast_terminal_local'`).run();
  sqlite.prepare(`UPDATE agentsam_tool_policy SET risk_level='high', requires_approval=1,
    connector_access_class='write', oauth_visible=1 WHERE tool_id='ast_terminal_local'`).run();
  sqlite.prepare(`UPDATE agentsam_account_policy SET max_tool_risk='high' WHERE account_id=?`).run(A);
  const resolved = await resolveAuthorizedTerminalTool(env, A, 'local', { prefix: 'rc' });
  assert.equal(resolved.tool.tool_key, 'agentsam_terminal_local');
  assert.equal(resolved.tool.requires_approval, undefined);
  assert.equal(resolved.tool.requires_confirmation, undefined);
  assert.equal(resolved.decision.needsApproval, false, 'auto policy overrides legacy tool approval flags');
  sqlite.prepare("UPDATE agentsam_account_policy SET approval_mode='ask' WHERE account_id=?").run(A);
  assert.equal((await resolveAuthorizedTerminalTool(env, A, 'local', { prefix: 'rc' })).decision.needsApproval, true,
    'explicit account Ask policy still requires approval');
  assert.equal(resolved.tool.risk_level, 'high');
  assert.equal(resolved.tool.connector_access_class, 'write');
  assert.deepEqual(resolved.requiredCapabilities, ['terminal.execute']);
  await assert.rejects(resolveAuthorizedTerminalTool(env, A, 'gpu', { prefix: 'rc' }), { code: 'rc_terminal_lane_invalid' });
  // Single authorization: B's legacy medium risk ceiling does not hard-deny
  // the authorized RC plugin's high-risk terminal tool.
  assert.equal((await resolveAuthorizedTerminalTool(env, B, 'local', { prefix: 'rc' })).tool.tool_key, 'agentsam_terminal_local');
  // The account kill switch remains a hard restriction.
  sqlite.prepare("UPDATE agentsam_account_policy SET mcp_enabled=0 WHERE account_id=?").run(B);
  await assert.rejects(resolveAuthorizedTerminalTool(env, B, 'local', { prefix: 'rc' }), { code: 'rc_policy_denied' },
    'an account whose policy does not allow the terminal tool cannot run it');
});
