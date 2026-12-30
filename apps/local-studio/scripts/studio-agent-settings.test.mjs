import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {AGENT_PROFILE_SCHEMA} from "../backend/worker/studio-agent-profile.fixture.mjs";
import {handleStudioAgentSettings} from "../backend/worker/studio-agents-settings.js";

const base="https://agentsam.inneranimalmedia.com";
function fixture(){
 const sqlite=new DatabaseSync(":memory:");
 sqlite.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('au_owner'),('au_other'); ${AGENT_PROFILE_SCHEMA};
 CREATE TABLE agentsam_user_policy (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL DEFAULT '',
 auto_run_mode TEXT DEFAULT 'allowlist',web_search_enabled INTEGER DEFAULT 1,web_fetch_enabled INTEGER DEFAULT 1,browser_protection INTEGER DEFAULT 0,
 tool_risk_level_max TEXT DEFAULT 'high',max_tool_chain_depth INTEGER DEFAULT 8,max_cost_per_call_usd REAL,max_cost_per_session_usd REAL,allow_platform_fallback INTEGER DEFAULT 0,terminal_ai_enabled INTEGER DEFAULT 0,allowed_model_tier_max INTEGER DEFAULT 4,
 allow_subagent_spawn INTEGER NOT NULL DEFAULT 0,
 allow_fanout_execution INTEGER NOT NULL DEFAULT 0,
 max_spawn_depth INTEGER NOT NULL DEFAULT 1,
 require_allowlist_for_mcp INTEGER NOT NULL DEFAULT 1,
 external_file_protection INTEGER NOT NULL DEFAULT 1,file_deletion_protection INTEGER NOT NULL DEFAULT 1,
 mcp_tools_protection INTEGER NOT NULL DEFAULT 1,ignore_symlinks INTEGER NOT NULL DEFAULT 0,can_run_pty INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY (user_id,workspace_id)
 );`);
 sqlite.exec(readFileSync(new URL("../backend/migrations/1410_agentsam_account_policy.sql",import.meta.url),"utf8"));
 sqlite.exec("INSERT INTO agentsam_account_policy(account_id,approval_mode) VALUES ('au_other','ask')");
 sqlite.exec(`CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY,plugin_key TEXT);
 CREATE TABLE agentsam_plugin_installations(plugin_id TEXT,account_id TEXT,enabled INTEGER);
 CREATE TABLE agentsam_tools(id TEXT PRIMARY KEY,tool_key TEXT,tool_name TEXT,risk_level TEXT,connector_access_class TEXT,requires_approval INTEGER,requires_confirmation INTEGER,max_calls_per_session INTEGER,plugin_key TEXT,account_id TEXT,is_active INTEGER);
 CREATE TABLE agentsam_mcp_allowlist(id TEXT PRIMARY KEY,user_id TEXT,workspace_id TEXT,tool_key TEXT,agentsam_tools_id TEXT,notes TEXT,is_allowed INTEGER,requires_approval INTEGER,preference TEXT,granted_by TEXT,max_calls_per_day INTEGER,agent_id TEXT,risk_level_override TEXT,UNIQUE(user_id,workspace_id,tool_key));
 INSERT INTO agentsam_plugins VALUES('p','fixture');
 INSERT INTO agentsam_plugin_installations VALUES('p','au_owner',1);
 INSERT INTO agentsam_tools VALUES('t','fixture.read','Read fixture','low','read',0,0,NULL,'fixture',NULL,1),('w','fixture.write','Write fixture','low','write',1,0,NULL,'fixture',NULL,1);
 `);
 return {sqlite,env:{DB:{prepare(sql){
   const stmt=sqlite.prepare(sql);let args=[];
   const b={bind(...values){args=values;return b},
    all(){return {results:stmt.all(...args)}},
    first(){return stmt.get(...args)||null},
    run(){const r=stmt.run(...args);return {meta:{changes:r.changes}}}};
   return b;
 }}}};
}
const request=(env,account,path,method="GET",body,origin)=>handleStudioAgentSettings(
 new Request(base+"/api/settings/agents"+path,{
  method,headers:{"content-type":"application/json",...(origin?{origin}:{})},
  body:body===undefined?undefined:JSON.stringify(body),
 }),env,account);
const draft={
 name:"Brand Auditor",slug:"brand-auditor",description:"Inspect brand evidence",
 instructions:"Use verified brand materials before making recommendations.",
 modelId:"openai:gpt-6",allowedTools:["brand.read","brand.assets.*"],
 runInBackground:false,sandboxMode:"read-only",reasoningEffort:"medium",
 maxConcurrentThreads:2,active:true
};
test("agent CRUD is account-scoped and preserves a real profile",async()=>{
 const {env,sqlite}=fixture();
 const made=await request(env,"au_owner","","POST",draft);
 assert.equal(made.status,201);
 const {agentId}=await made.json();
 const id=agentId;
 const own=await (await request(env,"au_owner","")).json();
 assert.equal(own.agents.length,1);
 assert.equal(own.agents[0].modelId,"openai:gpt-6");
 assert.deepEqual(own.agents[0].allowedTools,["brand.read","brand.assets.*"]);
 assert.equal((await (await request(env,"au_other","")).json()).agents.length,0);
 assert.equal((await request(env,"au_other","/"+id,"PUT",{...draft,name:"Intruder"})).status,404);
 const saved=await request(env,"au_owner","/"+id,"PUT",{...draft,name:"Brand Reviewer"});
 assert.equal(saved.status,200);
 const changed=sqlite.prepare("SELECT display_name,revision FROM agentsam_subagent_profile WHERE id=?").get(id);
 assert.equal(changed.display_name,"Brand Reviewer");
 assert.equal(changed.revision,2);
 assert.equal((await request(env,"au_other","/"+id,"DELETE")).status,404);
 assert.equal((await request(env,"au_owner","/"+id,"DELETE")).status,200);
 assert.equal((await (await request(env,"au_owner","")).json()).agents.length,0);
 assert.equal(sqlite.prepare("SELECT status FROM agentsam_subagent_profile WHERE id=?").get(id).status,"archived");
});
test("new agents can be saved disabled and later activated without a new profile",async()=>{
 const {env}=fixture();
 const created=await request(env,"au_owner","","POST",{...draft,slug:"disabled-agent",active:false});
 assert.equal(created.status,201);
 const {agentId}=await created.json();
 const before=await (await request(env,"au_owner","")).json();
 assert.equal(before.agents.find(row=>row.id===agentId).active,false);
 const enabled=await request(env,"au_owner","/"+agentId,"PUT",{...draft,slug:"disabled-agent",active:true});
 assert.equal(enabled.status,200);
 const after=await (await request(env,"au_owner","")).json();
 assert.equal(after.agents.find(row=>row.id===agentId).active,true);
});
test("platform templates can be read and cloned but never mutated",async()=>{
 const {env,sqlite}=fixture();
 sqlite.prepare("INSERT INTO agentsam_subagent_profile(id,ownership_scope,slug,display_name,instructions_markdown,job_title,specialty) VALUES (?,'platform',?,?,?,?,?)")
 .run("asp_platform","planner","Planner","Plan using real evidence.","Planner","general");
 const list=await (await request(env,"au_owner","")).json();
 assert.equal(list.templates.length,1);
 assert.equal(list.templates[0].readOnly,true);
 assert.equal((await request(env,"au_owner","/asp_platform","PUT",draft)).status,404);
 assert.equal((await request(env,"au_owner","/asp_platform","DELETE")).status,404);
});
test("reject malformed agent writes and cross-site mutation attempts",async()=>{
 const {env}=fixture();
 assert.equal((await request(env,"au_owner","","POST",{...draft,modelId:"javascript:alert(1)"})).status,400);
 assert.equal((await request(env,"au_owner","","POST",draft,"https://example.net")).status,403);
 assert.equal((await request(env,null,"")).status,401);
});
test("policy is an existing account record, not a simulated UI toggle",async()=>{
 const {env}=fixture();
 const policy={approvalMode:"auto",networkEnabled:true,mcpEnabled:true,allowSubagentSpawn:true,allowFanoutExecution:false,maxSpawnDepth:2,externalFileProtection:true,fileDeletionProtection:true,mcpToolsProtection:true,ignoreSymlinks:true,canRunPty:true};
 assert.equal((await request(env,"au_owner","/policy","PUT",policy)).status,200);
 assert.deepEqual((await (await request(env,"au_owner","/policy")).json()).policy,{...policy,requireAllowlistForMcp:true,maxCostPerCallUsd:null,maxCostPerSessionUsd:null});
 assert.equal((await (await request(env,"au_other","/policy")).json()).policy.allowSubagentSpawn,false);
});

test("approval preference patches preserve other account policies and reject invalid modes",async()=>{
 const {env,sqlite}=fixture();
 assert.equal((await request(env,"au_owner","/policy","PUT",{approvalMode:"auto"})).status,200);
 assert.equal((await request(env,"au_owner","/policy","PUT",{approvalMode:"unrestricted"})).status,400);
 const stored=sqlite.prepare("SELECT approval_mode,terminal_enabled,version FROM agentsam_account_policy WHERE account_id=?").get("au_owner");
 assert.equal(stored.approval_mode,"auto");assert.equal(stored.terminal_enabled,0);assert.equal(stored.version,2);
 assert.equal((await(await request(env,"au_other","/policy")).json()).policy.approvalMode,"ask");
 assert.equal((await request(env,"au_owner","/policy","PUT",{maxSpawnDepth:3})).status,200);
 assert.equal((await(await request(env,"au_owner","/policy")).json()).policy.approvalMode,"auto");
});

test("trusted actions persist and revoke account-owned routine read grants",async()=>{
 const {env,sqlite}=fixture();
 const path="/policy/trusted-actions";
 const view=async account=>(await(await request(env,account,path)).json()).actions;
 assert.equal((await view("au_owner")).length,1);
 assert.deepEqual(await view("au_other"),[]);
 assert.equal((await request(env,"au_other",path,"PUT",{toolKey:"fixture.read",trusted:true})).status,403);
 assert.equal((await request(env,"au_owner",path,"PUT",{toolKey:"fixture.write",trusted:true})).status,403);
 assert.equal((await request(env,"au_owner",path,"PUT",{toolKey:"fixture.read",trusted:true})).status,200);
 assert.equal((await view("au_owner"))[0].trusted,true);
 assert.equal(sqlite.prepare("SELECT count(*) AS count FROM agentsam_mcp_allowlist").get().count,1);
 assert.equal((await request(env,"au_owner",path,"PUT",{toolKey:"fixture.read",trusted:false})).status,200);
 assert.equal((await view("au_owner"))[0].trusted,false);
 assert.equal(sqlite.prepare("SELECT count(*) AS count FROM agentsam_mcp_allowlist").get().count,0);
});

test("policy writes fail closed if a concurrent account policy revision wins",async()=>{
 const {env,sqlite}=fixture();
 const prepare=env.DB.prepare;
 env.DB.prepare=(sql)=>{
   if(sql.startsWith("UPDATE agentsam_account_policy SET")){
     sqlite.prepare("UPDATE agentsam_account_policy SET approval_mode='ask',version=version+1 WHERE account_id=?").run("au_owner");
   }
   return prepare(sql);
 };
 const response=await request(env,"au_owner","/policy","PUT",{approvalMode:"auto"});
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"agent_policy_conflict");
 assert.equal((await (await request(env,"au_owner","/policy")).json()).policy.approvalMode,"ask");
});
test("a policy read seeds missing canonical state instead of projecting invented settings",async()=>{
 const {env,sqlite}=fixture();
 sqlite.prepare("DELETE FROM agentsam_account_policy WHERE account_id=?").run("au_owner");
 const result=await (await request(env,"au_owner","/policy")).json();
 const stored=sqlite.prepare("SELECT approval_mode,terminal_enabled FROM agentsam_account_policy WHERE account_id=?").get("au_owner");
 assert.equal(result.policy.approvalMode,stored.approval_mode);
 assert.equal(result.policy.canRunPty,stored.terminal_enabled===1);
});
