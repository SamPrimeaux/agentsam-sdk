import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {beginPluginOAuth,completePluginOAuth,getRemotePluginToken,ensureRemotePluginToolRegistered,runRemotePluginTool,disconnectPublicPlugin,pluginOAuthReturnUrl} from '../backend/worker/plugin-oauth.js';
import {mcpRequest} from '../backend/worker/plugin-mcp-client.js';
import {listCatalogForAccount} from '../backend/worker/plugin-discovery.js';
import {createLocalStudioPluginRuntime} from '../backend/worker/plugin-registry.js';
import {searchConnectedAgentTools} from '../backend/worker/connected-agent-tools.js';
import {ensurePluginOAuthInstallation,savePluginOAuthGrant,revokePluginOAuthGrant} from '../backend/worker/plugin-oauth-store.js';
import {RC_SCOPES,RC_TOOLS} from '@inneranimalmedia/agentsam-sdk/mcp/server/rc';

const origin='https://plugins.example.org';
const resource=origin+'/mcp';
const endpoint=origin+'/mcp/brand';
const accountId='au_test';
const pluginId='plg_authdemo';
const pluginKey='agentsam-brand';
const token='ags_test_access_token_long_enough_123456789';
const callbackUrl='https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback';
test('OAuth success returns directly to the D1-selected plugin in Studio, not a timer page',()=>{
  const destination=new URL(pluginOAuthReturnUrl(callbackUrl+'?code=secret&state=opaque','agentsam-brand'));
  assert.equal(destination.origin,'https://agentsam.inneranimalmedia.com');
  assert.equal(destination.pathname,'/admin/settings/customize');
  assert.equal(destination.searchParams.get('plugin'),'agentsam-brand');
  assert.equal(destination.searchParams.get('view'),'plugins');
  assert.equal(destination.searchParams.get('connected'),'agentsam-brand');
  assert.equal(destination.searchParams.has('code'),false);
  assert.equal(destination.searchParams.has('state'),false);
  assert.throws(()=>pluginOAuthReturnUrl(callbackUrl,'https://evil.example/'),/plugin_oauth_return_plugin_invalid/);
  assert.throws(()=>pluginOAuthReturnUrl('https://evil.example/wrong', 'agentsam-brand'),/plugin_oauth_callback_invalid/);
});
const scope='brand:read';
const metadata={
  plugin_key:'agentsam-brand',version:'1.0.0',display_name:'AgentSam Brand',
  developer_name:'Inner Animal Media',category:'Productivity',
  endpoint_url:endpoint,transport:'streamable-http',auth_type:'oauth',
  tools:['brand.get_context'],tool_count:1,skill_count:1,
  oauth_resource:resource,oauth_scopes:[scope],read_only_scopes:[scope],
  tool_permissions:[{id:'brand.get_context',title:'Brand context',scopes:[scope],read_only:true,requires_approval:false}],
};
function setDefinition(sqlite,m,id=pluginId){
  sqlite.prepare('UPDATE agentsam_plugins SET plugin_key=?,provider_key=?,endpoint_url=?,config_json=?,metadata_json=? WHERE id=?').run(
    m.plugin_key,m.plugin_key,m.endpoint_url,
    JSON.stringify({oauth_resource:m.oauth_resource,oauth_scopes:m.oauth_scopes,read_only_scopes:m.read_only_scopes,
      tool_permissions:m.tool_permissions,scope_source:m.scope_source,default_scope_policy:m.default_scope_policy}),
    JSON.stringify({identity_mode:m.identity_mode,standard_mcp:m.standard_mcp,first_party:m.first_party,
      publisher_icon_url:m.publisher_icon_url}),id);
}
function dbFixture({installationEnabled=1,userDisabled=installationEnabled===0}={}) {
  const sqlite=new DatabaseSync(':memory:');
  for(const file of ['0001_agentsam_plugin_runtime.sql','0022_agentsam_plugin_registry.sql','0023_agentsam_plugin_install_health.sql','20261202_plugin_built_in_and_categories.sql'])
    sqlite.exec(readFileSync(new URL('../../../migrations/d1/'+file,import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../backend/migrations/1348_agentsam_public_plugin_oauth.sql',import.meta.url),'utf8'));
  // Minimal owner-scoped provider token store for the Cloudflare runtime materializer.
  sqlite.exec(`CREATE TABLE user_oauth_tokens (
    account_id TEXT,provider TEXT,account_identifier TEXT,scopes TEXT,is_active INTEGER,revoked_at INTEGER,
    oauth_owner TEXT,oauth_client_id TEXT,metadata_json TEXT,access_token_encrypted TEXT,refresh_token_encrypted TEXT,
    expires_at INTEGER,created_at INTEGER DEFAULT (unixepoch()),updated_at INTEGER DEFAULT (unixepoch()),
    last_refresh_at INTEGER,last_refresh_error_code TEXT,refresh_failure_count INTEGER DEFAULT 0,
    PRIMARY KEY(account_id,oauth_owner,provider,account_identifier)
  )`);
  sqlite.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,display_name TEXT)');
  sqlite.prepare('INSERT INTO accounts(id,email,display_name) VALUES(?,?,?)').run(
    accountId,'studio-user@example.test','Studio User'
  );
  sqlite.prepare(`INSERT INTO agentsam_plugins(
    id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category,composer_visible
  ) VALUES (?,?,'connections',?,'mcp','AgentSam Brand','remote_jsonrpc','oauth',?,'Productivity',0)`).run(
    pluginId,pluginKey,pluginKey,endpoint
  );
  sqlite.prepare(`INSERT INTO agentsam_plugins(
    id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category,composer_visible
  ) VALUES (?,'cloudflare-api-runtime','connections','cloudflare','api','Cloudflare API Runtime','http_rest','oauth','https://api.cloudflare.com/client/v4','Developer Platform',0)`)
    .run('plg_cloudflare_runtime');
  sqlite.prepare('INSERT INTO agentsam_capabilities(capability_key,domain,verb,description,is_mutating,is_active) VALUES (?,?,?,?,?,?)')
    .run('cloudflare.api.docs','cloudflare','docs','Search Cloudflare documentation',0,1);
  sqlite.prepare('INSERT INTO agentsam_capabilities(capability_key,domain,verb,description,is_mutating,is_active) VALUES (?,?,?,?,?,?)')
    .run('cloudflare.api.search','cloudflare','search','Search Cloudflare API schema',0,1);
  sqlite.prepare('INSERT INTO agentsam_capabilities(capability_key,domain,verb,description,is_mutating,is_active) VALUES (?,?,?,?,?,?)')
    .run('cloudflare.api.execute','cloudflare','execute','Execute Cloudflare API operations',1,1);
  setDefinition(sqlite,metadata);
  sqlite.exec(readFileSync(new URL('../backend/migrations/1438_agentsam_plugin_oauth_unification.sql',import.meta.url),'utf8'));
  // A plugin installation created after 1438 starts unconfigured without inferring user intent
  // from enabled=0. Only explicit user actions set config_json.user_disabled.
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations(account_id,plugin_id,instance_key,enabled,composer_visible,config_json)
    VALUES (?,?,'catalog-v1',?,0,?)`).run(accountId,pluginId,installationEnabled,JSON.stringify(userDisabled?{user_disabled:1}:{}));
  const DB={
    prepare(sql){
      const stmt=sqlite.prepare(sql);
      let params=[];
      const bound={
        bind(...values){params=values;return bound},
        first(){return stmt.get(...params)||null},
        all(){return {results:stmt.all(...params)}},
        run(){const r=stmt.run(...params);return {success:true,meta:{changes:r.changes}}},
      };
      return bound;
    },
    async batch(statements){
      const results=[];
      sqlite.exec('BEGIN');
      try {for(const row of statements)results.push(row.run());sqlite.exec('COMMIT')}
      catch(error){sqlite.exec('ROLLBACK');throw error}
      return results;
    }
  };
  return {sqlite,DB};
}
const fakeTool={
 name:'brand.get_context',title:'Brand context',description:'Read authorized brand',
 inputSchema:{type:'object',properties:{}},
 annotations:{readOnlyHint:true,destructiveHint:false},
 _meta:{securitySchemes:[{type:'oauth2',scopes:[scope]}]},
};
const sharedTool={
 name:'agentsam.profile',title:'Profile',inputSchema:{type:'object',properties:{}},
 annotations:{readOnlyHint:true},_meta:{securitySchemes:[{type:'oauth2',scopes:['profile:read']}]},
};
function mockFetcher(options={}) {
  const calls=[];
  const fetcher=async (url,init={})=>{
    const href=String(url);calls.push({href,init});
    let body,status=200;
    if(href===origin+'/.well-known/oauth-protected-resource'||href===origin+'/.well-known/oauth-protected-resource/mcp')body={
      resource,authorization_servers:[origin],scopes_supported:options.scopesSupported||[scope],
      default_scopes:options.defaultScopes||[],
    };
    else if(href===origin+'/.well-known/oauth-authorization-server')body={
      issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',
      registration_endpoint:origin+'/oauth/register',userinfo_endpoint:origin+'/oauth/userinfo',
      token_endpoint_auth_methods_supported:['none','client_secret_post'],
      code_challenge_methods_supported:['S256'],grant_types_supported:['authorization_code','refresh_token']
    };
    else if(href.endsWith('/oauth/register'))body={client_id:'ags_dcr_fixture1234567890'};
    else if(href.endsWith('/oauth/studio/handoff'))body={login_hint:'A'.repeat(43),expires_in:300};
    else if(href.endsWith('/oauth/token'))body={
      access_token:token,refresh_token:'test-refresh-not-real',expires_in:3600,
      ...(options.tokenScope?{scope:options.tokenScope}:{}),
    };
    else if(href.endsWith('/oauth/userinfo'))body={
      sub:options.wrongOwner?'au_wrong_account':accountId,
      audience:options.wrongAudience?'https://unknown.example/mcp':resource,scopes:options.scopes||[scope],
    };
    else if(href===(options.metadata?.endpoint_url||endpoint)){
      const rpc=JSON.parse(init.body);
      if(rpc.method==='initialize')body={jsonrpc:'2.0',id:rpc.id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}};
      else if(rpc.method==='notifications/initialized')return new Response(null,{status:202});
      else if(rpc.method==='tools/list')body={jsonrpc:'2.0',id:rpc.id,result:{tools:options.tools||[fakeTool,sharedTool]}};
      else if(rpc.method==='tools/call')body={jsonrpc:'2.0',id:rpc.id,result:{structuredContent:
        rpc.params.name==='rc.machines.list'?{ok:true,machines:[]}:
        rpc.params.name==='rc.health'?{ok:true,account_id:options.healthAccount||accountId}:
        {ok:true,tool:rpc.params.name}}};
      else throw new Error('unknown rpc '+rpc.method);
    }else throw new Error('unexpected test network destination '+href);
    return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
  };
  return {fetcher,calls};
}
const envFor=DB=>({
 DB,VAULT_MASTER_KEY:'v1.'+Buffer.alloc(32,7).toString('base64'),
 STUDIO_HANDOFF_SECRET:'fixture-shared-studio-plugin-handoff-secret-long-enough-12345',
});

test('AgentSam RC requests dynamic read/write capability scopes and persists only the granted subset',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const rc={
    ...metadata,plugin_key:'agentsam-rc',scope_source:'agentsam_tool_capabilities',
    default_scope_policy:'active_non_mutating_capabilities',standard_mcp:true,first_party:true,
    identity_mode:'oauth_state_bound',oauth_scopes:[],read_only_scopes:[],tool_permissions:[],
  };
  setDefinition(sqlite,rc);
  const supported=['platform.read','terminal.read','terminal.execute','file.read','file.write'];
  const defaults=['platform.read','terminal.read','file.read'];
  const readOnly=mockFetcher({metadata:rc,scopesSupported:supported,defaultScopes:defaults});
  const readStarted=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},readOnly.fetcher);
  assert.deepEqual(new URL(readStarted.authorize_url).searchParams.get('scope').split(' '),supported);

  const elevated=mockFetcher({
    metadata:rc,scopesSupported:supported,defaultScopes:defaults,
    tokenScope:'platform.read',scopes:['platform.read'],tools:[fakeTool],
  });
  const started=await beginPluginOAuth(env,accountId,pluginId,{allowWrites:true,callbackUrl},elevated.fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  assert.deepEqual(new URL(started.authorize_url).searchParams.get('scope').split(' '),supported);
  await completePluginOAuth(env,new Request(callbackUrl+'?code=selected&state='+state),elevated.fetcher);
  const grant=sqlite.prepare('SELECT scopes_json FROM agentsam_plugin_oauth_grants WHERE account_id=? AND plugin_id=?')
    .get(accountId,pluginId);
  assert.deepEqual(JSON.parse(grant.scopes_json),['platform.read']);
  sqlite.close();
});

test('AgentSamRC OAuth verifies remote tools but never creates account-scoped copies',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const rc={
    ...metadata,plugin_key:'agentsam-rc',scope_source:'agentsam_tool_capabilities',
    default_scope_policy:'active_non_mutating_capabilities',standard_mcp:true,first_party:true,
    identity_mode:'oauth_state_bound',oauth_scopes:[],read_only_scopes:[],tool_permissions:[],
  };
  setDefinition(sqlite,rc);
  const rcScopes=[...new Set(RC_TOOLS.flatMap(tool=>tool.required_scopes))];
  const grantedScopes=['openid',...rcScopes];
  const remoteTools=RC_TOOLS.map(tool=>({
    ...tool,inputSchema:{type:'object',properties:{}},
    _meta:{securitySchemes:[{type:'oauth2',scopes:tool.required_scopes}]},
  }));
  const {fetcher}=mockFetcher({metadata:rc,scopesSupported:grantedScopes,
    defaultScopes:['openid',RC_SCOPES.machinesRead,RC_SCOPES.filesRead],
    tokenScope:grantedScopes.join(' '),scopes:grantedScopes,tools:remoteTools});
  const started=await beginPluginOAuth(env,accountId,pluginId,{allowWrites:true,callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  const connected=await completePluginOAuth(env,new Request(callbackUrl+'?code=canonical&state='+state),fetcher);
  assert.equal(connected.canonical_tool_registry,true);
  assert.equal(connected.registered_tools,RC_TOOLS.length);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM agentsam_tools WHERE account_id=? AND plugin_key='agentsam-rc'`).get(accountId).n,0);
  const installed=sqlite.prepare('SELECT enabled,setup_status FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=?').get(accountId,pluginId);
  assert.equal(installed.enabled,1);
  assert.equal(installed.setup_status,'connected');
  assert.ok(sqlite.prepare('SELECT id FROM agentsam_plugin_oauth_grants WHERE account_id=? AND plugin_id=? AND revoked_at IS NULL').get(accountId,pluginId));
  const {checkMcpHealth}=await import('../backend/worker/custom-mcp.js');
  const health=await checkMcpHealth(env,accountId,pluginId,fetcher);
  assert.equal(health.executionVerified,true);
  assert.equal(health.status,'healthy');
  sqlite.close();
});

