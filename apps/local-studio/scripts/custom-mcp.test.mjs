import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {registerCustomMcp,removeCustomMcp,renameCustomMcp,checkMcpHealth,customMcpKey} from '../backend/worker/custom-mcp.js';
import {listCatalogForAccount,installFromCatalog,removeCatalogInstallation} from '../backend/worker/plugin-discovery.js';
import {beginPluginOAuth,completePluginOAuth,runRemotePluginTool} from '../backend/worker/plugin-oauth.js';
import {discoverMcpAuth,publicHttpsUrl} from '../backend/worker/mcp-discovery.js';

const SERVER='https://mcp.thirdparty.example';          // the MCP server (resource)
const AS='https://auth.thirdparty.example';             // a DIFFERENT origin authorization server
const ENDPOINT=SERVER+'/v1/mcp';
const A='au_alpha',B='au_bravo';
const callbackUrl='https://agentsam.inneranimalmedia.com/api/plugins/oauth/callback';
const token='tok_'+'x'.repeat(30);

function fixture() {
  const sqlite=new DatabaseSync(':memory:');
  for(const f of ['0001_agentsam_plugin_runtime.sql','0022_agentsam_plugin_registry.sql','0023_agentsam_plugin_install_health.sql','20261202_plugin_built_in_and_categories.sql'])
    sqlite.exec(readFileSync(new URL('../../../migrations/d1/'+f,import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../backend/migrations/1348_agentsam_public_plugin_oauth.sql',import.meta.url),'utf8'));
  sqlite.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,display_name TEXT)');
  sqlite.exec(`CREATE TABLE user_oauth_tokens (
    account_id TEXT,provider TEXT,account_identifier TEXT,scopes TEXT,is_active INTEGER,revoked_at INTEGER,
    oauth_owner TEXT,oauth_client_id TEXT,metadata_json TEXT,access_token_encrypted TEXT,refresh_token_encrypted TEXT,
    expires_at INTEGER,created_at INTEGER DEFAULT (unixepoch()),updated_at INTEGER DEFAULT (unixepoch()),
    last_refresh_at INTEGER,last_refresh_error_code TEXT,refresh_failure_count INTEGER DEFAULT 0,
    PRIMARY KEY(account_id,oauth_owner,provider,account_identifier)
  )`);
  sqlite.exec(readFileSync(new URL('../backend/migrations/1438_agentsam_plugin_oauth_unification.sql',import.meta.url),'utf8'));
  const DB={
    prepare(sql){const stmt=sqlite.prepare(sql);let params=[];const b={
      bind(...v){params=v;return b},first(){return stmt.get(...params)||null},
      all(){return {results:stmt.all(...params)}},
      run(){const r=stmt.run(...params);return {success:true,meta:{changes:r.changes}}}};return b},
    async batch(list){const out=[];sqlite.exec('BEGIN');
      try{for(const s of list)out.push(s.run());sqlite.exec('COMMIT')}catch(e){sqlite.exec('ROLLBACK');throw e}return out},
  };
  return {sqlite,env:{DB,VAULT_MASTER_KEY:'v1.'+Buffer.alloc(32,9).toString('base64')}};
}
function server(options={}) {
  const calls=[];
  const fetcher=async(url,init={})=>{
    const href=String(url);calls.push({href,init});
    const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
    if(href===SERVER+'/.well-known/oauth-protected-resource/v1/mcp')
      return options.noPrm?json({},404):json({resource:ENDPOINT,authorization_servers:[AS],scopes_supported:['mcp.read']});
    if(href===AS+'/.well-known/oauth-authorization-server')return json({
      issuer:AS,authorization_endpoint:AS+'/authorize',token_endpoint:AS+'/token',
      registration_endpoint:options.noDcr?undefined:AS+'/register',
      code_challenge_methods_supported:['S256'],grant_types_supported:['authorization_code','refresh_token'],
      token_endpoint_auth_methods_supported:['none']});
    if(href===AS+'/register')return json({client_id:'client_generic_123456'});
    if(href===AS+'/token')return json({access_token:token,refresh_token:'refresh_generic',expires_in:3600,scope:'mcp.read'});
    if(href===ENDPOINT){
      const rpc=JSON.parse(init.body);
      if(options.down)return new Response('no',{status:503});
      if(rpc.method==='initialize')return json({jsonrpc:'2.0',id:rpc.id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'x',version:'1'}}});
      if(rpc.method==='notifications/initialized')return new Response(null,{status:202});
      if(rpc.method==='tools/list')return json({jsonrpc:'2.0',id:rpc.id,result:{tools:[
        {name:'search',description:'Search',inputSchema:{type:'object'},annotations:{readOnlyHint:true}},
        {name:'create_item',description:'Create',inputSchema:{type:'object'}},
        {name:'no_schema'}]}});
      if(rpc.method==='tools/call')return json({jsonrpc:'2.0',id:rpc.id,result:{structuredContent:{ok:true,tool:rpc.params.name}}});
    }
    if(href.startsWith(SERVER+'/.well-known/')||href.startsWith(AS+'/.well-known/'))return json({},404);
    throw new Error('unexpected network destination '+href);
  };
  return {fetcher,calls};
}

