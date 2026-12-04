import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {handleStudioMcpServer,ensureStudioMcpDefinition,STUDIO_MCP_PLUGIN_KEY} from '../backend/worker/studio-mcp-server.js';
import {registerCustomMcp} from '../backend/worker/custom-mcp.js';
import {listCatalogForAccount,installFromCatalog} from '../backend/worker/plugin-discovery.js';
import {beginPluginOAuth,completePluginOAuth,runRemotePluginTool} from '../backend/worker/plugin-oauth.js';
import {REMOTE_CONTROL_DEFAULT_SCOPES,REMOTE_CONTROL_SCOPES} from '../backend/worker/studio-mcp-remote-control.js';

const ORIGIN='https://studio.customer.example';
const ROUTES={endpoint:'/mcp',connect:'/oauth/mcp/connect',authorize:'/oauth/mcp/authorize',token:'/oauth/mcp/token',register:'/oauth/mcp/register',legacy:'/mcp-oauth'};
const A='au_alpha',B='au_bravo';
const callbackUrl=ORIGIN+'/api/plugins/oauth/callback';

function fixture() {
  const sqlite=new DatabaseSync(':memory:');
  for(const f of ['0001_agentsam_plugin_runtime.sql','0022_agentsam_plugin_registry.sql','0023_agentsam_plugin_install_health.sql','20261202_plugin_built_in_and_categories.sql'])
    sqlite.exec(readFileSync(new URL('../../../migrations/d1/'+f,import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('../backend/migrations/1348_agentsam_public_plugin_oauth.sql',import.meta.url),'utf8'));
  sqlite.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,display_name TEXT);
    CREATE TABLE agentsam_api_credentials(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,credential_hash TEXT NOT NULL UNIQUE,prefix TEXT NOT NULL,label TEXT NOT NULL,
      authority_type TEXT NOT NULL DEFAULT 'service',client_type TEXT NOT NULL DEFAULT 'ci',subject_type TEXT NOT NULL,subject_id TEXT NOT NULL,scopes_json TEXT NOT NULL DEFAULT '[]',
      max_files INTEGER,max_embed_chars INTEGER,allowed_embedding_profiles_json TEXT,created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),expires_at_unix INTEGER,
      revoked_at_unix INTEGER,last_used_at_unix INTEGER,minted_by TEXT,rotated_from TEXT);
    INSERT INTO accounts(id,email,display_name) VALUES ('${A}','alpha@example.test','Alpha'),('${B}','bravo@example.test','Bravo');
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT,client_name TEXT,project_type TEXT,status TEXT,
      tech_stack TEXT,design_system_version TEXT,launch_date TEXT,priority INTEGER,created_at TEXT,updated_at TEXT,account_id TEXT
    );
    CREATE TABLE IF NOT EXISTS agentsam_agent_run(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,source_client TEXT,surface TEXT,model_key TEXT,
      created_at_unix INTEGER,started_at_unix INTEGER,completed_at_unix INTEGER,latency_ms INTEGER,
      model_call_count INTEGER,tool_call_count INTEGER,input_tokens INTEGER,output_tokens INTEGER,cost_usd REAL,error_code TEXT
    );
    CREATE TABLE IF NOT EXISTS agentsam_workflows(
      id TEXT PRIMARY KEY,workflow_key TEXT NOT NULL,revision INTEGER,scope_type TEXT,account_id TEXT,display_name TEXT,description TEXT,
      entry_node_key TEXT,lifecycle TEXT,input_schema_json TEXT,output_schema_json TEXT,created_at INTEGER,updated_at INTEGER,project_id TEXT
    );
    CREATE TABLE IF NOT EXISTS agentsam_workflow_nodes(
      id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,node_key TEXT NOT NULL,node_kind TEXT NOT NULL,title TEXT NOT NULL,
      description TEXT,resolution_mode TEXT,capability_key TEXT,pinned_tool_id TEXT,timeout_ms INTEGER,config_json TEXT DEFAULT '{}',
      input_schema_json TEXT DEFAULT '{}',output_schema_json TEXT DEFAULT '{}',retry_policy_json TEXT DEFAULT '{}',ui_json TEXT DEFAULT '{}',
      created_at INTEGER,updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS agentsam_workflow_edges(
      id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,from_node_key TEXT NOT NULL,to_node_key TEXT NOT NULL,
      condition_type TEXT,priority INTEGER,is_fallback INTEGER,created_at INTEGER,updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS agentsam_workflow_runs(
      id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,account_id TEXT NOT NULL,trigger_kind TEXT,status TEXT,waiting_reason TEXT,
      input_json TEXT DEFAULT '{}',output_json TEXT DEFAULT '{}',error_json TEXT DEFAULT '{}',created_at INTEGER,
      started_at INTEGER,completed_at INTEGER,project_id TEXT
    );
    CREATE TABLE IF NOT EXISTS terminal_instances(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,name TEXT,provider TEXT,substrate TEXT,provider_product TEXT,lifecycle TEXT,
      hostname TEXT,platform TEXT,arch TEXT,hw_model TEXT,status TEXT,expires_at INTEGER,last_seen_at INTEGER,created_at INTEGER,updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS terminal_connections(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,instance_id TEXT NOT NULL,name TEXT,runtime_adapter TEXT,transport TEXT,
      auth_mode TEXT,is_default INTEGER,is_active INTEGER,priority INTEGER,health_status TEXT,health_checked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS agentsam_approval_queue(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,approval_type TEXT,risk_level TEXT,status TEXT,action_summary TEXT,
      workflow_key TEXT,tool_name TEXT,tool_key TEXT,capability_key TEXT,workflow_run_id TEXT,created_at INTEGER,expires_at INTEGER
    )`);
  sqlite.exec(readFileSync(new URL('../backend/migrations/1409_studio_mcp_capabilities.sql',import.meta.url),'utf8'));
  const capabilities=[
    ['platform.read','platform','read','Read account overview, integrations and tool catalog.',0],
    ['platform.audit','platform','audit','Read pending approval requests.',0],
    ['agent.read','agent','read','Read agent activity.',0],
    ['workflow.read','workflow','read','Read account-owned workflows and run history.',0],
    ['work.project.read','work.project','read','Read account-owned projects.',0],
    ['terminal.read','terminal','read','Read registered machine and connection status.',0],
  ];
  const insertCapability=sqlite.prepare('INSERT OR IGNORE INTO agentsam_capabilities(capability_key,domain,verb,description,is_mutating) VALUES (?,?,?,?,?)');
  for(const row of capabilities)insertCapability.run(...row);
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
const ctxFor=(user=A)=>({routes:ROUTES,loginPath:'/auth/login',sessionUser:async()=>user,sessionAccount:async()=>user});
// The studio is reached over "the network" exactly like any third-party MCP server.
const networkTo=(env,ctx)=>async(url,init={})=>{
  const request=new Request(url,init);
  const response=await handleStudioMcpServer(request,env,ctx);
  return response||new Response('{}',{status:404,headers:{'content-type':'application/json'}});
};
const rpc=(env,ctx,token,method,params,id=1)=>networkTo(env,ctx)(ORIGIN+ROUTES.endpoint,{method:'POST',
  headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});

function allowForm(query, selectedScopes=REMOTE_CONTROL_DEFAULT_SCOPES) {
  const form=new URLSearchParams(query);
  const requested=form.get('scope')||REMOTE_CONTROL_DEFAULT_SCOPES.join(' ');
  form.delete('scope');
  form.set('decision','allow');
  form.set('requested_scopes',requested);
  for(const scope of selectedScopes)if(requested.split(/\\s+/).includes(scope))form.append('scope',scope);
  return form;
}

async function authorizeAndExchange(env,ctx,{verifierSeed='v'.repeat(50)}={}) {
  const net=networkTo(env,ctx);
  const reg=await net(ORIGIN+ROUTES.register,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({client_name:'Claude',redirect_uris:['https://client.example/cb']})});
  assert.equal(reg.status,201);
  const {client_id}=await reg.json();
  const challenge=createHash('sha256').update(verifierSeed).digest('base64url');
  const q=new URLSearchParams({response_type:'code',client_id,redirect_uri:'https://client.example/cb',code_challenge:challenge,
    code_challenge_method:'S256',state:'st1',resource:ORIGIN+ROUTES.endpoint,scope:REMOTE_CONTROL_SCOPES.join(' ')});
  return {net,client_id,challenge,query:q,verifier:verifierSeed};
}

test('the studio publishes standard discovery metadata for its own origin',async()=>{
  const {env}=fixture();const net=networkTo(env,ctxFor());
  const prm=await (await net(ORIGIN+'/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(prm.resource,ORIGIN+'/mcp');assert.deepEqual(prm.authorization_servers,[ORIGIN]);
  const as=await (await net(ORIGIN+'/.well-known/oauth-authorization-server')).json();
  assert.equal(as.issuer,ORIGIN);assert.deepEqual(as.code_challenge_methods_supported,['S256']);
  assert.equal(as.registration_endpoint,ORIGIN+ROUTES.register);
  const unauth=await rpc(env,ctxFor(),null,'tools/list',{});
  assert.equal(unauth.status,401);
  assert.match(unauth.headers.get('www-authenticate'),/resource_metadata="https:\/\/studio\.customer\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test('full OAuth: register, consent, single-use code, PKCE, revocable account key, scoped tools',async()=>{
  const {sqlite,env}=fixture();const ctx=ctxFor(A);
  const {net,client_id,query,verifier}=await authorizeAndExchange(env,ctx);

  // Not signed in: sent to login and back, never shown a consent screen.
  const anon=await net(ORIGIN+ROUTES.authorize+'?'+query,{method:'GET'});
  assert.equal(anon.status,200); // signed-in context
  const loggedOut=await handleStudioMcpServer(new Request(ORIGIN+ROUTES.authorize+'?'+query),env,{...ctx,sessionUser:async()=>null,sessionAccount:async()=>null});
  assert.equal(loggedOut.status,302);
  assert.match(loggedOut.headers.get('location'),/^https:\/\/studio\.customer\.example\/auth\/login\?next=%2Foauth%2Fmcp%2Fauthorize%3F/);

  // Unregistered redirect URI is never redirected to.
  const evil=new URLSearchParams(query);evil.set('redirect_uri','https://evil.example/cb');
  const bad=await net(ORIGIN+ROUTES.authorize+'?'+evil);
  assert.equal(bad.status,400);assert.equal(bad.headers.get('location'),null);
  const plain=new URLSearchParams(query);plain.set('code_challenge_method','plain');
  assert.match((await net(ORIGIN+ROUTES.authorize+'?'+plain)).headers.get('location'),/error=invalid_request/);

  // Consent POST needs same-origin.
  const form=allowForm(query);
  const csrf=await net(ORIGIN+ROUTES.authorize,{method:'POST',headers:{origin:'https://evil.example','content-type':'application/x-www-form-urlencoded'},body:form});
  assert.equal(csrf.status,403);
  const denied=new URLSearchParams(query);denied.set('decision','deny');
  const deny=await net(ORIGIN+ROUTES.authorize,{method:'POST',headers:{origin:ORIGIN,'content-type':'application/x-www-form-urlencoded'},body:denied});
  assert.match(deny.headers.get('location'),/error=access_denied/);

  const allow=await net(ORIGIN+ROUTES.authorize,{method:'POST',headers:{origin:ORIGIN,'content-type':'application/x-www-form-urlencoded'},body:form});
  const back=new URL(allow.headers.get('location'));
  assert.equal(back.origin+back.pathname,'https://client.example/cb');
  assert.equal(back.searchParams.get('state'),'st1');assert.equal(back.searchParams.get('iss'),ORIGIN);
  const code=back.searchParams.get('code');

  const exchange=(extra={})=>net(ORIGIN+ROUTES.token,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'authorization_code',code,client_id,redirect_uri:'https://client.example/cb',code_verifier:verifier,...extra})});
  assert.equal((await exchange({code_verifier:'w'.repeat(50)})).status,400); // wrong verifier burns the code
  assert.equal((await exchange()).status,400);                               // single use

  // Fresh code, correct verifier.
  const again=await net(ORIGIN+ROUTES.authorize,{method:'POST',headers:{origin:ORIGIN,'content-type':'application/x-www-form-urlencoded'},body:form});
  const code2=new URL(again.headers.get('location')).searchParams.get('code');
  const token=await net(ORIGIN+ROUTES.token,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'authorization_code',code:code2,client_id,redirect_uri:'https://client.example/cb',code_verifier:verifier})});
  const grant=await token.json();
  assert.equal(token.status,200);assert.match(grant.access_token,/^aak_/);assert.equal(grant.scope,REMOTE_CONTROL_DEFAULT_SCOPES.join(' '));
  const stored=sqlite.prepare('SELECT * FROM agentsam_api_credentials').get();
  assert.equal(stored.account_id,A);assert.notEqual(stored.credential_hash,grant.access_token); // hash-only at rest
  assert.ok(stored.expires_at_unix>0);

  const init=await (await rpc(env,ctx,grant.access_token,'initialize',{protocolVersion:'2025-11-25'})).json();
  assert.equal(init.result.protocolVersion,'2025-11-25');
  const list=await (await rpc(env,ctx,grant.access_token,'tools/list',{})).json();
  assert.deepEqual(list.result.tools.map(t=>t.name).sort(),[
    'check_mcp_server','get_account_overview','get_project','get_workflow','list_agent_runs',
    'list_machines','list_pending_approvals','list_plugins','list_projects','list_workflow_runs',
    'list_workflows','list_mcp_servers','search_tools',
  ].sort());

  // Revocation takes effect immediately.
  sqlite.prepare('UPDATE agentsam_api_credentials SET revoked_at_unix=unixepoch()').run();
  assert.equal((await rpc(env,ctx,grant.access_token,'tools/list',{})).status,401);
});

test('a read-only key sees and may call only read tools; other accounts are never visible',async()=>{
  const {sqlite,env}=fixture();
  const {mintStudioCredential}=await import('../backend/worker/agentsam-credentials-mint.js');
  const ro=await mintStudioCredential(env,{accountId:A,kind:'account',scopes:['mcp.servers.read']});
  const ctx=ctxFor(A);
  const list=await (await rpc(env,ctx,ro.secret_once,'tools/list',{})).json();
  assert.deepEqual(list.result.tools.map(t=>t.name).sort(),['check_mcp_server','list_mcp_servers']);
  const call=await (await rpc(env,ctx,ro.secret_once,'tools/call',{name:'add_mcp_server',arguments:{url:'https://x.example/mcp'}})).json();
  assert.equal(call.result.isError,true);assert.match(call.result.content[0].text,/insufficient_scope/);
  sqlite.prepare(`INSERT INTO agentsam_plugins(id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category)
    VALUES ('plg_x1','x','connections','x','mcp','X','remote_jsonrpc','oauth','https://x.example/mcp','x')`).run();
  sqlite.prepare("INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,instance_key) VALUES ('i1',?,'plg_x1','catalog-v1')").run(B);
  const mine=await (await rpc(env,ctx,ro.secret_once,'tools/call',{name:'list_mcp_servers',arguments:{}})).json();
  assert.deepEqual(mine.result.structuredContent.servers,[]);
});

test('the spine connects to the studio like any MCP server and its tools run end to end',async()=>{
  const {sqlite,env}=fixture();const ctx=ctxFor(A);const net=networkTo(env,ctx);
  // Seeded from the request origin: portable to any deployment, nothing hardcoded.
  await ensureStudioMcpDefinition(env,A,ORIGIN,ROUTES);await ensureStudioMcpDefinition(env,A,ORIGIN,ROUTES);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugins WHERE plugin_key=?').get(STUDIO_MCP_PLUGIN_KEY).n,1);
  const listed=(await listCatalogForAccount(env,A)).platformPlugins.find(p=>p.pluginKey===STUDIO_MCP_PLUGIN_KEY);
  assert.ok(listed&&listed.connectable);
  const installed=await installFromCatalog(env,A,STUDIO_MCP_PLUGIN_KEY);
  const pluginId=installed.pluginId||installed.plugin_id||sqlite.prepare('SELECT id FROM agentsam_plugins WHERE plugin_key=?').get(STUDIO_MCP_PLUGIN_KEY).id;

  const started=await beginPluginOAuth(env,A,pluginId,{callbackUrl},net);
  const authUrl=new URL(started.authorize_url);
  assert.equal(authUrl.origin,ORIGIN);assert.equal(authUrl.pathname,ROUTES.authorize);
  // The browser step: consent page, then Allow.
  const page=await net(authUrl.toString());
  assert.equal(page.status,200);assert.match(await page.text(),/Allow/);
  const form=allowForm(authUrl.searchParams);
  const allow=await net(ORIGIN+ROUTES.authorize,{method:'POST',headers:{origin:ORIGIN,'content-type':'application/x-www-form-urlencoded'},body:form});
  const callback=allow.headers.get('location');
  assert.ok(callback.startsWith(callbackUrl));
  const done=await completePluginOAuth(env,new Request(callback),net);
  assert.equal(done.registered_tools,13);
  const tool=sqlite.prepare("SELECT * FROM agentsam_tools WHERE plugin_key=? AND tool_key='list_mcp_servers'").get(STUDIO_MCP_PLUGIN_KEY);
  assert.equal(tool.requires_approval,0);
  const result=await runRemotePluginTool(env,A,tool,{},net);
  assert.ok(Array.isArray(result.servers)||Array.isArray(result.structuredContent?.servers));
});

test('AgentSam Remote Control tools are account-scoped and return safe summaries',async()=>{
  const {sqlite,env}=fixture();
  const insertProject=sqlite.prepare(`INSERT INTO projects(id,name,description,status,priority,account_id) VALUES (?,?,?,?,?,?)`);
  insertProject.run('proj_alpha','Alpha project','Owned by Alpha','development',10,A);
  insertProject.run('proj_bravo','Bravo project','Owned by Bravo','design',20,B);

  const insertWorkflow=sqlite.prepare(`INSERT INTO agentsam_workflows
    (id,workflow_key,revision,scope_type,account_id,display_name,description,entry_node_key,lifecycle,
     input_schema_json,output_schema_json,created_at,updated_at,project_id)
    VALUES (?,?,1,'account',?,?,?,?,?,'{}','{}',100,110,?)`);
  insertWorkflow.run('wf_alpha','alpha-flow',A,'Alpha workflow','Account-owned workflow','start','active','proj_alpha');
  insertWorkflow.run('wf_bravo','bravo-flow',B,'Bravo workflow','Other account workflow','start','active','proj_bravo');
  sqlite.prepare(`INSERT INTO agentsam_workflow_nodes(id,workflow_id,node_key,node_kind,title,description,created_at,updated_at)
    VALUES ('node_alpha','wf_alpha','start','output','Start','Safe structural summary only',100,110)`).run();
  sqlite.prepare(`INSERT INTO agentsam_workflow_runs
    (id,workflow_id,account_id,trigger_kind,status,waiting_reason,input_json,output_json,error_json,created_at,started_at,completed_at,project_id)
    VALUES ('wrun_alpha','wf_alpha',?,'manual','completed',NULL,'{}','{}','{}',100,110,120,'proj_alpha')`).run(A);
  sqlite.prepare(`INSERT INTO agentsam_workflow_runs
    (id,workflow_id,account_id,trigger_kind,status,waiting_reason,input_json,output_json,error_json,created_at,started_at,completed_at,project_id)
    VALUES ('wrun_bravo','wf_bravo',?,'manual','completed',NULL,'{}','{}','{}',100,110,120,'proj_bravo')`).run(B);

  sqlite.prepare(`INSERT INTO agentsam_agent_run
    (id,account_id,mode,status,source_client,surface,created_at_unix,started_at_unix,completed_at_unix,
     latency_ms,model_call_count,tool_call_count,input_tokens,output_tokens,cost_usd)
    VALUES ('arun_alpha',?,'agent','completed','chat','work',100,110,120,10,1,2,20,30,0.01)`).run(A);
  sqlite.prepare(`INSERT INTO agentsam_agent_run
    (id,account_id,mode,status,source_client,surface,created_at_unix,started_at_unix,completed_at_unix,
     latency_ms,model_call_count,tool_call_count,input_tokens,output_tokens,cost_usd)
    VALUES ('arun_bravo',?,'agent','completed','chat','work',100,110,120,10,1,2,20,30,0.01)`).run(B);

  sqlite.prepare(`INSERT INTO terminal_instances
    (id,account_id,name,provider,substrate,provider_product,lifecycle,hostname,platform,arch,hw_model,status,
     expires_at,last_seen_at,created_at,updated_at)
    VALUES ('machine_alpha',?,'Alpha Mac','local','macos',NULL,'persistent','alpha.local','macOS','arm64','Mac','ready',NULL,100,100,110)`).run(A);
  sqlite.prepare(`INSERT INTO terminal_instances
    (id,account_id,name,provider,substrate,provider_product,lifecycle,hostname,platform,arch,hw_model,status,
     expires_at,last_seen_at,created_at,updated_at)
    VALUES ('machine_bravo',?,'Bravo Mac','local','macos',NULL,'persistent','bravo.local','macOS','arm64','Mac','ready',NULL,100,100,110)`).run(B);
  sqlite.prepare(`INSERT INTO terminal_connections
    (id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_default,is_active,priority,health_status,health_checked_at)
    VALUES ('conn_alpha',?,'machine_alpha','Local PTY','agentsamd','workers_binding','service_binding',1,1,1,'healthy',110)`).run(A);
  sqlite.prepare(`INSERT INTO agentsam_approval_queue
    (id,account_id,approval_type,risk_level,status,action_summary,workflow_key,tool_name,tool_key,capability_key,workflow_run_id,created_at,expires_at)
    VALUES ('approval_alpha',?,'tool','medium','pending','Review a pending action',NULL,'agent action',NULL,'agent.execute',NULL,100,200)`).run(A);
  sqlite.prepare(`INSERT INTO agentsam_approval_queue
    (id,account_id,approval_type,risk_level,status,action_summary,workflow_key,tool_name,tool_key,capability_key,workflow_run_id,created_at,expires_at)
    VALUES ('approval_bravo',?,'tool','medium','pending','Other account action',NULL,'agent action',NULL,'agent.execute',NULL,100,200)`).run(B);

  sqlite.prepare(`INSERT INTO agentsam_plugins
    (id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category)
    VALUES ('plg_alpha','alpha-plugin','connections','alpha','mcp','Alpha plugin','remote_jsonrpc','oauth','https://alpha.example/mcp','developer-tools')`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugins
    (id,plugin_key,family_key,provider_key,plugin_kind,display_name,transport,auth_type,endpoint_url,category)
    VALUES ('plg_bravo','bravo-plugin','connections','bravo','mcp','Bravo plugin','remote_jsonrpc','oauth','https://bravo.example/mcp','developer-tools')`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,instance_key,enabled,setup_status)
    VALUES ('install_alpha',?,'plg_alpha','default',1,'connected')`).run(A);
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,instance_key,enabled,setup_status)
    VALUES ('install_bravo',?,'plg_bravo','default',1,'connected')`).run(B);
  const insertTool=sqlite.prepare(`INSERT INTO agentsam_tools
    (tool_name,display_name,tool_category,handler_type,description,risk_level,requires_approval,is_active,is_degraded,
     is_global,tool_key,capability_key,domain,oauth_visible,dispatch_target,connector_visible,connector_access_class,
     account_id,sort_priority,connector_priority)
    VALUES (?,?,?,'agent',?,'low',0,1,0,0,?,?,?,1,'internal',1,'read',?,10,1)`);
  insertTool.run('alpha_tool','Alpha tool','agent','Alpha searchable tool','alpha.tool','agent.read','agent',A);
  insertTool.run('bravo_tool','Bravo tool','agent','Bravo searchable tool','agent.bravo','agent.read','agent',B);

  const {mintStudioCredential}=await import('../backend/worker/agentsam-credentials-mint.js');
  const key=await mintStudioCredential(env,{accountId:A,kind:'account',scopes:REMOTE_CONTROL_DEFAULT_SCOPES});
  const ctx=ctxFor(A);
  const call=async(name,args={})=>{
    const response=await rpc(env,ctx,key.secret_once,'tools/call',{name,arguments:args});
    assert.equal(response.status,200);
    const payload=await response.json();
    assert.equal(payload.result.isError,undefined,payload.result.content?.[0]?.text);
    return payload.result.structuredContent;
  };

  const overview=await call('get_account_overview');
  assert.deepEqual(overview.counts,{projects:1,workflows:1,agent_runs:1,machines:1,installed_plugins:1,pending_approvals:1});
  assert.deepEqual((await call('list_projects')).projects.map(row=>row.id),['proj_alpha']);
  assert.equal((await call('get_project',{project_id:'proj_alpha'})).project.id,'proj_alpha');
  await assert.rejects(()=>call('get_project',{project_id:'proj_bravo'}),/project_not_found/);
  assert.deepEqual((await call('list_workflows')).workflows.map(row=>row.id),['wf_alpha']);
  const workflow=(await call('get_workflow',{workflow_id:'wf_alpha'})).workflow;
  assert.equal(workflow.id,'wf_alpha');assert.equal(workflow.nodes.length,1);
  assert.equal('config_json' in workflow.nodes[0],false);
  assert.deepEqual((await call('list_workflow_runs')).runs.map(row=>row.id),['wrun_alpha']);
  assert.deepEqual((await call('list_agent_runs')).runs.map(row=>row.id),['arun_alpha']);
  const machines=(await call('list_machines')).machines;
  assert.deepEqual(machines.map(row=>row.id),['machine_alpha']);
  assert.equal('endpoint_url' in machines[0],false);
  assert.deepEqual((await call('list_pending_approvals')).approvals.map(row=>row.id),['approval_alpha']);
  const plugins=(await call('list_plugins')).plugins;
  assert.deepEqual(plugins.map(row=>row.plugin_key),['alpha-plugin']);
  assert.equal('secret_ref' in plugins[0],false);
  const tools=(await call('search_tools',{query:'alpha'})).tools;
  assert.deepEqual(tools.map(row=>row.tool_key),['alpha.tool']);
});

