/**
 * Account-owned hook management backed by the established production tables.
 * Account ID is the ownership boundary; user ID is retained only as actor/audit
 * context and is never used to select, update, or delete hook records.
 * Handler configuration and event payloads are never exposed by this API.
 * Removed hooks are archived so their execution history remains auditable.
 */
const reply=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
const NO_ACCESS=Object.freeze({create:false,update:false,remove:false,toggle:false});
const FULL_ACCESS=Object.freeze({create:true,update:true,remove:true,toggle:true});
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{2,119}$/;
import { STUDIO_HOOK_EVENT_OPTIONS } from './studio-hook-events.js';
const EVENT_TRIGGERS=Object.freeze(Object.fromEntries(STUDIO_HOOK_EVENT_OPTIONS.map(item=>[item.value,item])));
const HANDLERS=new Set(['log_only','workflow']);
const FIELDS=`h.id,h.account_id,h.user_id,h.hook_key,h.provider,h.trigger,h.handler_type,h.event_type,
  h.is_active,h.run_count,h.last_run_at,h.priority,h.workflow_id,h.metadata_json AS metadata,
  (SELECT w.display_name FROM agentsam_workflows w WHERE w.id=h.workflow_id AND w.account_id=h.account_id) AS workflow_name,
  (SELECT COUNT(*) FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.account_id=h.account_id) AS execution_count,
  (SELECT e.status FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.account_id=h.account_id
    ORDER BY e.ran_at DESC LIMIT 1) AS last_status,
  (SELECT e.ran_at FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.account_id=h.account_id
    ORDER BY e.ran_at DESC LIMIT 1) AS last_execution_at,
  (SELECT e.duration_ms FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.account_id=h.account_id
    ORDER BY e.ran_at DESC LIMIT 1) AS last_duration_ms`;
const parse=(value,fallback={})=>{try{const result=JSON.parse(value);return result&&typeof result==='object'&&!Array.isArray(result)?result:fallback;}catch{return fallback;}};
const slug=value=>String(value||'hook').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48)||'hook';
function display(row){
  const metadata=parse(row.metadata);
  const provider=String(row.provider||'account');
  const handlerType=String(row.handler_type||'log_only');
  const lastStatus=row.last_status?String(row.last_status):null;
  const status=lastStatus==='success'?'healthy':['fail','failed','error','timeout'].includes(String(lastStatus||''))?'attention':'unknown';
  return {
    id:String(row.id),name:String(metadata.name||row.hook_key||row.id),subtitle:String(metadata.description||''),
    description:String(metadata.description||''),status,meta:[provider,handlerType].join(' · '),
    enabled:Number(row.is_active)===1,readOnly:provider==='system'||handlerType==='web_push'||!HANDLERS.has(handlerType),
    canToggle:provider!=='system'&&handlerType!=='web_push',
    trigger:String(row.trigger||''),provider,handlerType,
    eventType:row.event_type?String(row.event_type):null,
    runCount:Number(row.execution_count??row.run_count??0),
    lastRunAt:row.last_execution_at||row.last_run_at||null,
    lastStatus,lastDurationMs:Number(row.last_duration_ms)||null,
    priority:Number(row.priority??100),workflowId:row.workflow_id?String(row.workflow_id):null,
    workflowName:row.workflow_name?String(row.workflow_name):null,
  };
}

/** Capability is derived from the installed account-owned schema, never assumed. */
export async function studioHooksAccess(env){
  if(!env?.DB?.prepare)return NO_ACCESS;
  try{
    const [hooks,executions]=await Promise.all([
      env.DB.prepare("PRAGMA table_info('agentsam_hook')").all(),
      env.DB.prepare("PRAGMA table_info('agentsam_hook_execution')").all(),
    ]);
    const hookColumns=new Set((hooks.results||[]).map(row=>row.name));
    const executionColumns=new Set((executions.results||[]).map(row=>row.name));
    const requiredHooks=['id','account_id','scope_type','scope_ref','user_id','provider','trigger','handler_type',
      'handler_config_json','is_active','hook_key','event_type','priority','workflow_id','description','metadata_json',
      'match_json','failure_mode','timeout_ms','revision','created_at_unix','updated_at_unix'];
    const requiredExecutions=['id','account_id','hook_id','user_id','status','receipt_status','ran_at','ran_at_unix',
      'duration_ms','workflow_run_id','source_kind','invocation_id','input_keys_json','output_keys_json',
      'decision','reason','error_code','error_message','receipt_json','correlation_json'];
    return requiredHooks.every(key=>hookColumns.has(key))&&requiredExecutions.every(key=>executionColumns.has(key))
      ?FULL_ACCESS:NO_ACCESS;
  }catch{return NO_ACCESS;}
}

