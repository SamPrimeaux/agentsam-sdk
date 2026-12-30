// Existing account approval queue is the authority; no second OAuth grant,
// no new approval store and no model-supplied approval boolean.
import { getAgentApproval, requestAgentApproval } from '@inneranimalmedia/agentsam-sdk/acp/dependencies';

function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
async function requestHash(tool,args,authority,conversationId){
  const bytes=new TextEncoder().encode(JSON.stringify(canonical({toolId:tool.id,toolKey:tool.tool_key,
    handlerKey:tool.handler_key,risk:tool.risk_level,access:tool.connector_access_class,args,authority,conversationId})));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}
function blocked(code,approvalId){
  return Object.assign(new Error(code),{code,approvalId});
}
export async function authorizeConnectedToolAction(db,{accountId,authority,sessionId,conversationId,approvalId,tool,args}){
  if(!accountId||!authority||!tool.id||!tool.tool_key)throw blocked('approval_context_unavailable');
  const hash=await requestHash(tool,args,authority,conversationId||null);
  if(!approvalId){
    // A retry from the same authenticated authority/conversation should
    // reconcile its unresolved exact request rather than prompt again.
    const existing=await db.prepare(`SELECT id FROM agentsam_approval_queue
      WHERE account_id=? AND tool_id=? AND tool_key=? AND status IN ('pending','approved')
        AND expires_at>unixepoch() AND json_extract(metadata_json,'$.approval_owner')='connected-tool'
        AND json_extract(metadata_json,'$.request_hash')=? AND json_extract(metadata_json,'$.authority')=?
        AND json_extract(metadata_json,'$.execution_claimed_at') IS NULL
      ORDER BY created_at DESC LIMIT 1`).bind(accountId,tool.id,tool.tool_key,hash,authority).first();
    approvalId=existing?.id||null;
  }
  if(!approvalId){
    const approval=await requestAgentApproval(db,{
      account_id:accountId,session_id:sessionId||null,conversation_id:conversationId||null,
      capability_key:tool.capability_key,tool_id:tool.id,tool_key:tool.tool_key,
      tool_name:tool.display_name||tool.tool_key,handler_key:tool.handler_key,
      action_summary:'Execute '+(tool.display_name||tool.tool_key),
      sanitized_input:args,metadata:{request_hash:hash,approval_owner:'connected-tool',authority},
      risk_level:['low','medium','high','critical'].includes(tool.risk_level)?tool.risk_level:'medium',
      approval_type:'tool',
    });
    throw blocked('approval_required',approval.id);
  }
  const approval=await getAgentApproval(db,approvalId,accountId);
  if(!approval||approval.toolId!==tool.id||approval.toolKey!==tool.tool_key
    ||approval.metadata?.approval_owner!=='connected-tool'||approval.metadata?.request_hash!==hash
    ||approval.metadata?.authority!==authority)throw blocked('approval_request_mismatch');
  if(approval.expiresAt==null||approval.expiresAt<=Date.now())throw blocked('approval_expired',approvalId);
  if(approval.status==='pending')throw blocked('approval_required',approvalId);
  if(approval.status!=='approved')throw blocked('approval_'+approval.status,approvalId);
  // Atomically claim once before provider dispatch. A transport failure also
  // consumes the approval: retry needs a new deliberate action, not a replay.
  const claim=await db.prepare(`UPDATE agentsam_approval_queue
    SET metadata_json=json_set(metadata_json,'$.execution_claimed_at',unixepoch())
    WHERE id=? AND account_id=? AND status='approved' AND expires_at>unixepoch()
      AND json_extract(metadata_json,'$.request_hash')=?
      AND json_extract(metadata_json,'$.execution_claimed_at') IS NULL`)
    .bind(approvalId,accountId,hash).run();
  if(Number(claim?.meta?.changes||0)!==1)throw blocked('approval_already_consumed',approvalId);
  return true;
}