test('standard discovery follows RFC 9728/8414 across origins and validates URLs',async()=>{
  const auth=await discoverMcpAuth(ENDPOINT,server().fetcher);
  assert.equal(auth.resource,ENDPOINT);
  assert.equal(auth.server.issuer,AS);
  assert.equal(auth.server.registration,AS+'/register');
  assert.deepEqual(auth.scopes,['mcp.read']);
  for(const bad of ['http://x.example/mcp','https://localhost/mcp','https://127.0.0.1/mcp','https://10.0.0.5/mcp',
    'https://intranet/mcp','https://u:p@x.example/mcp','https://x.example/mcp#f','not a url'])
    assert.throws(()=>publicHttpsUrl(bad),/mcp_url_invalid/,bad);
  await assert.rejects(discoverMcpAuth(ENDPOINT,server({noPrm:true}).fetcher),/mcp_auth_discovery_failed/);
  await assert.rejects(discoverMcpAuth(ENDPOINT,server({noDcr:true}).fetcher),/plugin_oauth_registration_unsupported/);
});

test('a pasted URL becomes an account-owned definition and connects with generic tools',async()=>{
  const {sqlite,env}=fixture();const {fetcher,calls}=server();
  const added=await registerCustomMcp(env,A,{name:'Thirdparty',url:ENDPOINT,authMode:'oauth',riskAcknowledged:true},fetcher);
  assert.equal(added.pluginKey,await customMcpKey(A,ENDPOINT));
  const def=sqlite.prepare('SELECT * FROM agentsam_plugins WHERE id=?').get(added.pluginId);
  assert.equal(def.plugin_kind,'mcp');assert.equal(def.endpoint_url,ENDPOINT);
  assert.equal(sqlite.prepare('SELECT account_id FROM agentsam_plugin_installations WHERE plugin_id=?').get(added.pluginId).account_id,A);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('agentsam_plugins') WHERE name='owner_account_id'").get().n,0);
  // Visible to its owner only.
  const mine=(await listCatalogForAccount(env,A)).platformPlugins.find(p=>p.pluginKey===added.pluginKey);
  assert.ok(mine&&mine.custom&&mine.connectable);
  assert.equal((await listCatalogForAccount(env,B)).platformPlugins.some(p=>p.pluginKey===added.pluginKey),false);
  await assert.rejects(installFromCatalog(env,B,added.pluginKey),/plugin_catalog_entry_not_found/);
  await assert.rejects(removeCustomMcp(env,B,added.pluginId),/plugin_installation_not_found/);
  await assert.rejects(renameCustomMcp(env,B,added.pluginId,'hijack'),/plugin_installation_not_found/);

  const started=await beginPluginOAuth(env,A,added.pluginId,{callbackUrl},fetcher);
  const url=new URL(started.authorize_url);
  assert.equal(url.origin,AS);
  assert.equal(url.searchParams.get('resource'),ENDPOINT);
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.equal(url.searchParams.has('login_hint'),false); // no Studio identity leaves the app
  assert.equal(calls.some(c=>/handoff/.test(c.href)),false);
  const done=await completePluginOAuth(env,new Request(callbackUrl+'?code=abc&state='+url.searchParams.get('state')),fetcher);
  assert.equal(done.registered_tools,2); // 'no_schema' is skipped
  const tools=Object.fromEntries(sqlite.prepare('SELECT * FROM agentsam_tools WHERE plugin_key=?').all(added.pluginKey).map(t=>[t.tool_key,t]));
  assert.equal(tools.search.requires_approval,0);assert.equal(tools.search.connector_access_class,'read');
  assert.equal(tools.create_item.requires_approval,1);assert.equal(tools.create_item.risk_level,'high');
  assert.equal(JSON.parse(tools.search.handler_config).generic,true);
  assert.deepEqual(await runRemotePluginTool(env,A,tools.search,{},fetcher),{ok:true,tool:'search'});
  assert.equal(sqlite.prepare('SELECT setup_status,health_status FROM agentsam_plugin_installations WHERE account_id=?').get(A).setup_status,'connected');

  const health=await checkMcpHealth(env,A,added.pluginId,fetcher);
  assert.equal(health.status,'unknown');assert.equal(health.executionVerified,false);assert.equal(health.toolCount,3);
  assert.equal(sqlite.prepare('SELECT status FROM agentsam_plugin_health_checks').get().status,'healthy');
  const down=await checkMcpHealth(env,A,added.pluginId,server({down:true}).fetcher);
  assert.equal(down.status,'unreachable');
  assert.equal(sqlite.prepare('SELECT health_status,consecutive_failures FROM agentsam_plugin_installations WHERE account_id=?').get(A).health_status,'unreachable');

  assert.equal((await renameCustomMcp(env,A,added.pluginId,'Renamed')).name,'Renamed');
  await removeCustomMcp(env,A,added.pluginId);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_plugins WHERE plugin_key=?").get(added.pluginKey).n,0);
  for(const table of ['agentsam_plugin_installations','agentsam_plugin_oauth_grants'])
    assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id=?`).get(A).n,0,table);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_tools WHERE plugin_key=?').get(added.pluginKey).n,0);
});

test('registering is idempotent per account and refuses non-OAuth or private servers',async()=>{
  const {sqlite,env}=fixture();const {fetcher}=server();
  const first=await registerCustomMcp(env,A,{url:ENDPOINT,authMode:'oauth',riskAcknowledged:true},fetcher);
  const second=await registerCustomMcp(env,A,{url:ENDPOINT,authMode:'oauth',riskAcknowledged:true},fetcher);
  assert.equal(first.pluginId,second.pluginId);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_plugins WHERE json_extract(metadata_json,'$.custom_mcp')=1 AND plugin_key=?").get(first.pluginKey).n,1);
  const other=await registerCustomMcp(env,B,{url:ENDPOINT,authMode:'oauth',riskAcknowledged:true},fetcher);
  assert.notEqual(other.pluginKey,first.pluginKey); // per-account keys never collide
  await assert.rejects(registerCustomMcp(env,A,{url:'https://localhost/mcp',riskAcknowledged:true},fetcher),/mcp_url_invalid/);
  await assert.rejects(registerCustomMcp(env,A,{url:ENDPOINT,authMode:'oauth',riskAcknowledged:true},server({noPrm:true}).fetcher),/mcp_auth_discovery_failed/);
});

test('no-auth and optional-auth MCPs connect through the same plugin registry and tunnel metadata',async()=>{
  const {sqlite,env}=fixture();
  const {fetcher}=server({noPrm:true});
  await assert.rejects(registerCustomMcp(env,A,{url:ENDPOINT,authMode:'none'},fetcher),/mcp_risk_acknowledgement_required/);
  const added=await registerCustomMcp(env,A,{name:'Local tunnel',url:ENDPOINT,authMode:'none',connectionMode:'tunnel',riskAcknowledged:true},fetcher);
  assert.equal(added.status,'connected');
  assert.equal(added.authType,'none');
  assert.equal(added.connectionMode,'tunnel');
  assert.equal(added.registeredTools,2);
  const definition=sqlite.prepare('SELECT auth_type,metadata_json FROM agentsam_plugins WHERE id=?').get(added.pluginId);
  assert.equal(definition.auth_type,'none');
  assert.equal(JSON.parse(definition.metadata_json).identity_mode,'none');
  assert.equal(JSON.parse(definition.metadata_json).connection_mode,'tunnel');
  const installation=sqlite.prepare('SELECT setup_status,enabled,health_status FROM agentsam_plugin_installations WHERE plugin_id=? AND account_id=?').get(added.pluginId,A);
  assert.equal(installation.setup_status,'connected');
  assert.equal(installation.enabled,1);
  assert.equal(installation.health_status,'unknown');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants WHERE plugin_id=?').get(added.pluginId).n,0);
  const tools=sqlite.prepare('SELECT * FROM agentsam_tools WHERE plugin_key=?').all(added.pluginKey);
  assert.equal(tools.length,2);
  assert.equal(tools.find(tool=>tool.tool_key==='search').requires_approval,0);
  assert.equal(tools.find(tool=>tool.tool_key==='create_item').requires_approval,1);
  assert.deepEqual(await runRemotePluginTool(env,A,tools.find(tool=>tool.tool_key==='search'),{},fetcher),{ok:true,tool:'search'});
  const optional=await registerCustomMcp(env,B,{url:ENDPOINT,authMode:'optional',riskAcknowledged:true},fetcher);
  assert.equal(optional.status,'connected');
  assert.equal(optional.authType,'none');
});

test('platform installs use D1 definitions and removal only touches the account installation',async()=>{
  const {sqlite,env}=fixture();
  sqlite.prepare(`INSERT INTO agentsam_plugins(id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category,composer_visible,settings_visible)
    VALUES ('plg_platform1','platform-mcp','connections','platform-mcp','mcp','Platform','remote_jsonrpc','oauth','https://plugins.example.org/mcp','x',1,1)`).run();
  const one=await installFromCatalog(env,A,'platform-mcp');
  assert.equal(one.status,'requires_connection');
  assert.equal(sqlite.prepare("SELECT instance_key FROM agentsam_plugin_installations WHERE account_id=?").get(A).instance_key,'catalog-v1');
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=1,setup_status='connected',secret_ref='grant-reference' WHERE account_id=?").run(A);
  assert.equal((await installFromCatalog(env,A,'platform-mcp')).pluginId,one.pluginId);
  const kept=sqlite.prepare('SELECT enabled,secret_ref FROM agentsam_plugin_installations WHERE account_id=?').get(A);
  assert.equal(kept.enabled,1);
  assert.equal(kept.secret_ref,'grant-reference');
  await assert.rejects(removeCatalogInstallation(env,A,one.pluginId),/plugin_remove_requires_disconnect/);
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='unconfigured',secret_ref=NULL WHERE account_id=?").run(A);
  await assert.rejects(installFromCatalog(env,A,'does-not-exist'),/plugin_catalog_entry_not_found/);
  assert.equal((await removeCatalogInstallation(env,A,one.pluginId)).removed,true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_plugins WHERE plugin_key='platform-mcp'").get().n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_installations WHERE account_id=?').get(A).n,0);
});
