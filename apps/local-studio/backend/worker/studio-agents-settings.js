import { routineRead } from "./account-policy.js";
import { handleStudioAgentIdentity } from "./studio-agent-identity.js";
/**
 * Canonical, account-scoped Settings access to existing
 * agentsam_subagent_profile and agentsam_user_policy.
 * One service, shared by browser and Tauri native-session bridge.
 */
const response=(body,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const fields="id,slug,display_name,description,instructions_markdown,default_model_id,allowed_tool_globs,workspace_id,is_active,access_mode,run_in_background,sandbox_mode,model_reasoning_effort,max_concurrent_threads,max_spawn_depth,tool_profile_key,updated_at,instruction_version";
const parseJson=(value,fallback=[])=>{try{return JSON.parse(value||"[]")}catch{return fallback}};
function fromRow(row,template=false) {
 return {
   id:row.id,slug:row.slug,name:row.display_name,description:row.description||"",
   instructions:row.instructions_markdown||"",modelId:row.default_model_id||"",
   allowedTools:parseJson(row.allowed_tool_globs,[]),
   workspaceId:row.workspace_id||"",active:row.is_active===1,
   readOnly:template||row.access_mode==="read_only",template,
   runInBackground:row.run_in_background===1,sandboxMode:row.sandbox_mode||"workspace-write",
   reasoningEffort:row.model_reasoning_effort||"auto",
   maxConcurrentThreads:row.max_concurrent_threads??6,maxSpawnDepth:row.max_spawn_depth??1,
   toolProfileKey:row.tool_profile_key||null,
   updatedAt:row.updated_at,version:row.instruction_version||1
 };
}
const slugPattern=/^[a-z0-9][a-z0-9-]{0,58}$/;
const idPattern=/^[a-z][a-z0-9_-]{2,90}$/i;
const modelPattern=/^[a-z0-9@][a-z0-9@._:/-]{0,160}$/i;
function validate(body) {
 if(!body||typeof body!=="object"||Array.isArray(body))return null;
 const name=String(body.name||"").trim(),slug=String(body.slug||"").trim().toLowerCase();
 const description=String(body.description||"").trim();
 const instructions=String(body.instructions||"").trim();
 const modelId=String(body.modelId||"").trim();
 const tools=body.allowedTools??[];
 const effort=String(body.reasoningEffort||"auto");
 const sandbox=String(body.sandboxMode||"workspace-write");
 const threads=Number(body.maxConcurrentThreads??6);
 if(name.length<2||name.length>120||!slugPattern.test(slug)||description.length>1600||
   instructions.length<8||instructions.length>32000||
   (modelId&&!modelPattern.test(modelId))||
   !Array.isArray(tools)||tools.length>64||tools.some(t=>typeof t!=="string"||t.length>130||!/^[a-z0-9*_.:/-]+$/i.test(t))||
   !["auto","none","minimal","low","medium","high","xhigh","max","extra_high"].includes(effort)||
   !["read-only","workspace-write"].includes(sandbox)||
   !Number.isInteger(threads)||threads<1||threads>12) return null;
 return {name,slug,description,instructions,modelId,tools,effort,sandbox,threads,
   runInBackground:body.runInBackground===true};
}
function mutationsAllowed(request){
 const origin=request.headers.get("origin");
 return !origin||origin===new URL(request.url).origin;
}
async function profiles(request,env,accountId) {
 const path=new URL(request.url).pathname;
 const suffix=path.slice("/api/settings/agents".length);
 const id=suffix.startsWith("/")?suffix.slice(1):null;
 if(id!==null&&!idPattern.test(id))return response({ok:false,error:"agent_id_invalid"},404);
 if(request.method==="GET"&&!id){
   const [owned,platform]=await Promise.all([
    env.DB.prepare(`SELECT ${fields} FROM agentsam_subagent_profile WHERE user_id=? ORDER BY is_active DESC, sort_order ASC, display_name COLLATE NOCASE ASC LIMIT 200`).bind(accountId).all(),
    env.DB.prepare(`SELECT ${fields} FROM agentsam_subagent_profile WHERE user_id='platform' AND is_platform_global=1 AND is_active=1 ORDER BY sort_order ASC, display_name COLLATE NOCASE ASC LIMIT 120`).all(),
   ]);
   return response({ok:true,agents:(owned.results||[]).map(row=>fromRow(row)),
     templates:(platform.results||[]).map(row=>fromRow(row,true))});
 }
 if(!["POST","PUT","DELETE"].includes(request.method)||
  (request.method==="POST"&&id)||(request.method!=="POST"&&!id))
   return response({ok:false,error:"method_not_allowed"},405);
 if(!mutationsAllowed(request))return response({ok:false,error:"origin_not_allowed"},403);
 if(request.method==="DELETE"){
   const r=await env.DB.prepare(`UPDATE agentsam_subagent_profile SET is_active=0,updated_at=datetime('now')
     WHERE id=? AND user_id=? AND access_mode='read_write' AND is_active=1`).bind(id,accountId).run();
   return Number(r.meta?.changes||0)===1?response({ok:true,archived:true}):
     response({ok:false,error:"agent_not_found_or_read_only"},404);
 }
 if(!request.headers.get("content-type")?.startsWith("application/json"))
   return response({ok:false,error:"json_content_type_required"},415);
 const raw=await request.json().catch(()=>null);
 const data=validate(raw);
 if(!data)return response({ok:false,error:"agent_validation_failed"},400);
 try {
   if(request.method==="POST"){
     const newId="asp_"+crypto.randomUUID().replace(/-/g,"");
     await env.DB.prepare(`INSERT INTO agentsam_subagent_profile
       (id,user_id,workspace_id,slug,display_name,description,instructions_markdown,
        default_model_id,allowed_tool_globs,run_in_background,sandbox_mode,
        model_reasoning_effort,max_concurrent_threads,is_active,is_platform_global,access_mode)
       VALUES (?,?, '',?,?,?,?,?,?,?,?,?,?,?,0,'read_write')`)
       .bind(newId,accountId,data.slug,data.name,data.description,data.instructions,
         data.modelId||null,JSON.stringify(data.tools),Number(data.runInBackground),
         data.sandbox,data.effort,data.threads,raw.active===false?0:1).run();
     return response({ok:true,agentId:newId},201);
   }
   const updated=await env.DB.prepare(`UPDATE agentsam_subagent_profile SET
      slug=?,display_name=?,description=?,instructions_markdown=?,default_model_id=?,
      allowed_tool_globs=?,run_in_background=?,sandbox_mode=?,model_reasoning_effort=?,
      max_concurrent_threads=?,is_active=?,instruction_version=instruction_version+1,
      updated_at=datetime('now') WHERE id=? AND user_id=? AND access_mode='read_write'`)
     .bind(data.slug,data.name,data.description,data.instructions,data.modelId||null,
       JSON.stringify(data.tools),Number(data.runInBackground),data.sandbox,data.effort,
       data.threads,raw.active===false?0:1,id,accountId).run();
   return Number(updated.meta?.changes||0)===1?response({ok:true,agentId:id}):
     response({ok:false,error:"agent_not_found_or_read_only"},404);
 }catch(error){
   const msg=String(error?.message||"");
   if(/UNIQUE|constraint/i.test(msg))return response({ok:false,error:"agent_slug_conflict"},409);
   console.warn("agent_settings_write_failed",msg.slice(0,160));
   return response({ok:false,error:"agent_write_unavailable"},503);
 }
}
const POLICY_COLUMNS={
 allowSubagentSpawn:"subagents_enabled",allowFanoutExecution:"parallel_execution_enabled",
 requireAllowlistForMcp:"require_tool_allowlist",externalFileProtection:"external_file_protection",
 fileDeletionProtection:"file_deletion_protection",canRunPty:"terminal_enabled",
 networkEnabled:"network_enabled",mcpEnabled:"mcp_enabled",
};
function normalizePolicy(raw){
 let rules={};try{rules=JSON.parse(raw?.rules_json||"{}")}catch{}
 return {
  approvalMode:raw?.approval_mode||"auto",
  allowSubagentSpawn:raw?.subagents_enabled===1,
  allowFanoutExecution:raw?.parallel_execution_enabled===1,
  maxSpawnDepth:raw?.max_spawn_depth??1,
  requireAllowlistForMcp:raw?.require_tool_allowlist!==0,
  externalFileProtection:raw?.external_file_protection!==0,
  fileDeletionProtection:raw?.file_deletion_protection!==0,
  mcpToolsProtection:rules.mcp?.protection!==false,
  ignoreSymlinks:rules.filesystem?.follow_symlinks===false,
  canRunPty:raw?.terminal_enabled===1,
  networkEnabled:raw?.network_enabled!==0,
  mcpEnabled:raw?.mcp_enabled!==0,
 };
}
async function policy(request,env,accountId){
 const read=()=>env.DB.prepare("SELECT * FROM agentsam_account_policy WHERE account_id=? LIMIT 1").bind(accountId).first();
 if(request.method==="GET"){
  await env.DB.prepare("INSERT INTO agentsam_account_policy(account_id,approval_mode) VALUES (?,'auto') ON CONFLICT(account_id) DO NOTHING").bind(accountId).run();
  return response({ok:true,policy:normalizePolicy(await read())});
 }
 if(request.method!=="PUT")return response({ok:false,error:"method_not_allowed"},405);
 if(!mutationsAllowed(request))return response({ok:false,error:"origin_not_allowed"},403);
 if(!request.headers.get("content-type")?.startsWith("application/json"))return response({ok:false,error:"json_content_type_required"},415);
 const raw=await request.json().catch(()=>null);
 const allowed=new Set([...Object.keys(POLICY_COLUMNS),"approvalMode","maxSpawnDepth","mcpToolsProtection","ignoreSymlinks"]);
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||!Object.keys(raw).length||
    Object.keys(raw).some(k=>!allowed.has(k))||
    [...Object.keys(POLICY_COLUMNS),"mcpToolsProtection","ignoreSymlinks"].some(k=>k in raw&&typeof raw[k]!=="boolean")||
    ("approvalMode" in raw&&!["ask","auto","custom"].includes(raw.approvalMode))||
    ("maxSpawnDepth" in raw&&(!Number.isInteger(raw.maxSpawnDepth)||raw.maxSpawnDepth<0||raw.maxSpawnDepth>5)))
     return response({ok:false,error:"agent_policy_invalid"},400);
 await env.DB.prepare("INSERT INTO agentsam_account_policy(account_id,approval_mode) VALUES (?,'auto') ON CONFLICT(account_id) DO NOTHING").bind(accountId).run();
 const assignments=[],values=[];
 for(const [key,column] of Object.entries(POLICY_COLUMNS))if(key in raw){assignments.push(column+"=?");values.push(Number(raw[key]));}
 if("approvalMode" in raw){assignments.push("approval_mode=?");values.push(raw.approvalMode);}
 if("maxSpawnDepth" in raw){assignments.push("max_spawn_depth=?");values.push(raw.maxSpawnDepth);}
 const ruleArgs=[];
 if("mcpToolsProtection" in raw)ruleArgs.push("$.mcp.protection",raw.mcpToolsProtection?"true":"false");
 if("ignoreSymlinks" in raw)ruleArgs.push("$.filesystem.follow_symlinks",raw.ignoreSymlinks?"false":"true");
 if(ruleArgs.length){
   assignments.push("rules_json=json_set(rules_json,"+Array.from({length:ruleArgs.length/2},()=> "?,json(?)").join(",")+")");
   values.push(...ruleArgs);
 }
 await env.DB.prepare("UPDATE agentsam_account_policy SET "+assignments.join(",")+",version=version+1,updated_at=datetime('now') WHERE account_id=?").bind(...values,accountId).run();
 return response({ok:true,policy:normalizePolicy(await read())});
}
async function trustedActions(request,env,accountId){
 const rows=async()=> (await env.DB.prepare(`SELECT t.id,t.tool_key,t.tool_name,t.risk_level,t.connector_access_class,
 t.requires_approval,t.requires_confirmation,t.max_calls_per_session,
 a.id AS grant_id,a.is_allowed,a.preference,a.requires_approval AS grant_requires_approval,
 a.max_calls_per_day,a.agent_id,a.risk_level_override,a.notes
 FROM agentsam_tools t JOIN agentsam_plugins p ON p.plugin_key=t.plugin_key
 LEFT JOIN agentsam_mcp_allowlist a ON a.user_id=? AND a.workspace_id='' AND a.tool_key=t.tool_key
 WHERE t.is_active=1 AND (t.account_id IS NULL OR t.account_id=?)
 AND EXISTS(SELECT 1 FROM agentsam_plugin_installations i WHERE i.plugin_id=p.id AND i.account_id=? AND i.enabled=1)
 ORDER BY t.tool_name`).bind(accountId,accountId,accountId).all()).results||[];
 const view=async()=> (await rows()).filter(routineRead).map(t=>({toolKey:t.tool_key,label:t.tool_name||t.tool_key,
 trusted:t.is_allowed===1&&t.preference==="allow"&&!t.grant_requires_approval&&!t.max_calls_per_day&&!t.agent_id&&!t.risk_level_override,
 editable:!t.grant_id||t.notes==="studio-account-policy-v1"}));
 if(request.method==="GET")return response({ok:true,actions:await view()});
 if(request.method!=="PUT")return response({ok:false,error:"method_not_allowed"},405);
 if(!mutationsAllowed(request))return response({ok:false,error:"origin_not_allowed"},403);
 if(!request.headers.get("content-type")?.startsWith("application/json"))return response({ok:false,error:"json_content_type_required"},415);
 const body=await request.json().catch(()=>null);
 if(!body||typeof body.toolKey!=="string"||typeof body.trusted!=="boolean")return response({ok:false,error:"trusted_action_invalid"},400);
 const tool=(await rows()).find(t=>t.tool_key===body.toolKey);
 if(!routineRead(tool))return response({ok:false,error:"trusted_action_not_eligible"},403);
 if(tool.grant_id&&tool.notes!=="studio-account-policy-v1")return response({ok:false,error:"existing_grant_managed_elsewhere"},409);
 if(body.trusted){
  await env.DB.prepare(`INSERT INTO agentsam_mcp_allowlist(id,user_id,workspace_id,tool_key,agentsam_tools_id,notes,is_allowed,requires_approval,preference,granted_by)
  VALUES (?,?,'',?,?, 'studio-account-policy-v1',1,0,'allow',?) ON CONFLICT(user_id,workspace_id,tool_key) DO NOTHING`).bind("grant_"+crypto.randomUUID(),accountId,tool.tool_key,tool.id,accountId).run();
 }else{
  await env.DB.prepare("DELETE FROM agentsam_mcp_allowlist WHERE user_id=? AND workspace_id='' AND tool_key=? AND notes='studio-account-policy-v1'").bind(accountId,tool.tool_key).run();
 }
 return response({ok:true,actions:await view()});
}
export async function handleStudioAgentSettings(request,env,accountId){
 if(!accountId)return response({ok:false,error:"unauthorized"},401);
 if(!env.DB)return response({ok:false,error:"database_unavailable"},503);
 const path=new URL(request.url).pathname;
 if(/\/[^/]+\/(identity|appearance|mail)$/.test(path))return handleStudioAgentIdentity(request,env,accountId);
 if(path==="/api/settings/agents/policy")return policy(request,env,accountId);
 if(path==="/api/settings/agents/policy/trusted-actions")return trustedActions(request,env,accountId);
 return profiles(request,env,accountId);
}