test('explicit reconnect reactivates the same installation and refreshes the same grant row',async()=>{
  const {DB,sqlite}=dbFixture({installationEnabled:0});const env=envFor(DB);const {fetcher}=mockFetcher();
  const first=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const firstState=new URL(first.authorize_url).searchParams.get('state');
  await completePluginOAuth(env,new Request(callbackUrl+'?code=first-connect&state='+firstState),fetcher);
  let installed=sqlite.prepare('SELECT * FROM agentsam_plugin_installations WHERE plugin_id=?').get(pluginId);
  assert.equal(installed.setup_status,'connected');
  assert.equal(installed.enabled,1);
  assert.equal(JSON.parse(installed.config_json).user_disabled,undefined);
  await ensureRemotePluginToolRegistered(env,accountId,pluginId,'brand.get_context',fetcher);
  const installationId=installed.id;
  const firstGrant=sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?').get(installationId);
  assert.ok(firstGrant?.credentials_ciphertext);
  const disconnected=await disconnectPublicPlugin(env,accountId,pluginId);
  assert.equal(disconnected.disconnected,true);
  installed=sqlite.prepare('SELECT * FROM agentsam_plugin_installations WHERE plugin_id=?').get(pluginId);
  assert.equal(installed.id,installationId);
  assert.equal(installed.setup_status,'unconfigured');
  assert.equal(installed.enabled,0);
  assert.equal(JSON.parse(installed.config_json).user_disabled,undefined);
  const revoked=sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?').get(installationId);
  assert.equal(revoked.id,firstGrant.id);
  assert.ok(revoked.revoked_at);
  assert.equal(revoked.credentials_ciphertext,null);

  const second=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const secondState=new URL(second.authorize_url).searchParams.get('state');
  await completePluginOAuth(env,new Request(callbackUrl+'?code=second-connect&state='+secondState),fetcher);
  installed=sqlite.prepare('SELECT * FROM agentsam_plugin_installations WHERE plugin_id=?').get(pluginId);
  const refreshed=sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?').get(installationId);
  assert.equal(installed.id,installationId);
  assert.equal(installed.setup_status,'connected');
  assert.equal(installed.enabled,1);
  assert.equal(JSON.parse(installed.config_json).user_disabled,undefined);
  assert.equal(refreshed.id,firstGrant.id);
  assert.equal(refreshed.revoked_at,null);
  assert.ok(refreshed.credentials_ciphertext);
  assert.ok(refreshed.connected_at>=firstGrant.connected_at);
  assert.ok(refreshed.updated_at>=firstGrant.updated_at);
  sqlite.close();
});