async function readBody(request){
  if(Number(request.headers.get('content-length'))>16_384)throw new Error('hook_payload_too_large');
  const raw=await request.text();
  if(raw.length>16_384)throw new Error('hook_payload_too_large');
  const data=JSON.parse(raw||'{}');
  if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('hook_payload_invalid');
  return data;
}
function validate(data){
  const name=String(data.name||'').trim();
  const description=String(data.description||'').trim();
  const eventType=String(data.eventType||'').trim();
  const handlerType=String(data.handlerType||'log_only').trim();
  const workflowId=String(data.workflowId||'').trim()||null;
  const priority=Number(data.priority??100);
  if(name.length<2||name.length>80||description.length>500||!Object.hasOwn(EVENT_TRIGGERS,eventType)||!HANDLERS.has(handlerType)||
    !Number.isInteger(priority)||priority<1||priority>1000||
    (handlerType==='workflow'&&!workflowId)||(handlerType==='log_only'&&workflowId))return null;
  return {name,description,eventType,trigger:EVENT_TRIGGERS[eventType].trigger,dispatchTrigger:EVENT_TRIGGERS[eventType].dispatchTrigger||EVENT_TRIGGERS[eventType].trigger,handlerType,workflowId,priority,enabled:data.enabled!==false};
}
async function accessibleWorkflow(db,userId,accountId,workflowId){
  return db.prepare(`SELECT w.id,w.account_id,w.display_name,w.revision,w.lifecycle,a.display_name AS account_name,m.role
    FROM agentsam_workflows w
    JOIN account_memberships m ON m.account_id=w.account_id AND m.user_id=? AND m.status='active'
    JOIN accounts a ON a.id=w.account_id AND a.status='active'
    JOIN auth_users u ON u.id=m.user_id AND u.status='active'
    WHERE w.id=? AND w.account_id=? AND w.scope_type='account' AND w.lifecycle='active'
      AND m.role IN ('owner','admin','editor','member') LIMIT 1`).bind(userId,workflowId,accountId).first();
}

