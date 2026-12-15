/**
 * Account-owned hook management backed by the established production tables.
 * account_id is the sole ownership boundary. user_id is creator/audit metadata.
 * Handler configuration and event payloads are never exposed by this API.
 * Removed hooks are archived so their execution history remains auditable.
 */
const reply=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
const NO_ACCESS=Object.freeze({create:false,update:false,remove:false,toggle:false});
const FULL_ACCESS=Object.freeze({create:true,update:true,remove:true,toggle:true});
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{2,119}$/;
const EVENT_TRIGGERS=Object.freeze({
  'workflow.started':'start',
  'workflow.completed':'stop',
  'workflow.failed':'error',
});
const HANDLERS=new Set(['log_only','workflow']);
const FIELDS=`h.id,h.user_id,h.hook_key,h.provider,h.trigger,h.handler_type,h.event_type,
  h.is_active,h.run_count,h.last_run_at,h.priority,h.workflow_id,h.metadata,
  (SELECT w.display_name FROM agentsam_workflows w WHERE w.id=h.workflow_id AND w.account_id=h.account_id) AS workflow_name,
  (SELECT COUNT(*) FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.account_id=h.account_id) AS execution_count,
  (SELECT e.receipt_status FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.account_id=h.account_id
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
  const status=lastStatus==='completed'?'healthy':lastStatus==='failed'?'attention':'unknown';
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

/** Capability is derived from the installed production schema, never assumed. */
export async function studioHooksAccess(env){
  if(!env?.DB?.prepare)return NO_ACCESS;
  try{
    const [hooks,executions]=await Promise.all([
      env.DB.prepare("PRAGMA table_info('agentsam_hook')").all(),
      env.DB.prepare("PRAGMA table_info('agentsam_hook_execution')").all(),
    ]);
    const hookColumns=new Set((hooks.results||[]).map(row=>row.name));
    const executionColumns=new Set((executions.results||[]).map(row=>row.name));
    const requiredHooks=['id','account_id','user_id','provider','trigger','handler_type','handler_config','is_active','hook_key','event_type','priority','workflow_id','metadata'];
    const requiredExecutions=['id','account_id','hook_id','user_id','status','receipt_status','receipt_json','invocation_id','input_keys_json','output_keys_json','error_code','error_message','correlation_json','ran_at_unix','ran_at','duration_ms','workflow_run_id'];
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
  if(name.length<2||name.length>80||description.length>500||!EVENT_TRIGGERS[eventType]||!HANDLERS.has(handlerType)||
    !Number.isInteger(priority)||priority<1||priority>1000||
    (handlerType==='workflow'&&!workflowId)||(handlerType==='log_only'&&workflowId))return null;
  return {name,description,eventType,trigger:EVENT_TRIGGERS[eventType],handlerType,workflowId,priority,enabled:data.enabled!==false};
}
async function accessibleWorkflow(db,accountId,workflowId){
  return db.prepare(`SELECT w.id,w.account_id,w.display_name,w.revision,w.lifecycle,a.display_name AS account_name
    FROM agentsam_workflows w
    JOIN accounts a ON a.id=w.account_id AND a.status='active'
    WHERE w.id=? AND w.account_id=? AND w.scope_type='account' AND w.lifecycle='active' LIMIT 1`)
    .bind(workflowId,accountId).first();
}

export async function handleStudioHooks(request,env,identity={}){
  const accountId=identity?.accountId;
  const userId=identity?.userId;
  if(!accountId||!userId)return reply({ok:false,error:'unauthorized'},401);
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
      WHERE h.account_id=? AND COALESCE(h.handler_type,'')!='web_push'
        AND (CASE WHEN json_valid(h.metadata) THEN COALESCE(json_extract(h.metadata,'$.archived'),0) ELSE 0 END)=0
      ORDER BY h.is_active DESC,h.priority ASC,h.trigger ASC,h.hook_key COLLATE NOCASE ASC LIMIT 200`)
      .bind(accountId).all();
    return reply({ok:true,hooks:(list.results||[]).map(display),access});
  }
  if(request.method==='GET'&&workflowsRoute){
    if(!access.create)return reply({ok:false,error:'hooks_unavailable'},503);
    const workflows=await env.DB.prepare(`SELECT w.id,w.display_name,w.workflow_key,w.revision,w.account_id,a.display_name AS account_name
      FROM agentsam_workflows w JOIN accounts a ON a.id=w.account_id AND a.status='active'
      WHERE w.account_id=? AND w.scope_type='account' AND w.lifecycle='active'
      ORDER BY a.display_name,w.display_name COLLATE NOCASE LIMIT 200`).bind(accountId).all();
    return reply({ok:true,workflows:(workflows.results||[]).map(row=>({id:String(row.id),name:String(row.display_name),workflowKey:String(row.workflow_key),revision:Number(row.revision),accountId:String(row.account_id),accountName:String(row.account_name||'Account')}))});
  }
  if(request.method==='GET'&&executionsMatch){
    if(!access.toggle)return reply({ok:false,error:'hooks_unavailable'},503);
    const owned=await env.DB.prepare(`SELECT id FROM agentsam_hook WHERE id=? AND account_id=?
      AND (CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata,'$.archived'),0) ELSE 0 END)=0 LIMIT 1`).bind(id,accountId).first();
    if(!owned)return reply({ok:false,error:'hook_not_found'},404);
    const rows=await env.DB.prepare(`SELECT id,status AS legacy_status,receipt_status,receipt_json,event_type,action,actor,target_type,target_id,workflow_run_id,duration_ms,ran_at
      FROM agentsam_hook_execution WHERE hook_id=? AND account_id=? ORDER BY ran_at DESC LIMIT 30`).bind(id,accountId).all();
    return reply({ok:true,executions:(rows.results||[]).map(row=>{
      const candidate=parse(row.receipt_json,null);
      const receipt=candidate?.schema==='agentsam.hook-execution-receipt.v1'?candidate:null;
      return {
        id:String(row.id),status:String(receipt?.status||row.receipt_status||row.legacy_status),
        legacyStatus:row.legacy_status?String(row.legacy_status):null,receipt,
        eventType:row.event_type?String(row.event_type):null,
        action:row.action?String(row.action):null,actor:row.actor?String(row.actor):null,
        targetType:row.target_type?String(row.target_type):null,targetId:row.target_id?String(row.target_id):null,
        workflowRunId:row.workflow_run_id?String(row.workflow_run_id):null,
        durationMs:Number(row.duration_ms)||null,ranAt:row.ran_at?String(row.ran_at):null,
      };
    })});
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
  const current=id?await env.DB.prepare(`SELECT id,account_id,user_id,provider,handler_type,metadata FROM agentsam_hook WHERE id=? AND account_id=? LIMIT 1`).bind(id,accountId).first():null;
  if(id&&(!current||parse(current.metadata).archived===true))return reply({ok:false,error:'hook_not_found'},404);
  if(current&&(current.provider==='system'||current.handler_type==='web_push'))
    return reply({ok:false,error:'hook_managed_by_platform'},409);
  if(current&&!toggling&&!HANDLERS.has(current.handler_type||'log_only'))
    return reply({ok:false,error:'hook_managed_by_provider'},409);
  if(request.method==='DELETE'){
    const metadata=parse(current.metadata);
    metadata.archived=true;metadata.archived_at=new Date().toISOString();
    const removed=await env.DB.prepare(`UPDATE agentsam_hook SET is_active=0,metadata=?,updated_at=datetime('now')
      WHERE id=? AND account_id=? AND provider!='system' AND COALESCE(handler_type,'')!='web_push'`)
      .bind(JSON.stringify(metadata),id,accountId).run();
    return Number(removed.meta?.changes||0)===1?reply({ok:true,archived:true}):reply({ok:false,error:'hook_not_found'},404);
  }
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    return reply({ok:false,error:'json_content_type_required'},415);
  let data;try{data=await readBody(request);}catch(error){return reply({ok:false,error:error.message==='hook_payload_too_large'?error.message:'hook_payload_invalid'},400);}
  if(toggling){
    if(typeof data.enabled!=='boolean')return reply({ok:false,error:'hook_enabled_invalid'},400);
    const changed=await env.DB.prepare(`UPDATE agentsam_hook SET is_active=?,updated_at=datetime('now')
      WHERE id=? AND account_id=? AND provider!='system' AND COALESCE(handler_type,'')!='web_push'
        AND (CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata,'$.archived'),0) ELSE 0 END)=0`)
      .bind(data.enabled?1:0,id,accountId).run();
    return Number(changed.meta?.changes||0)===1?reply({ok:true,enabled:data.enabled}):reply({ok:false,error:'hook_not_found'},404);
  }
  const value=validate(data);
  if(!value)return reply({ok:false,error:'hook_validation_failed'},400);
  if(value.workflowId){
    const workflow=await accessibleWorkflow(env.DB,accountId,value.workflowId);
    if(!workflow)return reply({ok:false,error:'hook_workflow_not_available'},400);
  }
  const hookKey=slug(value.name);
  const duplicate=await env.DB.prepare(`SELECT id FROM agentsam_hook WHERE account_id=? AND hook_key=? AND id!=COALESCE(?, '')
    AND (CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata,'$.archived'),0) ELSE 0 END)=0 LIMIT 1`)
    .bind(accountId,hookKey,id||'').first();
  if(duplicate)return reply({ok:false,error:'hook_name_conflict'},409);
  const metadata=current?parse(current.metadata):{};
  metadata.name=value.name;
  metadata.description=value.description;
  metadata.archived=false;
  metadata.managed_by='settings';
  if(request.method==='POST'){
    const newId=`hook_${crypto.randomUUID().replaceAll('-','').slice(0,16)}`;
    await env.DB.prepare(`INSERT INTO agentsam_hook
      (id,account_id,user_id,provider,trigger,command,target_id,metadata,is_active,created_at,event_type,hook_key,handler_type,handler_config,priority,updated_at,workflow_id)
      VALUES(?,?,?,'account',?,'','',?,?,datetime('now'),?,?,?,'{}',?,datetime('now'),?)`)
      .bind(newId,accountId,userId,value.trigger,JSON.stringify(metadata),value.enabled?1:0,value.eventType,hookKey,value.handlerType,value.priority,value.workflowId).run();
    return reply({ok:true,id:newId},201);
  }
  const changed=await env.DB.prepare(`UPDATE agentsam_hook SET trigger=?,event_type=?,hook_key=?,handler_type=?,handler_config='{}',
    priority=?,workflow_id=?,metadata=?,is_active=?,updated_at=datetime('now')
    WHERE id=? AND account_id=? AND provider!='system' AND COALESCE(handler_type,'')!='web_push'
      AND (CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata,'$.archived'),0) ELSE 0 END)=0`)
    .bind(value.trigger,value.eventType,hookKey,value.handlerType,value.priority,value.workflowId,JSON.stringify(metadata),value.enabled?1:0,id,accountId).run();
  return Number(changed.meta?.changes||0)===1?reply({ok:true,id}):reply({ok:false,error:'hook_not_found'},404);
}