test('OAuth enables a default-unconfigured installation after successful authorization',async()=>{
  const {DB,sqlite}=dbFixture({installationEnabled:0,userDisabled:false});
  const env=envFor(DB);const {fetcher}=mockFetcher();
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  await completePluginOAuth(env,new Request('https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback?code=default-install&state='+state),fetcher);
  const installed=sqlite.prepare('SELECT * FROM agentsam_plugin_installations WHERE plugin_id=?').get(pluginId);
  assert.equal(installed.setup_status,'connected');
  assert.equal(installed.enabled,1);
  assert.equal(JSON.parse(installed.config_json).user_disabled,undefined);
  await ensureRemotePluginToolRegistered(env,accountId,pluginId,'brand.get_context',fetcher);
  sqlite.close();
});

test('OAuth connects approved tools only after PKCE, owner, scope, and endpoint checks',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);const {fetcher,calls}=mockFetcher();
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  assert.equal(started.status,'authorization_required');
  const registration = calls.find(c=>c.href.endsWith('/oauth/register'));
  assert.ok(registration);
  assert.equal(JSON.parse(registration.init.body).client_name,'AgentSam');
  const bridge=calls.find(c=>c.href.endsWith('/oauth/studio/handoff'));
  assert.ok(bridge);
  assert.equal(JSON.parse(bridge.init.body).user_id,accountId);
  assert.equal(JSON.parse(bridge.init.body).display_name,'Studio User');
  assert.equal(bridge.init.headers['x-agentsam-studio-handoff-secret'],env.STUDIO_HANDOFF_SECRET);
  const authUrl=new URL(started.authorize_url);
  assert.equal(authUrl.origin,origin);
  assert.equal(authUrl.searchParams.get('resource'),resource);
  assert.equal(authUrl.searchParams.get('scope'),scope);
  assert.equal(authUrl.searchParams.get('code_challenge_method'),'S256');
  assert.equal(authUrl.searchParams.get('login_hint'),'A'.repeat(43));
  assert.equal(authUrl.searchParams.get('redirect_uri'),'https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback');
  const state=authUrl.searchParams.get('state');
  assert.ok(state?.length>=40);
  const pending=sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_states').get();
  assert.ok(pending.verifier_ciphertext.length>40);
  assert.equal(pending.verifier_ciphertext.includes(authUrl.searchParams.get('code_challenge')),false);
  assert.ok(!sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants').get());
  const request=new Request('https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback?code=samplecode&state='+state);
  const connected=await completePluginOAuth(env,request,fetcher);
  assert.equal(connected.registered_tools,1);
  const installed=sqlite.prepare('SELECT * FROM agentsam_plugin_installations WHERE plugin_id=?').get(pluginId);
  assert.equal(installed.setup_status,'connected');
  assert.equal(installed.enabled,1);
  assert.equal(installed.health_status,'unknown');
  assert.equal(sqlite.prepare("SELECT count(*) n FROM agentsam_plugin_health_checks WHERE plugin_id=? AND account_id=? AND check_kind='mcp_ping' AND status='healthy'").get(pluginId,accountId).n,1);
  const registered=sqlite.prepare('SELECT * FROM agentsam_tools WHERE plugin_key=?').all(pluginKey);
  assert.equal(registered.length,1);
  assert.equal(registered[0].tool_key,'brand.get_context');
  assert.equal(registered[0].requires_approval,0);
  assert.equal(registered[0].account_id,accountId);
  assert.equal(registered[0].plugin_id,pluginId);
  const grant=sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants').get();
  assert.ok(grant.credentials_ciphertext);
  assert.ok(!grant.credentials_ciphertext.includes(token));
  assert.ok(!grant.credentials_ciphertext.includes('test-refresh'));
  const used=await getRemotePluginToken(env,accountId,pluginId,fetcher);
  assert.equal(used.token,token);
  const result=await runRemotePluginTool(env,accountId,registered[0],{},fetcher);
  assert.deepEqual(result,{ok:true,tool:'brand.get_context'});
  const runtime=await createLocalStudioPluginRuntime(env,accountId,{
    mcpFetch:fetcher,
    authorizeTool:({tool})=>({allowed:tool.account_id===accountId}),
    requireApproval:()=>false,
  });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_plugin_installations WHERE plugin_id='plg_cloudflare_runtime'").get().n,0);
  const runtimeResult=await runtime.execute('brand.get_context',{}, {accountId});
  assert.deepEqual(runtimeResult,{ok:true,tool:'brand.get_context'});
  const toolHealth=sqlite.prepare(`SELECT check_kind,check_source,status FROM agentsam_plugin_health_checks
    WHERE plugin_id=? AND account_id=? AND check_kind='tool_execution' ORDER BY started_at DESC LIMIT 1`).get(pluginId,accountId);
  assert.deepEqual({...toolHealth},{check_kind:'tool_execution',check_source:'tool_call',status:'healthy'});

  assert.ok(calls.some(c=>c.href===endpoint&&JSON.parse(c.init.body).method==='tools/call'));
  assert.ok(calls.filter(c=>c.href.includes('/oauth/')||c.href===endpoint).every(c=>c.init.redirect==='manual'));

  await assert.rejects(completePluginOAuth(env,request,fetcher),/plugin_oauth_state_invalid/);
  await assert.rejects(getRemotePluginToken(env,'au_another',pluginId,fetcher),/plugin_installation_not_found/);
  const catalog=await listCatalogForAccount(env,accountId);
  const listed=catalog.platformPlugins.find(row=>row.pluginKey===pluginKey);
  assert.equal(listed.setupStatus,'connected');
  assert.equal(listed.connectable,true);
  const disconnected=await disconnectPublicPlugin(env,accountId,pluginId);
  assert.equal(disconnected.disconnected,true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_tools WHERE plugin_key=?').get(pluginKey).count,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_plugin_oauth_grants WHERE revoked_at IS NULL').get().count,0);
  assert.equal(sqlite.prepare('SELECT setup_status FROM agentsam_plugin_installations').get().setup_status,'unconfigured');
  sqlite.close();
});
test('an existing OAuth grant can register a newly published plugin tool without a second authorization',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const options={metadata,tools:[fakeTool,sharedTool]};
  const {fetcher,calls}=mockFetcher(options);
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  await completePluginOAuth(env,new Request(callbackUrl+'?code=initial&state='+state),fetcher);

  const workspaceTool={
    name:'brand.workspace.build',title:'Brand workspace',description:'Build canonical brand workspace context',
    inputSchema:{type:'object',properties:{brandSlug:{type:'string'}}},
    annotations:{readOnlyHint:true,destructiveHint:false},
    _meta:{securitySchemes:[{type:'oauth2',scopes:[scope]}]},
  };
  options.metadata={...metadata,tools:['brand.get_context','brand.workspace.build'],tool_count:2,
    tool_permissions:[...metadata.tool_permissions,{id:'brand.workspace.build',title:'Brand workspace',scopes:[scope],read_only:true,requires_approval:false}]};
  options.tools=[fakeTool,workspaceTool];
  setDefinition(sqlite,options.metadata);

  const registered=await ensureRemotePluginToolRegistered(env,accountId,pluginId,'brand.workspace.build',fetcher);
  assert.deepEqual(registered,{plugin_key:pluginKey,tool_name:'brand.workspace.build',registered:true});
  const row=sqlite.prepare("SELECT * FROM agentsam_tools WHERE plugin_key=? AND tool_key=?")
    .get(pluginKey,'brand.workspace.build');
  assert.ok(row);
  assert.equal(row.account_id,accountId);
  assert.equal(row.requires_approval,0);
  assert.equal(row.requires_confirmation,0);
  assert.equal(row.connector_access_class,'read');
  assert.deepEqual(JSON.parse(row.handler_config).required_scopes,[scope]);
  assert.deepEqual(await runRemotePluginTool(env,accountId,row,{},fetcher),
    {ok:true,tool:'brand.workspace.build'});
  assert.equal(calls.filter(call=>call.href.endsWith('/oauth/register')).length,1);
  assert.equal(calls.filter(call=>call.href.endsWith('/oauth/studio/handoff')).length,1);
  sqlite.close();
});

