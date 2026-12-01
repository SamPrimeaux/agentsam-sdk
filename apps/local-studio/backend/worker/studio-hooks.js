/**
 * Account-visible lifecycle hooks backed by the existing agentsam_hook and
 * agentsam_hook_execution registries. Secrets, command bodies and handler_config
 * never leave the Worker. Platform-owned handlers are visible but immutable.
 */
const reply=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
const NO_ACCESS=Object.freeze({create:false,update:false,remove:false,toggle:false});
const ACCESS=Object.freeze({create:false,update:false,remove:false,toggle:true});
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{2,119}$/;
const FIELDS=`h.id,h.hook_key,h.provider,h.trigger,h.handler_type,h.event_type,
  h.is_active,h.run_count,h.last_run_at,h.priority,h.workflow_id,
  (SELECT COUNT(*) FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.user_id=h.user_id) AS execution_count,
  (SELECT e.status FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.user_id=h.user_id
    ORDER BY e.ran_at DESC LIMIT 1) AS last_status,
  (SELECT e.ran_at FROM agentsam_hook_execution e WHERE e.hook_id=h.id AND e.user_id=h.user_id
    ORDER BY e.ran_at DESC LIMIT 1) AS last_execution_at`;

function display(row){
  const provider=String(row.provider||'system');
  const handlerType=String(row.handler_type||'log_only');
  const lastStatus=row.last_status?String(row.last_status):null;
  const status=lastStatus==='success'?'healthy':['fail','failed','error','timeout'].includes(String(lastStatus||''))?'attention':'unknown';
  return {
    id:String(row.id),name:String(row.hook_key||row.id),
    subtitle:[row.event_type||row.trigger,handlerType].filter(Boolean).join(' · '),
    status,meta:[provider,handlerType].join(' · '),
    enabled:Number(row.is_active)===1,readOnly:provider==='system',
    trigger:String(row.trigger||''),provider,handlerType,
    eventType:row.event_type?String(row.event_type):null,
    runCount:Number(row.execution_count??row.run_count??0),
    lastRunAt:row.last_execution_at||row.last_run_at||null,
    lastStatus,priority:Number(row.priority??100),
    workflowId:row.workflow_id?String(row.workflow_id):null,
  };
}

export async function studioHooksAccess(env){
  if(!env?.DB?.prepare)return NO_ACCESS;
  try{
    const [hooks,executions]=await Promise.all([
      env.DB.prepare("PRAGMA table_info('agentsam_hook')").all(),
      env.DB.prepare("PRAGMA table_info('agentsam_hook_execution')").all(),
    ]);
    const hookColumns=new Set((hooks.results||[]).map(row=>row.name));
    const executionColumns=new Set((executions.results||[]).map(row=>row.name));
    const requiredHooks=['id','user_id','provider','trigger','handler_type','is_active','hook_key','event_type','priority','workflow_id'];
    const requiredExecutions=['hook_id','user_id','status','ran_at'];
    return requiredHooks.every(key=>hookColumns.has(key))&&requiredExecutions.every(key=>executionColumns.has(key))
      ?ACCESS:NO_ACCESS;
  }catch{return NO_ACCESS;}
}

export async function handleStudioHooks(request,env,accountId){
  if(!accountId)return reply({ok:false,error:'unauthorized'},401);
  const url=new URL(request.url);
  const suffix=url.pathname.slice('/api/settings/hooks'.length);
  const match=/^\/([^/]+)\/enabled$/.exec(suffix);
  if(suffix&&(!match||!ID.test(decodeURIComponent(match[1]))))
    return reply({ok:false,error:'hook_path_invalid'},404);
  const id=match?decodeURIComponent(match[1]):null;
  const access=await studioHooksAccess(env);
  if(request.method==='GET'&&!id){
    if(!access.toggle)return reply({ok:false,error:'hooks_unavailable'},503);
    const list=await env.DB.prepare(`SELECT ${FIELDS} FROM agentsam_hook h
      WHERE h.user_id=? AND COALESCE(h.handler_type,'')!='web_push'
      ORDER BY h.is_active DESC,h.priority ASC,h.trigger ASC,h.hook_key COLLATE NOCASE ASC LIMIT 200`)
      .bind(accountId).all();
    return reply({ok:true,hooks:(list.results||[]).map(display),access});
  }
  if(request.method!=='PUT'||!id)return reply({ok:false,error:'method_not_allowed'},405);
  if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)
    return reply({ok:false,error:'origin_not_allowed'},403);
  if(!access.toggle)return reply({ok:false,error:'hooks_unavailable'},503);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    return reply({ok:false,error:'json_content_type_required'},415);
  const data=await request.json().catch(()=>null);
  if(!data||typeof data.enabled!=='boolean')return reply({ok:false,error:'hook_enabled_invalid'},400);
  const current=await env.DB.prepare(`SELECT provider,handler_type FROM agentsam_hook WHERE id=? AND user_id=? LIMIT 1`)
    .bind(id,accountId).first();
  if(!current)return reply({ok:false,error:'hook_not_found'},404);
  if(current.provider==='system'||current.handler_type==='web_push')
    return reply({ok:false,error:'hook_managed_by_platform'},409);
  const changed=await env.DB.prepare(`UPDATE agentsam_hook SET is_active=?,updated_at=datetime('now')
    WHERE id=? AND user_id=? AND provider!='system' AND COALESCE(handler_type,'')!='web_push'`)
    .bind(data.enabled?1:0,id,accountId).run();
  return Number(changed.meta?.changes||0)===1
    ?reply({ok:true,enabled:data.enabled})
    :reply({ok:false,error:'hook_not_found_or_managed'},404);
}
