/** Account-authenticated, explicitly opted-in local observations, never merge authority. */
import { dispatchStudioHookEvent } from './studio-hook-runtime.js';

import { LOCAL_HOOK_EVENTS } from './studio-hook-events.js';
const reply = (body,status=200) => Response.json(body,{status,headers:{'cache-control':'no-store'}});
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES=2048;
async function enabledEvents(db,accountId) {
  const rows=await db.prepare("SELECT DISTINCT event_type FROM agentsam_hook WHERE account_id=? AND scope_type='account' AND is_active=1 AND event_type IN (?,?,?) AND handler_type IN ('log_only','workflow') AND (CASE WHEN json_valid(metadata_json) THEN COALESCE(json_extract(metadata_json,'$.archived'),0) ELSE 0 END)=0")
    .bind(accountId,...LOCAL_HOOK_EVENTS).all();
  return (rows.results||[]).map(row=>row.event_type).filter(key=>LOCAL_HOOK_EVENTS.includes(key));
}
async function boundedJson(request) {
  if(Number(request.headers.get('content-length'))>MAX_BYTES)throw new Error('payload_too_large');
  const reader=request.body?.getReader();if(!reader)throw new Error('invalid_payload');
  const decoder=new TextDecoder();let size=0,text='';
  try {
    while(true){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>MAX_BYTES)throw new Error('payload_too_large');
      text+=decoder.decode(value,{stream:true});}
    text+=decoder.decode();
  } finally {await reader.cancel().catch(()=>{});}
  const body=JSON.parse(text);
  if(!body||typeof body!=='object'||Array.isArray(body)
    ||Object.keys(body).some(key=>!['event','eventId','sessionId'].includes(key))
    ||!LOCAL_HOOK_EVENTS.includes(body.event)||typeof body.eventId!=='string'||!uuidPattern.test(body.eventId)
    ||typeof body.sessionId!=='string'||!idPattern.test(body.sessionId))throw new Error('invalid_payload');
  return body;
}
export async function handleStudioLifecycleHooks(request,env,{accountId,userId}={},deps={}) {
  if(!accountId||!userId)return reply({ok:false,error:'authenticated_account_required'},401);
  if(!env?.DB?.prepare)return reply({ok:false,error:'database_unavailable'},503);
  const origin=request.headers.get('origin');
  if(origin&&origin!==new URL(request.url).origin)return reply({ok:false,error:'origin_not_allowed'},403);
  if(!['GET','POST'].includes(request.method))return reply({ok:false,error:'method_not_allowed'},405);
  try {
    const member=await env.DB.prepare("SELECT m.role FROM account_memberships m JOIN accounts a ON a.id=m.account_id AND a.status='active' JOIN auth_users u ON u.id=m.user_id AND u.status='active' WHERE m.account_id=? AND m.user_id=? AND m.status='active' AND m.role IN ('owner','admin','editor','member') LIMIT 1").bind(accountId,userId).first();
    if(!member)return reply({ok:false,error:'account_membership_required'},403);
    if(request.method==='GET')return reply({ok:true,events:await enabledEvents(env.DB,accountId)});
    if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return reply({ok:false,error:'json_content_type_required'},415);
    let body;
    try {body=await boundedJson(request);} catch(error){return reply({ok:false,error:error.message==='payload_too_large'?'payload_too_large':'invalid_payload'},error.message==='payload_too_large'?413:400);}
    if(!(await enabledEvents(env.DB,accountId)).includes(body.event))return reply({ok:true,accepted:false,dispatched:0});
    const eventId='cli:'+userId+':'+body.event+':'+body.eventId;
    const dispatch=deps.dispatch||dispatchStudioHookEvent;
    const result=await dispatch(env,{
      id:eventId,eventKey:body.event,accountId,occurredAt:Date.now(),
      source:{kind:'user',ref:'agentsam-cli'},
      metadata:{trigger:body.event,actorUserId:userId,idempotencyKey:eventId},
      payload:{sessionId:body.sessionId,observation:true},
    },{
      log_only:async()=>({metadata:{recorded:true}}),
      // Run as the authenticated initiator, NOT the hook owner's principal.
      workflow:async(args)=>{
        const run=deps.startWorkflow||(await import('./work-workflow-runtime.js')).startWorkflowFromHook;
        const load=deps.loadWorkflow||(await import('./work-workflows.js')).loadAccountWorkflow;
        return run(env,args,load);
      },
    },{exactEventOnly:true});
    if(!result.ok)return reply({ok:false,error:'hook_dispatch_failed',dispatched:Number(result.dispatched)||0},502);
    return reply({ok:true,accepted:true,dispatched:Number(result.dispatched)||0,duplicates:result.duplicates?.length||0});
  }catch{return reply({ok:false,error:'lifecycle_hooks_unavailable'},503);}
}