test('lazy tool registration cannot elevate an existing OAuth grant to new write scopes',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const options={metadata,tools:[fakeTool,sharedTool]};
  const {fetcher}=mockFetcher(options);
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  await completePluginOAuth(env,new Request(callbackUrl+'?code=initial&state='+state),fetcher);

  const writeTool={
    name:'brand.workspace.write',title:'Write brand workspace',
    inputSchema:{type:'object',properties:{}},
    annotations:{readOnlyHint:false,destructiveHint:true},
    _meta:{securitySchemes:[{type:'oauth2',scopes:['brand:write']}]},
  };
  options.metadata={...metadata,tools:['brand.get_context','brand.workspace.write'],tool_count:2,
    oauth_scopes:['brand:read','brand:write'],read_only_scopes:['brand:read'],
    tool_permissions:[...metadata.tool_permissions,
      {id:'brand.workspace.write',title:'Write brand workspace',scopes:['brand:write'],read_only:false,requires_approval:true}]};
  options.tools=[writeTool];
  setDefinition(sqlite,options.metadata);
  options.scopesSupported=['brand:read','brand:write'];

  await assert.rejects(
    ensureRemotePluginToolRegistered(env,accountId,pluginId,'brand.workspace.write',fetcher),
    /plugin_oauth_no_authorized_tools/,
  );
  assert.equal(sqlite.prepare("SELECT id FROM agentsam_tools WHERE plugin_key=? AND tool_key=?")
    .get(pluginKey,'brand.workspace.write'),undefined);
  sqlite.close();
});

