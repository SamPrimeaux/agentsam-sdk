import { assertAccountStepUp } from "./passkeys.js";
import { accountPolicyFor, routineRead } from "./account-policy.js";
import { handleStudioAgentResources } from "./studio-agent-resources.js";
import { handleStudioAgentIdentity } from "./studio-agent-identity.js";
/**
 * Canonical, account-scoped Settings access to existing
 * agentsam_subagent_profile and agentsam_user_policy.
 * One service, shared by browser and Tauri native-session bridge.
 */
const response=(body,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const fields="id,slug,display_name,description,instructions_markdown,model,allowed_tools_json,config_json,ownership_scope,status,sort_order,revision,updated_at,default_vault_id";
const parseJson=(value,fallback=[])=>{try{const v=JSON.parse(value||"null");return v==null?fallback:v}catch{return fallback}};
const isoFromUnix=n=>Number(n)>0?new Date(Number(n)*1000).toISOString():null;
// Runtime knobs live in config_json (one purpose-built column), not in per-knob columns.
function fromRow(row,template=false) {
 const cfg=parseJson(row.config_json,{});
 return {
   id:row.id,slug:row.slug,name:row.display_name,description:row.description||"",
   instructions:row.instructions_markdown||"",modelId:row.model||"",
   allowedTools:parseJson(row.allowed_tools_json,[]),
   workspaceId:"",active:row.status==="active",
   readOnly:template||row.ownership_scope==="platform",template,
   runInBackground:cfg.run_in_background===true,sandboxMode:cfg.sandbox_mode||"workspace-write",
   reasoningEffort:cfg.reasoning_effort||"auto",
   maxConcurrentThreads:cfg.max_concurrent_threads??6,maxSpawnDepth:cfg.max_spawn_depth??1,
   toolProfileKey:cfg.tool_profile_key||null,
   environment:template?null:cfg.environment||null,vaultId:template?null:row.default_vault_id||null,
   updatedAt:isoFromUnix(row.updated_at),version:row.revision||1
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
   runInBackground:body.runInBackground===true,
   jobTitle:String(body.jobTitle||"").trim().slice(0,120)||"Custom agent",
   specialty:String(body.specialty||"").trim().slice(0,120)||"general"};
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
    env.DB.prepare(`SELECT ${fields} FROM agentsam_subagent_profile WHERE ownership_scope='account' AND account_id=? AND status IN ('active','disabled') ORDER BY status ASC, sort_order ASC, display_name COLLATE NOCASE ASC LIMIT 200`).bind(accountId).all(),
    env.DB.prepare(`SELECT ${fields} FROM agentsam_subagent_profile WHERE ownership_scope='platform' AND status='active' ORDER BY sort_order ASC, display_name COLLATE NOCASE ASC LIMIT 120`).all(),
   ]);
   return response({ok:true,agents:(owned.results||[]).map(row=>fromRow(row)),
     templates:(platform.results||[]).map(row=>fromRow(row,true))});
 }
 if(!["POST","PUT","DELETE"].includes(request.method)||
  (request.method==="POST"&&id)||(request.method!=="POST"&&!id))
   return response({ok:false,error:"method_not_allowed"},405);
 if(!mutationsAllowed(request))return response({ok:false,error:"origin_not_allowed"},403);
 if(request.method==="DELETE"){
   const r=await env.DB.prepare(`UPDATE agentsam_subagent_profile SET status='archived',archived_at=unixepoch(),updated_at=unixepoch(),revision=revision+1
     WHERE id=? AND account_id=? AND ownership_scope='account' AND status!='archived'`).bind(id,accountId).run();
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
     const config=JSON.stringify({run_in_background:data.runInBackground,sandbox_mode:data.sandbox,
       reasoning_effort:data.effort,max_concurrent_threads:data.threads});
     await env.DB.prepare(`INSERT INTO agentsam_subagent_profile
       (id,ownership_scope,account_id,slug,display_name,job_title,description,specialty,
        instructions_markdown,model,allowed_tools_json,config_json,status)
       VALUES (?,'account',?,?,?,?,?,?,?,?,?,?,?)`)
       .bind(newId,accountId,data.slug,data.name,data.jobTitle,data.description,data.specialty,
         data.instructions,data.modelId||null,JSON.stringify(data.tools),config,
         raw.active===false?"disabled":"active").run();
     return response({ok:true,agentId:newId},201);
   }
   const updated=await env.DB.prepare(`UPDATE agentsam_subagent_profile SET
      slug=?,display_name=?,description=?,instructions_markdown=?,model=?,allowed_tools_json=?,
      config_json=json_set(config_json,'$.run_in_background',json(?),'$.sandbox_mode',?,'$.reasoning_effort',?,'$.max_concurrent_threads',json(?)),
      status=?,revision=revision+1,updated_at=unixepoch()
      WHERE id=? AND account_id=? AND ownership_scope='account' AND status!='archived'`)
     .bind(data.slug,data.name,data.description,data.instructions,data.modelId||null,
       JSON.stringify(data.tools),JSON.stringify(data.runInBackground),data.sandbox,data.effort,
       JSON.stringify(data.threads),raw.active===false?"disabled":"active",id,accountId).run();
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
const SPEND_COLUMNS={maxCostPerCallUsd:"max_cost_per_call_usd",maxCostPerSessionUsd:"max_cost_per_session_usd"};
const spendLimitValid=value=>value===null||(typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=100000);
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
  maxCostPerCallUsd:raw?.max_cost_per_call_usd??null,
  maxCostPerSessionUsd:raw?.max_cost_per_session_usd??null,
 };
}
async function policy(request,env,accountId){
 const read=()=>env.DB.prepare("SELECT * FROM agentsam_account_policy WHERE account_id=? LIMIT 1").bind(accountId).first();
 if(request.method==="GET"){
   const row=await accountPolicyFor(env.DB,accountId);
   if(!row)return response({ok:false,error:"agent_policy_unavailable"},503);
   return response({ok:true,policy:normalizePolicy(row)});
 }
 if(request.method!=="PUT")return response({ok:false,error:"method_not_allowed"},405);
 if(!mutationsAllowed(request))return response({ok:false,error:"origin_not_allowed"},403);
 if(!request.headers.get("content-type")?.startsWith("application/json"))return response({ok:false,error:"json_content_type_required"},415);
 const {passkey,...raw}=await request.json().catch(()=>null)||{};
 const allowed=new Set([...Object.keys(POLICY_COLUMNS),...Object.keys(SPEND_COLUMNS),"approvalMode","maxSpawnDepth","mcpToolsProtection","ignoreSymlinks"]);
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||!Object.keys(raw).length||
    Object.keys(raw).some(k=>!allowed.has(k))||
    [...Object.keys(POLICY_COLUMNS),"mcpToolsProtection","ignoreSymlinks"].some(k=>k in raw&&typeof raw[k]!=="boolean")||
    Object.keys(SPEND_COLUMNS).some(k=>k in raw&&!spendLimitValid(raw[k]))||
    ("approvalMode" in raw&&!["ask","auto","custom"].includes(raw.approvalMode))||
    ("maxSpawnDepth" in raw&&(!Number.isInteger(raw.maxSpawnDepth)||raw.maxSpawnDepth<0||raw.maxSpawnDepth>5)))
     return response({ok:false,error:"agent_policy_invalid"},400);
 // Loosening how actions run would sidestep per-action approval, and a raised spend
 // limit could be set by the agent it limits. One confirmation covers both.
 const currentRow=await accountPolicyFor(env.DB,accountId);
 if(!currentRow)return response({ok:false,error:"agent_policy_unavailable"},503);
 const current=normalizePolicy(currentRow);
 const loosensMode=raw.approvalMode&&raw.approvalMode!=="ask"&&raw.approvalMode!==current.approvalMode;
 const raisesSpend=Object.keys(SPEND_COLUMNS).some(k=>k in raw&&current[k]!==null&&(raw[k]===null||raw[k]>current[k]));
 if(loosensMode||raisesSpend){
   try{await assertAccountStepUp(request,env,accountId,"policy:"+(raw.approvalMode||current.approvalMode),passkey);}
   catch(error){if(!error?.status)throw error;return response({ok:false,error:error.code},error.status);}
 }
 const assignments=[],values=[];
 for(const [key,column] of Object.entries(POLICY_COLUMNS))if(key in raw){assignments.push(column+"=?");values.push(Number(raw[key]));}
 for(const [key,column] of Object.entries(SPEND_COLUMNS))if(key in raw){assignments.push(column+"=?");values.push(raw[key]);}
 if("approvalMode" in raw){assignments.push("approval_mode=?");values.push(raw.approvalMode);}
 if("maxSpawnDepth" in raw){assignments.push("max_spawn_depth=?");values.push(raw.maxSpawnDepth);}
 const ruleArgs=[];
 if("mcpToolsProtection" in raw)ruleArgs.push("$.mcp.protection",raw.mcpToolsProtection?"true":"false");
 if("ignoreSymlinks" in raw)ruleArgs.push("$.filesystem.follow_symlinks",raw.ignoreSymlinks?"false":"true");
 if(ruleArgs.length){
   assignments.push("rules_json=json_set(rules_json,"+Array.from({length:ruleArgs.length/2},()=> "?,json(?)").join(",")+")");
   values.push(...ruleArgs);
 }
 // Bind the mutation to the policy that was evaluated BEFORE step-up. A concurrent
 // writer must not silently invalidate a security decision or overwrite saved state.
 const result=await env.DB.prepare("UPDATE agentsam_account_policy SET "+assignments.join(",")+",version=version+1,updated_at=datetime('now') WHERE account_id=? AND version=?").bind(...values,accountId,currentRow.version).run();
 if(Number(result?.meta?.changes??result?.changes)!==1)return response({ok:false,error:"agent_policy_conflict"},409);
 const saved=await read();
 if(!saved)return response({ok:false,error:"agent_policy_unavailable"},503);
 const persisted=normalizePolicy(saved);
 if(Object.entries(raw).some(([key,value])=>persisted[key]!==value))return response({ok:false,error:"agent_policy_conflict"},409);
 return response({ok:true,policy:persisted});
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
 if(/\/[^/]+\/(environment|vault)$/.test(path))return handleStudioAgentResources(request,env,accountId);
 if(path==="/api/settings/agents/policy")return policy(request,env,accountId);
 if(path==="/api/settings/agents/policy/trusted-actions")return trustedActions(request,env,accountId);
 return profiles(request,env,accountId);
}