export async function handleStudioHooks(request,env,identity={}){
  const userId=String(identity?.userId||'').trim();
  const accountId=String(identity?.accountId||'').trim();
  if(!userId||!accountId)return reply({ok:false,error:'authenticated_account_required'},401);
  const url=new URL(request.url);
  const suffix=url.pathname.slice('/api/settings/hooks'.length);
  const workflowsRoute=suffix==='/workflows';
  const executionsMatch=/^\/([^/]+)\/executions$/.exec(suffix);
  const enabledMatch=/^\/([^/]+)\/enabled$/.exec(suffix);
  const detailMatch=/^\/([^/]+)$/.exec(suffix);
  const rawId=executionsMatch?.[1]||enabledMatch?.[1]||detailMatch?.[1]||null;
  let id=null;
  try{id=rawId?decodeURIComponent(rawId):null;}catch{return reply({ok:false,error:'hook_path_invalid'},404);}
  if(suffix&&!workflowsRoute&&(!rawId||!ID.test(id)))return reply({ok:false,error:'hook_path_invalid'},404);
  const access=await studioHooksAccess(env);
  if(request.method==='GET'&&!id&&!workflowsRoute){
    if(!access.toggle)return reply({ok:false,error:'hooks_unavailable'},503);
    const list=await env.DB.prepare(`SELECT ${FIELDS} FROM agentsam_hook h
      WHERE h.account_id=? AND h.scope_type='account' AND COALESCE(h.handler_type,'')!='web_push'
        AND (CASE WHEN json_valid(h.metadata_json) THEN COALESCE(json_extract(h.metadata_json,'$.archived'),0) ELSE 0 END)=0
      ORDER BY h.is_active DESC,h.priority ASC,h.trigger ASC,h.hook_key COLLATE NOCASE ASC LIMIT 200`)
      .bind(accountId).all();
    return reply({ok:true,hooks:(list.results||[]).map(display),access,events:STUDIO_HOOK_EVENT_OPTIONS.map(({value,label,detail})=>({value,label,detail}))});
  }
  if(request.method==='GET'&&workflowsRoute){
    if(!access.create)return reply({ok:false,error:'hooks_unavailable'},503);
    const workflows=await env.DB.prepare(`SELECT w.id,w.display_name,w.workflow_key,w.revision,w.account_id,a.display_name AS account_name
      FROM agentsam_workflows w JOIN account_memberships m ON m.account_id=w.account_id AND m.user_id=? AND m.status='active'
      JOIN accounts a ON a.id=w.account_id AND a.status='active'
      JOIN auth_users u ON u.id=m.user_id AND u.status='active'
      WHERE w.account_id=? AND w.scope_type='account' AND w.lifecycle='active'
        AND m.role IN ('owner','admin','editor','member')
      ORDER BY w.display_name COLLATE NOCASE LIMIT 200`).bind(userId,accountId).all();
    return reply({ok:true,workflows:(workflows.results||[]).map(row=>({id:String(row.id),name:String(row.display_name),workflowKey:String(row.workflow_key),revision:Number(row.revision),accountId:String(row.account_id),accountName:String(row.account_name||'Account')}))});
  }
  if(request.method==='GET'&&executionsMatch){
    if(!access.toggle)return reply({ok:false,error:'hooks_unavailable'},503);
    const owned=await env.DB.prepare(`SELECT id FROM agentsam_hook WHERE id=? AND account_id=? AND scope_type='account'
      AND (CASE WHEN json_valid(metadata_json) THEN COALESCE(json_extract(metadata_json,'$.archived'),0) ELSE 0 END)=0 LIMIT 1`).bind(id,accountId).first();
    if(!owned)return reply({ok:false,error:'hook_not_found'},404);
    const rows=await env.DB.prepare(`SELECT id,status,receipt_status,event_type,action,actor,target_type,target_id,workflow_run_id,duration_ms,ran_at
      FROM agentsam_hook_execution WHERE hook_id=? AND account_id=? ORDER BY ran_at DESC LIMIT 30`).bind(id,accountId).all();
    return reply({ok:true,executions:(rows.results||[]).map(row=>({
      id:String(row.id),status:String(row.status),receiptStatus:row.receipt_status?String(row.receipt_status):null,eventType:row.event_type?String(row.event_type):null,
      action:row.action?String(row.action):null,actor:row.actor?String(row.actor):null,
      targetType:row.target_type?String(row.target_type):null,targetId:row.target_id?String(row.target_id):null,
      workflowRunId:row.workflow_run_id?String(row.workflow_run_id):null,
      durationMs:Number(row.duration_ms)||null,ranAt:row.ran_at?String(row.ran_at):null,
    }))});
  }
  const toggling=Boolean(enabledMatch);
  if(!['POST','PUT','DELETE'].includes(request.method)||
    (request.method==='POST'&&(id||workflowsRoute))||
    (request.method!=='POST'&&!id)||
    (toggling&&request.method!=='PUT')||
    (executionsMatch||workflowsRoute))return reply({ok:false,error:'method_not_allowed'},405);
  if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)
    return reply({ok:false,error:'origin_not_allowed'},403);
  if(!access.create)return reply({ok:false,error:'hooks_unavailable'},503);
  const current=id?await env.DB.prepare(`SELECT id,account_id,user_id,provider,handler_type,metadata_json
    FROM agentsam_hook WHERE id=? AND account_id=? AND scope_type='account' LIMIT 1`).bind(id,accountId).first():null;
  if(id&&(!current||parse(current.metadata_json).archived===true))return reply({ok:false,error:'hook_not_found'},404);
  if(current&&(current.provider==='system'||current.handler_type==='web_push'))
    return reply({ok:false,error:'hook_managed_by_platform'},409);
  if(current&&!toggling&&!HANDLERS.has(current.handler_type||'log_only'))
    return reply({ok:false,error:'hook_managed_by_provider'},409);
  if(request.method==='DELETE'){
    const metadata=parse(current.metadata_json);
    metadata.archived=true;metadata.archived_at=new Date().toISOString();
    const serialized=JSON.stringify(metadata);
    const removed=await env.DB.prepare(`UPDATE agentsam_hook SET is_active=0,metadata=?,metadata_json=?,updated_at=datetime('now'),
      updated_at_unix=unixepoch(),revision=revision+1
      WHERE id=? AND account_id=? AND scope_type='account' AND provider!='system' AND COALESCE(handler_type,'')!='web_push'`)
      .bind(serialized,serialized,id,accountId).run();
    return Number(removed.meta?.changes||0)===1?reply({ok:true,archived:true}):reply({ok:false,error:'hook_not_found'},404);
  }
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    return reply({ok:false,error:'json_content_type_required'},415);
  let data;try{data=await readBody(request);}catch(error){return reply({ok:false,error:error.message==='hook_payload_too_large'?error.message:'hook_payload_invalid'},400);}
  if(toggling){
    if(typeof data.enabled!=='boolean')return reply({ok:false,error:'hook_enabled_invalid'},400);
    const changed=await env.DB.prepare(`UPDATE agentsam_hook SET is_active=?,updated_at=datetime('now'),
      updated_at_unix=unixepoch(),revision=revision+1
      WHERE id=? AND account_id=? AND scope_type='account' AND provider!='system' AND COALESCE(handler_type,'')!='web_push'
        AND (CASE WHEN json_valid(metadata_json) THEN COALESCE(json_extract(metadata_json,'$.archived'),0) ELSE 0 END)=0`)
      .bind(data.enabled?1:0,id,accountId).run();
    return Number(changed.meta?.changes||0)===1?reply({ok:true,enabled:data.enabled}):reply({ok:false,error:'hook_not_found'},404);
  }
  const value=validate(data);
  if(!value)return reply({ok:false,error:'hook_validation_failed'},400);
  if(value.workflowId){
    const workflow=await accessibleWorkflow(env.DB,userId,accountId,value.workflowId);
    if(!workflow)return reply({ok:false,error:'hook_workflow_not_available'},400);
  }
  const hookKey=slug(value.name);
  const duplicate=await env.DB.prepare(`SELECT id FROM agentsam_hook WHERE account_id=? AND scope_type='account'
    AND hook_key=? AND id!=COALESCE(?, '')
    AND (CASE WHEN json_valid(metadata_json) THEN COALESCE(json_extract(metadata_json,'$.archived'),0) ELSE 0 END)=0 LIMIT 1`)
    .bind(accountId,hookKey,id||'').first();
  if(duplicate)return reply({ok:false,error:'hook_name_conflict'},409);
  const metadata=current?parse(current.metadata_json):{};
  metadata.name=value.name;
  metadata.description=value.description;
  metadata.archived=false;
  metadata.managed_by='settings';
  const metadataJson=JSON.stringify(metadata);
  const matchJson=JSON.stringify({eventType:value.eventType,trigger:value.dispatchTrigger});
  if(request.method==='POST'){
    const newId=`hook_${crypto.randomUUID().replaceAll('-','').slice(0,16)}`;
    await env.DB.prepare(`INSERT INTO agentsam_hook
      (id,account_id,scope_type,scope_ref,source_kind,user_id,provider,trigger,command,target_id,metadata,metadata_json,
       is_active,created_at,event_type,hook_key,handler_type,handler_config,handler_config_json,match_json,
       failure_mode,timeout_ms,priority,updated_at,workflow_id,description,revision,created_at_unix,updated_at_unix)
      VALUES(?,?,'account',?,'stored',?,'account',?,'','',?,?,?,datetime('now'),?,?,?,'{}','{}',?,'open',15000,?,
        datetime('now'),?,?,1,unixepoch(),unixepoch())`)
      .bind(newId,accountId,accountId,userId,value.trigger,metadataJson,metadataJson,value.enabled?1:0,
        value.eventType,hookKey,value.handlerType,matchJson,value.priority,value.workflowId,value.description).run();
    return reply({ok:true,id:newId},201);
  }
  const changed=await env.DB.prepare(`UPDATE agentsam_hook SET trigger=?,event_type=?,hook_key=?,handler_type=?,
    handler_config='{}',handler_config_json='{}',match_json=?,failure_mode='open',timeout_ms=15000,
    priority=?,workflow_id=?,metadata=?,metadata_json=?,description=?,is_active=?,revision=revision+1,
    updated_at=datetime('now'),updated_at_unix=unixepoch()
    WHERE id=? AND account_id=? AND scope_type='account' AND provider!='system' AND COALESCE(handler_type,'')!='web_push'
      AND (CASE WHEN json_valid(metadata_json) THEN COALESCE(json_extract(metadata_json,'$.archived'),0) ELSE 0 END)=0`)
    .bind(value.trigger,value.eventType,hookKey,value.handlerType,matchJson,value.priority,value.workflowId,
      metadataJson,metadataJson,value.description,value.enabled?1:0,id,accountId).run();
  return Number(changed.meta?.changes||0)===1?reply({ok:true,id}):reply({ok:false,error:'hook_not_found'},404);
}