test('lazy tool registration never re-enables a tool the account disabled',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const options={metadata,tools:[fakeTool,sharedTool]};
  const {fetcher}=mockFetcher(options);
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  await completePluginOAuth(env,new Request(callbackUrl+'?code=initial&state='+state),fetcher);
  sqlite.prepare("UPDATE agentsam_tools SET is_active=0 WHERE plugin_key=? AND tool_key=?")
    .run(pluginKey,'brand.get_context');

  await assert.rejects(
    ensureRemotePluginToolRegistered(env,accountId,pluginId,'brand.get_context',fetcher),
    /plugin_oauth_tool_disabled/,
  );
  assert.equal(sqlite.prepare("SELECT is_active FROM agentsam_tools WHERE plugin_key=? AND tool_key=?")
    .get(pluginKey,'brand.get_context').is_active,0);
  sqlite.close();
});

test('OAuth client registration carries only validated catalog publisher branding',async()=>{
  const {DB,sqlite}=dbFixture();
  setDefinition(sqlite,{...metadata,publisher_icon_url:origin+'/catalog/icons/agentsam.svg'});
  const catalog=mockFetcher();
  await beginPluginOAuth(envFor(DB),accountId,pluginId,{callbackUrl},catalog.fetcher);
  const registration=catalog.calls.find(c=>c.href.endsWith('/oauth/register'));
  assert.equal(JSON.parse(registration.init.body).logo_uri,origin+'/catalog/icons/agentsam.svg');
  sqlite.close();
});
test('OAuth and MCP use Workers-compatible manual redirects and never follow 3xx',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);const {fetcher}=mockFetcher();
  await assert.rejects(beginPluginOAuth(env,accountId,pluginId,{callbackUrl},async(url,init)=>{
    if(String(url).endsWith('/oauth/register')){
      assert.equal(init.redirect,'manual');
      return new Response(null,{status:302,headers:{location:'https://unexpected.example/authorize'}});
    }
    return fetcher(url,init);
  }),/plugin_oauth_redirect_rejected/);
  await assert.rejects(mcpRequest(endpoint,resource,token,'tools/list',{},async(_url,init)=>{
    assert.equal(init.redirect,'manual');
    return new Response(null,{status:307,headers:{location:'https://unexpected.example/mcp'}});
  }),/plugin_mcp_redirect_rejected/);
  sqlite.close();
});

test('OAuth refuses a different plugin identity for the already authenticated Studio account',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);const {fetcher}=mockFetcher({wrongOwner:true});
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  await assert.rejects(completePluginOAuth(env,
    new Request(callbackUrl+'?code=testcode&state='+state),fetcher),/plugin_oauth_identity_mismatch/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_plugin_oauth_grants WHERE revoked_at IS NULL').get().count,0);
  sqlite.close();
});

test('OAuth refuses a mismatched resource audience without enabling the plugin',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},mockFetcher().fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  const request=new Request('https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback?code=samplecode&state='+state);
  await assert.rejects(completePluginOAuth(env,request,mockFetcher({wrongAudience:true}).fetcher),/plugin_oauth_identity_mismatch/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_tools WHERE plugin_key=?').get(pluginKey).count,0);
  assert.equal(sqlite.prepare('SELECT setup_status FROM agentsam_plugin_installations').get().setup_status,'unconfigured');
  sqlite.close();
});
test('Campaign write tools run after the user grants the write scope without a per-call approval',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const campaignEndpoint=origin+'/mcp/campaign';
  const campaign={
    ...metadata,plugin_key:'agentsam-campaign',display_name:'AgentSam Campaign',
    endpoint_url:campaignEndpoint,
    tools:['campaign.get_context','campaign.brief.save'],
    tool_count:2,oauth_scopes:['campaign:brief:write','campaign:read'],
    read_only_scopes:['campaign:read'],
    tool_permissions:[
      {id:'campaign.get_context',title:'Get campaign context',scopes:['campaign:read'],read_only:true,requires_approval:false},
      {id:'campaign.brief.save',title:'Save campaign brief',scopes:['campaign:brief:write'],read_only:false,requires_approval:true},
    ],
  };
  setDefinition(sqlite,campaign);
  const availableTools=campaign.tool_permissions.map(permission=>({
    name:permission.id,title:permission.title,inputSchema:{type:'object',properties:{}},
    annotations:{readOnlyHint:permission.read_only},
    _meta:{securitySchemes:[{type:'oauth2',scopes:permission.scopes}]},
  }));
  const readOnly=mockFetcher({metadata:campaign,tools:availableTools,scopes:['campaign:read']});
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},readOnly.fetcher);
  assert.equal(new URL(started.authorize_url).searchParams.get('scope'),'campaign:read');
  await completePluginOAuth(env,new Request('https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback?code=one&state='+new URL(started.authorize_url).searchParams.get('state')),readOnly.fetcher);
  assert.deepEqual(sqlite.prepare('SELECT tool_key FROM agentsam_tools WHERE plugin_key=?').all('agentsam-campaign').map(r=>r.tool_key),['campaign.get_context']);
  const elevated=mockFetcher({metadata:campaign,tools:availableTools,scopes:['campaign:read','campaign:brief:write']});
  const elevatedStart=await beginPluginOAuth(env,accountId,pluginId,{allowWrites:true,callbackUrl},elevated.fetcher);
  assert.equal(new URL(elevatedStart.authorize_url).searchParams.get('scope'),'campaign:brief:write campaign:read');
  await completePluginOAuth(env,new Request('https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback?code=two&state='+new URL(elevatedStart.authorize_url).searchParams.get('state')),elevated.fetcher);
  const write=sqlite.prepare("SELECT * FROM agentsam_tools WHERE tool_key='campaign.brief.save' AND plugin_key=?").get('agentsam-campaign');
  assert.equal(write.requires_approval,0);
  assert.equal(write.requires_confirmation,0);
  assert.equal(write.connector_access_class,'write');
  const allowed=await createLocalStudioPluginRuntime(env,accountId,{
    mcpFetch:elevated.fetcher,authorizeTool:()=>({allowed:true}),
  });
  const result=await allowed.execute('campaign.brief.save',{}, {accountId});
  assert.deepEqual(result,{ok:true,tool:'campaign.brief.save'});
  sqlite.close();
});

