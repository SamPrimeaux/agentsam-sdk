// Account policy is an additional restriction, never a device or provider grant.
const RANK={low:0,medium:1,high:2,critical:3};
const REMOTE=new Set(["remote_jsonrpc","iam_mcp_catalog","http_rest","http_graphql","webhook"]);
export function routineRead(tool){
 return tool?.connector_access_class==="read"&&tool.risk_level==="low"&&
  !tool.requires_approval&&!tool.requires_confirmation&&
  !tool.max_calls_per_session;
}
export async function accountPolicyFor(db,accountId){
 return db.prepare("SELECT * FROM agentsam_account_policy WHERE account_id=?").bind(accountId).first();
}
export function evaluateAccountToolPolicy(policy,tool,grants=[]){
 const mcp=tool.plugin_kind==="mcp"||["remote_jsonrpc","iam_mcp_catalog"].includes(tool.plugin_transport);
 if(policy?.mcp_enabled===0&&mcp)return {allowed:false,needsApproval:true};
 if(policy?.network_enabled===0&&REMOTE.has(tool.plugin_transport))return {allowed:false,needsApproval:true};
 if(policy&&(!Object.hasOwn(RANK,tool.risk_level)||!Object.hasOwn(RANK,policy.max_tool_risk)||RANK[tool.risk_level]>RANK[policy.max_tool_risk]))return {allowed:false,needsApproval:true};
 if(grants.some(g=>g.is_allowed!==1||g.preference==="deny"))return {allowed:false,needsApproval:true};
 // Required confirmations, write operations, and scoped grants are never
 // automatically elevated by account preferences.
 const trusted=routineRead(tool)&&grants.some(g=>g.is_allowed===1&&g.preference==="allow"&&!g.agent_id&&!g.requires_approval&&!g.max_calls_per_day&&!g.risk_level_override);
 return {allowed:true,needsApproval:routineRead(tool)?!(policy?.approval_mode==="auto"&&trusted):false};
}
export async function getAccountToolGrants(db,accountId,toolKey){
 return (await db.prepare("SELECT is_allowed,preference,agent_id,requires_approval,max_calls_per_day,risk_level_override FROM agentsam_mcp_allowlist WHERE user_id=? AND workspace_id='' AND tool_key=?").bind(accountId,toolKey).all()).results||[];
}