test('OAuth consent allows the account to opt into a write scope instead of granting it by default',async()=>{
  const {env}=fixture();const ctx=ctxFor(A);
  const {net,client_id,query,verifier}=await authorizeAndExchange(env,ctx);
  const selected=[...REMOTE_CONTROL_DEFAULT_SCOPES,'mcp.servers.write'];
  const form=allowForm(query,selected);
  const response=await net(ORIGIN+ROUTES.authorize,{method:'POST',headers:{origin:ORIGIN,'content-type':'application/x-www-form-urlencoded'},body:form});
  const code=new URL(response.headers.get('location')).searchParams.get('code');
  const token=await net(ORIGIN+ROUTES.token,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'authorization_code',code,client_id,redirect_uri:'https://client.example/cb',code_verifier:verifier})});
  const grant=await token.json();
  assert.equal(token.status,200);
  assert.ok(grant.scope.split(' ').includes('mcp.servers.write'));
  const list=await (await rpc(env,ctx,grant.access_token,'tools/list',{})).json();
  assert.ok(list.result.tools.some(tool=>tool.name==='add_mcp_server'));
  assert.ok(list.result.tools.some(tool=>tool.name==='remove_mcp_server'));
});

test('legacy /mcp-oauth/* paths still serve the OAuth handlers while metadata advertises /oauth/mcp/*',async()=>{
  const {env}=fixture();
  const ctx=ctxFor();
  const net=networkTo(env,ctx);
  const meta=await (await net(ORIGIN+'/.well-known/oauth-authorization-server')).json();
  assert.equal(meta.registration_endpoint,ORIGIN+'/oauth/mcp/register');
  assert.equal(meta.authorization_endpoint,ORIGIN+'/oauth/mcp/authorize');
  assert.equal(meta.token_endpoint,ORIGIN+'/oauth/mcp/token');
  const body=JSON.stringify({client_name:'Legacy client',redirect_uris:['https://client.example/cb'],token_endpoint_auth_method:'none'});
  const viaNew=await net(ORIGIN+'/oauth/mcp/register',{method:'POST',headers:{'content-type':'application/json'},body});
  const viaOld=await net(ORIGIN+'/mcp-oauth/register',{method:'POST',headers:{'content-type':'application/json'},body});
  assert.equal(viaOld.status,viaNew.status);
  assert.ok(viaOld.status<300,'legacy register must succeed like the new path');
  assert.ok((await viaOld.json()).client_id);
  // Unknown legacy suffixes are not aliased.
  assert.equal((await net(ORIGIN+'/mcp-oauth/nope')).status,404);
});