test('disconnecting one remote plugin preserves another plugin grant and its tools',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const otherPluginId='plg_campaign';
  const otherPluginKey='agentsam-campaign';
  sqlite.prepare(`INSERT INTO agentsam_plugins(
    id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category,composer_visible
  ) VALUES (?,?,'connections',?,'mcp','AgentSam Campaign','remote_jsonrpc','oauth',?,'Productivity',0)`).run(
    otherPluginId,otherPluginKey,otherPluginKey,endpoint
  );
  setDefinition(sqlite,{...metadata,plugin_key:otherPluginKey},otherPluginId);
  sqlite.prepare("INSERT INTO agentsam_plugin_installations(account_id,plugin_id,instance_key,enabled,composer_visible) VALUES(?,?,'catalog-v1',0,0)")
    .run(accountId,otherPluginId);
  const {fetcher}=mockFetcher();

  for(const id of [pluginId,otherPluginId]){
    const started=await beginPluginOAuth(env,accountId,id,{callbackUrl},fetcher);
    const state=new URL(started.authorize_url).searchParams.get('state');
    await completePluginOAuth(env,new Request(callbackUrl+'?code=code-'+id+'&state='+state),fetcher);
  }

  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants WHERE account_id=?').get(accountId).n,2);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE account_id=? AND plugin_key=?').get(accountId,pluginKey).n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE account_id=? AND plugin_key=?').get(accountId,otherPluginKey).n,1);

  await disconnectPublicPlugin(env,accountId,pluginId);

  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants WHERE account_id=? AND plugin_id=? AND revoked_at IS NULL').get(accountId,pluginId).n,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE account_id=? AND plugin_key=?').get(accountId,pluginKey).n,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants WHERE account_id=? AND plugin_id=? AND revoked_at IS NULL').get(accountId,otherPluginId).n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE account_id=? AND plugin_key=?').get(accountId,otherPluginKey).n,1);
  const otherInstall=sqlite.prepare('SELECT enabled,setup_status FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=?').get(accountId,otherPluginId);
  assert.equal(otherInstall.enabled,1);
  assert.equal(otherInstall.setup_status,'connected');
  sqlite.close();
});

test('disconnect cancels an OAuth callback already exchanging its code',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const {fetcher}=mockFetcher();
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  let signalTokenRequest;
  let releaseTokenRequest;
  const tokenRequestStarted=new Promise(resolve=>{signalTokenRequest=resolve;});
  const tokenRequestGate=new Promise(resolve=>{releaseTokenRequest=resolve;});
  const delayedFetcher=async(url,init={})=>{
    if(String(url)===origin+'/oauth/token'){
      signalTokenRequest();
      await tokenRequestGate;
    }
    return fetcher(url,init);
  };
  const callback=completePluginOAuth(
    env,new Request(callbackUrl+'?code=late-code&state='+state),delayedFetcher
  );
  await tokenRequestStarted;
  await disconnectPublicPlugin(env,accountId,pluginId);
  releaseTokenRequest();

  await assert.rejects(callback,/plugin_oauth_state_cancelled/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants WHERE account_id=? AND plugin_id=? AND revoked_at IS NULL').get(accountId,pluginId).n,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE account_id=? AND plugin_key=?').get(accountId,pluginKey).n,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_states WHERE account_id=? AND plugin_id=?').get(accountId,pluginId).n,0);
  sqlite.close();
});

test('concurrent remote MCP refreshes commit one rotated credential without overwriting the winner',{timeout:10000},async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const initial=mockFetcher();
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},initial.fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  await completePluginOAuth(env,new Request(callbackUrl+'?code=initial&state='+state),initial.fetcher);
  sqlite.prepare('UPDATE agentsam_plugin_oauth_grants SET expires_at=0 WHERE account_id=? AND plugin_id=?')
    .run(accountId,pluginId);

  let refreshCalls=0;
  let signalBoth;
  const bothRefreshesStarted=new Promise(resolve=>{signalBoth=resolve;});
  let releaseFirst;
  let releaseSecond;
  const firstGate=new Promise(resolve=>{releaseFirst=resolve;});
  const secondGate=new Promise(resolve=>{releaseSecond=resolve;});
  const concurrentFetcher=async(url,init={})=>{
    if(String(url)===origin+'/oauth/token' && new URLSearchParams(init.body||'').get('grant_type')==='refresh_token'){
      const call=++refreshCalls;
      if(call===2)signalBoth();
      await (call===1?firstGate:secondGate);
      return new Response(JSON.stringify({
        access_token:'rotated_access_token_'+call+'_long_enough',
        refresh_token:'rotated_refresh_token_'+call+'_long_enough',
        scope,expires_in:3600,
      }),{status:200,headers:{'content-type':'application/json'}});
    }
    return initial.fetcher(url,init);
  };

  const first=getRemotePluginToken(env,accountId,pluginId,concurrentFetcher);
  const second=getRemotePluginToken(env,accountId,pluginId,concurrentFetcher);
  // Give both callers a chance to reach the provider. A second caller may
  // observe the committed winner instead of issuing a duplicate refresh; both
  // paths must converge without leaving an unresolved gate.
  await Promise.race([bothRefreshesStarted, new Promise(resolve => setTimeout(resolve, 100))]);
  releaseFirst();
  // Provider arrival order is not necessarily JavaScript invocation order.
  // Wait for the released provider call to commit before releasing its peer.
  // Always release the peer on failure so the fixture cannot deadlock CI.
  try {
    await Promise.race([first, second]);
  } finally {
    releaseSecond();
  }
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(firstResult.token,secondResult.token);
  assert.ok(refreshCalls >= 1 && refreshCalls <= 2);
  assert.equal(firstResult.token,'rotated_access_token_1_long_enough');
  const stored=await getRemotePluginToken(env,accountId,pluginId,initial.fetcher);
  assert.equal(stored.token,firstResult.token);
  sqlite.close();
});


function seedAgentPolicy(sqlite, mode='ask') {
  sqlite.exec("CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,approval_mode TEXT,terminal_enabled INTEGER DEFAULT 1,mcp_enabled INTEGER DEFAULT 1,network_enabled INTEGER DEFAULT 1,max_tool_risk TEXT DEFAULT 'high',rules_json TEXT DEFAULT '{}')");
  sqlite.prepare("INSERT INTO agentsam_account_policy(account_id,approval_mode) VALUES(?,?)").run(accountId,mode);
}

test('connected agent discovery and dispatch reuse the same OAuth grant even in Ask account policy', async t=>{
  const {DB,sqlite}=dbFixture();t.after(()=>sqlite.close());
  const env=envFor(DB), {fetcher,calls}=mockFetcher();
  seedAgentPolicy(sqlite);
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  await completePluginOAuth(env,new Request(callbackUrl+'?code=fixture&state='+new URL(started.authorize_url).searchParams.get('state')),fetcher);
  let approvalCalls=0;
  const options={agentToolsOnly:true,enforceAccountPolicy:true,mcpFetch:fetcher,materializeCloudflare:false,
    authorizeTool:()=>true,requireApproval:()=>{approvalCalls++;return false;}};
  const runtime=await createLocalStudioPluginRuntime(env,accountId,options);
  const found=await searchConnectedAgentTools(runtime,'brand');
  assert.deepEqual(found.tools.map(tool=>tool.tool_key),['brand.get_context']);
  assert.equal(found.state,'registered_connected_not_execution_verified');
  assert.equal(JSON.stringify(found).includes(token),false);
  assert.equal((await searchConnectedAgentTools(runtime,'brand',()=>false)).total,0);
  assert.deepEqual(await runtime.execute('brand.get_context',{}, {accountId}),{ok:true,tool:'brand.get_context'});
  assert.equal(approvalCalls,0);
  assert.equal(calls.filter(call=>call.href.endsWith('/oauth/token')).length,1);
  const foreign=await createLocalStudioPluginRuntime(env,'au_foreign',options);
  assert.equal((await searchConnectedAgentTools(foreign,'brand')).total,0);
  sqlite.prepare("UPDATE agentsam_account_policy SET mcp_enabled=0 WHERE account_id=?").run(accountId);
  const disabled=await createLocalStudioPluginRuntime(env,accountId,options);
  assert.equal((await searchConnectedAgentTools(disabled,'brand')).total,0);
  assert.throws(()=>disabled.execute('brand.get_context',{}),/agentsam_tool_not_found/);
  sqlite.prepare("UPDATE agentsam_account_policy SET mcp_enabled=1 WHERE account_id=?").run(accountId);
  await disconnectPublicPlugin(env,accountId,pluginId);
  const revoked=await createLocalStudioPluginRuntime(env,accountId,options);
  assert.equal((await searchConnectedAgentTools(revoked,'brand')).total,0);
});

test('connected Cloudflare agent can discover and search provider operations using the single saved grant', async t=>{
  const {DB,sqlite}=dbFixture();t.after(()=>sqlite.close());
  const env=envFor(DB), clientId='fixture-cloudflare-client';
  const cfAccount='a'.repeat(32);
  seedAgentPolicy(sqlite);
  sqlite.prepare("INSERT INTO agentsam_plugins(id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run('plg_cloudflare_owner','cloudflare','connections','cloudflare','oauth','Cloudflare','http_rest','oauth','https://api.cloudflare.com/client/v4','Developer Platform');
  sqlite.prepare('UPDATE agentsam_plugins SET config_json=? WHERE id=?').run(JSON.stringify({
    oauth_client_id:clientId,oauth_authority:'cloudflare',token_auth_method:'none_pkce',
    callback_url:'https://agentsam.inneranimalmedia.com/api/connections/cloudflare/callback',
  }),'plg_cloudflare_owner');
  const {plugin,installation}=await ensurePluginOAuthInstallation(env,{accountId,pluginKey:'cloudflare',providerKey:'cloudflare',instanceKey:cfAccount,providerAccountId:cfAccount});
  const expiresAt=Math.floor(Date.now()/1000)+3600;
  await savePluginOAuthGrant(env,{accountId,pluginId:plugin.id,installationId:installation.id,
    grantKind:'provider',providerKey:'cloudflare',providerAccountId:cfAccount,clientId,
    credentials:{access_token:'fixture-cf-token',refresh_token:'fixture-cf-refresh',expires_at:expiresAt},
    scopes:['workers-scripts.read'],expiresAt});
  const fetcher=async url=>{
    assert.equal(String(url),'https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.json');
    return Response.json({paths:{'/accounts/{account_id}/workers/scripts':{get:{operationId:'workers-list',summary:'List workers'},post:{operationId:'workers-create',summary:'Create workers'}}}});
  };
  let approvalCalls=0;
  const options={agentToolsOnly:true,enforceAccountPolicy:true,mcpFetch:fetcher,
    authorizeTool:()=>true,requireApproval:()=>{approvalCalls++;return false;}};
  const runtime=await createLocalStudioPluginRuntime(env,accountId,options);
  const discovery=await searchConnectedAgentTools(runtime,'cloudflare');
  assert.equal(discovery.total,3);
  assert.ok(discovery.tools.some(tool=>tool.tool_key==='cloudflare-api-runtime.execute'));
  assert.equal(JSON.stringify(discovery).includes('fixture-cf-token'),false);
  const result=await runtime.execute('cloudflare-api-runtime.search',{query:'workers'}, {accountId});
  assert.equal(result.grant.account_id,cfAccount);
  assert.deepEqual(result.results.map(row=>row.method),['GET']);
  assert.equal(approvalCalls,0);
  await revokePluginOAuthGrant(env,accountId,installation.id);
  const revoked=await createLocalStudioPluginRuntime(env,accountId,{...options,materializeCloudflare:false});
  assert.equal((await searchConnectedAgentTools(revoked,'cloudflare')).total,0);
});

test('InnerAnimalMedia OAuth does not recreate canonical GitHub tool shadows', async ()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const iam={...metadata,plugin_key:'inneranimalmedia-mcp-server',tool_permissions:[]};
  setDefinition(sqlite,iam);
  const legacy={...fakeTool,name:'agentsam_github_repo_list'};
  const ping={...fakeTool,name:'agentsam_ping'};
  const {fetcher,calls}=mockFetcher({metadata:iam,tools:[legacy,ping]});
  const started=await beginPluginOAuth(env,accountId,pluginId,{callbackUrl},fetcher);
  const state=new URL(started.authorize_url).searchParams.get('state');
  const connected=await completePluginOAuth(env,new Request(callbackUrl+'?code=selected&state='+state),fetcher);
  assert.equal(connected.registered_tools,1);
  const rows=sqlite.prepare('SELECT tool_key,plugin_id FROM agentsam_tools WHERE plugin_key=?').all(iam.plugin_key);
  assert.equal(rows.length,1);
  assert.equal(rows[0].tool_key,'agentsam_ping');
  assert.equal(rows[0].plugin_id,pluginId);
  const before=calls.length;
  await assert.rejects(ensureRemotePluginToolRegistered(env,accountId,pluginId,legacy.name,fetcher),/github_use_connected_provider/);
  await assert.rejects(runRemotePluginTool(env,accountId,{plugin_key:iam.plugin_key,tool_key:legacy.name},{},fetcher),/github_use_connected_provider/);
  assert.equal(calls.length,before);
  sqlite.close();
});

test('official Cloudflare catalog entry connects directly, records returned scopes, and isolates installations',async()=>{
  const {DB,sqlite}=dbFixture();const env=envFor(DB);
  const issuer='https://mcp.cloudflare.com', resource=issuer+'/mcp';
  const requested=['user:read','account:read'];
  const advertised=[...requested,...Array.from({length:403},(_,index)=>'api:scope'+index)];
  sqlite.exec(readFileSync(new URL('../../../scripts/registry/register-cloudflare-api-mcp.sql',import.meta.url),'utf8'));
  const definition=sqlite.prepare("SELECT * FROM agentsam_plugins WHERE plugin_key='cloudflare-api-mcp'").get();
  assert.equal(definition.endpoint_url,resource);
  assert.equal(definition.provider_key,'cloudflare_mcp');
  assert.equal(definition.settings_visible,1);
  assert.equal(definition.plugin_kind,'mcp');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants WHERE plugin_id=?').get(definition.id).n,0);
  sqlite.prepare("INSERT INTO agentsam_plugin_installations(account_id,plugin_id,instance_key,enabled) VALUES (?,?,'catalog-v1',0)").run(accountId,definition.id);
  let returned=[...requested,'api:scope402'],tokenRequests=0;
  const fetcher=async(url,init={})=>{
    url=String(url);
    let result;
    if(url===issuer+'/.well-known/oauth-protected-resource/mcp')result={resource,authorization_servers:[issuer],scopes_supported:requested};
    else if(url===issuer+'/.well-known/oauth-authorization-server')result={issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',registration_endpoint:issuer+'/register',code_challenge_methods_supported:['S256'],grant_types_supported:['authorization_code','refresh_token'],token_endpoint_auth_methods_supported:['none'],scopes_supported:advertised};
    else if(url===issuer+'/register')result={client_id:'cf_fixture_client_id',token_endpoint_auth_method:'none'};
    else if(url===issuer+'/token'){tokenRequests++;result={access_token:token,refresh_token:'fixture-refresh',scope:returned.join(' '),expires_in:3600};}
    else if(url===resource){
      const rpc=JSON.parse(init.body);
      assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+token);
      if(rpc.method==='initialize')result={jsonrpc:'2.0',id:rpc.id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'Cloudflare MCP fixture',version:'1'}}};
      else if(rpc.method==='notifications/initialized')return new Response(null,{status:202});
      else if(rpc.method==='tools/list')result={jsonrpc:'2.0',id:rpc.id,result:{tools:[{name:'whoami',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true}}]}};
      else throw Error('unexpected RPC '+rpc.method);
    } else throw Error('unexpected OAuth origin '+url);
    return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json'}});
  };
  const start=()=>beginPluginOAuth(env,accountId,definition.id,{callbackUrl},fetcher);
  const callback=(started,iss)=>new Request(callbackUrl+'?code=fixture&state='+new URL(started.authorize_url).searchParams.get('state')+'&iss='+encodeURIComponent(iss));
  const first=await start();
  assert.equal(new URL(first.authorize_url).origin,issuer);
  assert.equal(new URL(first.authorize_url).searchParams.get('scope'),requested.join(' '));
  await assert.rejects(completePluginOAuth(env,callback(first,'https://other.example'),fetcher),/plugin_oauth_issuer_mismatch/);
  assert.equal(tokenRequests,0);
  const next=await start();
  const connected=await completePluginOAuth(env,callback(next,issuer),fetcher);
  assert.equal(connected.registered_tools,1);
  const stored=sqlite.prepare('SELECT scopes_json,issuer_url,resource_url FROM agentsam_plugin_oauth_grants WHERE account_id=? AND plugin_id=?').get(accountId,definition.id);
  assert.deepEqual(JSON.parse(stored.scopes_json),returned);
  assert.equal(stored.issuer_url,issuer);assert.equal(stored.resource_url,resource);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE plugin_key=? AND account_id=?').get(definition.plugin_key,accountId).n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE plugin_key=? AND account_id<>?').get(definition.plugin_key,accountId).n,0);
  returned=['unadvertised:admin'];
  const invalid=await start();
  await assert.rejects(completePluginOAuth(env,callback(invalid,issuer),fetcher),/plugin_oauth_scope_mismatch/);
  assert.deepEqual(JSON.parse(sqlite.prepare('SELECT scopes_json FROM agentsam_plugin_oauth_grants WHERE account_id=? AND plugin_id=?').get(accountId,definition.id).scopes_json),[...requested,'api:scope402']);
  sqlite.close();
});
