import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioHooks } from './studio-hooks.js';

const hookColumns=['id','account_id','scope_type','scope_ref','source_kind','user_id','provider','trigger','handler_type',
  'handler_config_json','is_active','hook_key','event_type','priority','workflow_id','metadata_json','match_json',
  'failure_mode','timeout_ms','revision','description','handler_config','metadata','command','target_id','run_count','last_run_at','updated_at','created_at','created_at_unix','updated_at_unix'];
const executionColumns=['id','account_id','hook_id','user_id','status','receipt_status','ran_at','ran_at_unix','duration_ms','workflow_run_id','source_kind','invocation_id','input_keys_json','output_keys_json','decision','reason','error_code','error_message','receipt_json','correlation_json'];
function fakeDb({hooks=[],workflows=[],executions=[],schemaAvailable=true}={}){
  const state={hooks:hooks.map(row=>({...row})),workflows:workflows.map(row=>({...row})),executions:executions.map(row=>({...row})),queries:[]};
  return {state,prepare(sql){
    let args=[];
    const statement={
      bind(...values){args=values;return statement;},
      all:async()=>{
        state.queries.push({sql,args});
        if(sql.includes("PRAGMA table_info('agentsam_hook')"))return {results:schemaAvailable?hookColumns.map(name=>({name})):[]};
        if(sql.includes("PRAGMA table_info('agentsam_hook_execution')"))return {results:schemaAvailable?executionColumns.map(name=>({name})):[]};
        if(sql.includes('FROM agentsam_hook h'))return {results:state.hooks.filter(row=>row.account_id===args[0]&&row.scope_type==='account'&&row.handler_type!=='web_push'&&!JSON.parse(row.metadata_json||'{}').archived)};
        if(sql.includes('FROM agentsam_workflows w'))return {results:state.workflows.filter(row=>row.account_id===args[1]&&row.lifecycle==='active')};
        if(sql.includes('FROM agentsam_hook_execution WHERE hook_id=?'))return {results:state.executions.filter(row=>row.hook_id===args[0]&&row.account_id===args[1])};
        throw new Error('unexpected_all:'+sql);
      },
      first:async()=>{
        state.queries.push({sql,args});
        if(sql.includes('FROM agentsam_hook WHERE id=? AND account_id=?')){
          const row=state.hooks.find(item=>item.id===args[0]&&item.account_id===args[1]&&item.scope_type==='account');
          return row?{id:row.id,account_id:row.account_id,user_id:row.user_id,provider:row.provider,handler_type:row.handler_type,metadata_json:row.metadata_json}:null;
        }
        if(sql.includes('SELECT id FROM agentsam_hook WHERE id=? AND account_id=?')){
          const row=state.hooks.find(item=>item.id===args[0]&&item.account_id===args[1]&&item.scope_type==='account'&&!JSON.parse(item.metadata_json||'{}').archived);
          return row?{id:row.id}:null;
        }
        if(sql.includes('SELECT id FROM agentsam_hook WHERE account_id=?')){
          const row=state.hooks.find(item=>item.account_id===args[0]&&item.scope_type==='account'&&item.hook_key===args[1]&&item.id!==args[2]&&!JSON.parse(item.metadata_json||'{}').archived);
          return row?{id:row.id}:null;
        }
        if(sql.includes('FROM agentsam_workflows w')){
          const row=state.workflows.find(item=>item.id===args[1]&&item.account_id===args[2]&&item.lifecycle==='active');
          return row?row:null;
        }
        throw new Error('unexpected_first:'+sql);
      },
      run:async()=>{
        state.queries.push({sql,args});
        if(sql.includes('INSERT INTO agentsam_hook')){
          const [id,account_id,scope_ref,user_id,trigger,metadata,metadata_json,is_active,event_type,hook_key,handler_type,match_json,priority,workflow_id,description]=args;
          const row={id,account_id,scope_type:'account',scope_ref,source_kind:'stored',user_id,provider:'account',trigger,
            metadata,metadata_json,is_active:Number(is_active),event_type,hook_key,handler_type,handler_config:'{}',
            handler_config_json:'{}',match_json,failure_mode:'open',timeout_ms:15000,priority,workflow_id,description,revision:1,run_count:0};
          state.hooks.push(row);
          return {meta:{changes:1}};
        }
        if(sql.includes('SET is_active=0,metadata=')){
          const row=state.hooks.find(item=>item.id===args[2]&&item.account_id===args[3]);
          if(!row)return {meta:{changes:0}};
          row.is_active=0;row.metadata=args[0];row.metadata_json=args[1];return {meta:{changes:1}};
        }
        if(sql.includes('SET is_active=?')){
          const row=state.hooks.find(item=>item.id===args[1]&&item.account_id===args[2]);
          if(!row)return {meta:{changes:0}};
          row.is_active=args[0];return {meta:{changes:1}};
        }
        if(sql.includes('SET trigger=?')){
          const [trigger,event_type,hook_key,handler_type,match_json,priority,workflow_id,metadata,metadata_json,description,is_active,id,account_id]=args;
          const row=state.hooks.find(item=>item.id===id&&item.account_id===account_id);
          if(!row)return {meta:{changes:0}};
          Object.assign(row,{trigger,event_type,hook_key,handler_type,match_json,priority,workflow_id,metadata,metadata_json,description,is_active});
          return {meta:{changes:1}};
        }
        throw new Error('unexpected_run:'+sql);
      },
    };
    return statement;
  }};
}
function request(method,path,body){
  return new Request('https://agentsam.inneranimalmedia.com'+path,{
    method,headers:{origin:'https://agentsam.inneranimalmedia.com',...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,
  });
}
const baseHook={id:'hook_email_reply_log',account_id:'acct_a',scope_type:'account',scope_ref:'acct_a',source_kind:'stored',
  user_id:'user_a',hook_key:'hook_email_reply_log',provider:'resend',trigger:'email_reply',handler_type:'agent_turn',
  event_type:'email_reply',is_active:1,run_count:9,last_run_at:'2026-12-01 00:39:49',priority:100,workflow_id:null,
  execution_count:9,last_status:'success',last_execution_at:'2026-12-01 00:39:49',metadata_json:'{"description":"Email reply handler"}',
  handler_config_json:'{"secret":"must-not-leak"}',metadata:'{"description":"Email reply handler"}',
  match_json:'{}',failure_mode:'open',timeout_ms:15000,revision:1,command:'do-not-return'};
const activeWorkflow={id:'wf_12345678',display_name:'Notify project owner',workflow_key:'notify-owner',revision:3,
  lifecycle:'active',account_id:'acct_a',account_name:'Main account'};

const handle=(request,db,userId='user_a',accountId='acct_a')=>handleStudioHooks(request,{DB:db},{userId,accountId});

test('lists only safe account hook metadata and never exposes handler secrets',async()=>{
  const db=fakeDb({hooks:[baseHook,{...baseHook,id:'hook_other',account_id:'acct_b',scope_ref:'acct_b'}]});
  const response=await handle(request('GET','/api/settings/hooks'),db);
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.hooks.length,1);
  assert.equal(body.hooks[0].name,'hook_email_reply_log');
  assert.equal(body.hooks[0].provider,'resend');
  assert.equal(body.hooks[0].status,'healthy');
  assert.equal(body.hooks[0].runCount,9);
  assert.equal(body.hooks[0].readOnly,true,'unsupported integration handlers remain managed');
  assert.equal(body.hooks[0].canToggle,true,'account-owned integrations remain pausable');
  assert.equal(JSON.stringify(body).includes('must-not-leak'),false);
  assert.equal(JSON.stringify(body).includes('do-not-return'),false);
  assert.deepEqual(body.access,{create:true,update:true,remove:true,toggle:true});
  const listQuery=db.state.queries.find(row=>row.sql.includes('FROM agentsam_hook h'));
  assert.match(listQuery.sql,/h\.account_id=\?/);
  assert.doesNotMatch(listQuery.sql,/h\.(?:user_id|tenant_id|workspace_id)=\?/);
  assert.equal(listQuery.args[0],'acct_a');
});

test('creates account-owned workflow hooks only for published workflows in the selected account',async()=>{
  const db=fakeDb({workflows:[activeWorkflow]});
  const payload={name:'Notify on completion',description:'Send the next workflow a completion event',eventType:'workflow.completed',handlerType:'workflow',workflowId:activeWorkflow.id,priority:20,enabled:true};
  const response=await handle(request('POST','/api/settings/hooks',payload),db);
  assert.equal(response.status,201);
  const row=db.state.hooks[0];
  assert.equal(row.account_id,'acct_a');
  assert.equal(row.scope_type,'account');
  assert.equal(row.scope_ref,'acct_a');
  assert.equal(row.user_id,'user_a','user_id records the initiating actor, not ownership');
  assert.equal(row.provider,'account');
  assert.equal(row.trigger,'stop');
  assert.equal(row.event_type,'workflow.completed');
  assert.equal(row.handler_type,'workflow');
  assert.equal(row.workflow_id,activeWorkflow.id);
  assert.deepEqual(JSON.parse(row.match_json),{eventType:'workflow.completed',trigger:'stop'});
  assert.equal(JSON.parse(row.handler_config_json).secret,undefined);
  const denied=fakeDb({workflows:[]});
  const deniedResponse=await handle(request('POST','/api/settings/hooks',payload),denied,'user_a','acct_b');
  assert.equal(deniedResponse.status,400);
  assert.equal((await deniedResponse.json()).error,'hook_workflow_not_available');
});

test('updates account-owned hooks, toggles them, and archives without deleting receipts',async()=>{
  const db=fakeDb({hooks:[{...baseHook,provider:'account',handler_type:'log_only',event_type:'workflow.completed',trigger:'stop'}]});
  const updated=await handle(request('PUT','/api/settings/hooks/hook_email_reply_log',{
    name:'Updated hook',description:'Updated description',eventType:'workflow.failed',handlerType:'log_only',workflowId:null,priority:40,enabled:true,
  }),db);
  assert.equal(updated.status,200);
  assert.equal(db.state.hooks[0].event_type,'workflow.failed');
  assert.equal(db.state.hooks[0].trigger,'error');
  const paused=await handle(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),db);
  assert.equal(paused.status,200);
  assert.equal(db.state.hooks[0].is_active,0);
  const removed=await handle(request('DELETE','/api/settings/hooks/hook_email_reply_log'),db);
  assert.equal(removed.status,200);
  assert.equal(JSON.parse(db.state.hooks[0].metadata_json).archived,true);
  assert.equal(db.state.hooks[0].is_active,0);
});

test('exposes only account workflows and safe account-scoped execution receipts',async()=>{
  const db=fakeDb({workflows:[activeWorkflow,{...activeWorkflow,id:'wf_other',account_id:'acct_b'}],
    hooks:[{...baseHook,provider:'account',handler_type:'log_only'}],executions:[{
      id:'hexec_123',hook_id:baseHook.id,account_id:'acct_a',user_id:'user_a',status:'success',event_type:'workflow.completed',action:'workflow',
      actor:'user_a',target_type:'workflow',target_id:activeWorkflow.id,workflow_run_id:'wrun_123',duration_ms:82,ran_at:'2026-12-03 05:00:00',
      payload_json:'{"private":"do-not-expose"}',output:'{"secret":"do-not-expose"}',
    }]});
  const workflows=await (await handle(request('GET','/api/settings/hooks/workflows'),db)).json();
  assert.equal(workflows.workflows.length,1);
  assert.equal(workflows.workflows[0].accountId,'acct_a');
  const history=await (await handle(request('GET',`/api/settings/hooks/${baseHook.id}/executions`),db)).json();
  assert.equal(history.executions[0].workflowRunId,'wrun_123');
  assert.equal(JSON.stringify(history).includes('do-not-expose'),false);
});

test('requires an authenticated account, enforces account ownership, and protects managed hooks',async()=>{
  const db=fakeDb({hooks:[baseHook]});
  assert.equal((await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:db},{userId:null,accountId:'acct_a'})).status,401);
  assert.equal((await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:db},{userId:'user_a',accountId:null})).status,401);
  assert.equal((await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),{DB:db},{userId:'user_b',accountId:'acct_b'})).status,404);
  const managed=fakeDb({hooks:[{...baseHook,provider:'system'}]});
  const blocked=await handle(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),managed);
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).error,'hook_managed_by_platform');
});

test('reports unavailable hook schema instead of presenting an empty registry',async()=>{
  const response=await handle(request('GET','/api/settings/hooks'),fakeDb({hooks:[baseHook],schemaAvailable:false}));
  assert.equal(response.status,503);
  assert.equal((await response.json()).error,'hooks_unavailable');
});

test('settings exposes supported lifecycle and Cloudflare events and accepts exact triggers',async()=>{
  const db=fakeDb();
  const list=await handle(request('GET','/api/settings/hooks'),db);
  const data=await list.json();
  assert.ok(data.events.some(x=>x.value==='agentsam.session_end'));
  assert.ok(data.events.some(x=>x.value==='cloudflare.expiring_service_token_alert'));
  for(const eventType of ['agentsam.session_end','cloudflare.expiring_service_token_alert']){
    const res=await handle(request('POST','/api/settings/hooks',{name:eventType,eventType,handlerType:'log_only',enabled:true}),db);
    assert.equal(res.status,201);
    assert.equal(db.state.hooks.at(-1).event_type,eventType);
    assert.equal(db.state.hooks.at(-1).trigger,'Notification');
    assert.deepEqual(JSON.parse(db.state.hooks.at(-1).match_json),{eventType,trigger:eventType});
  }
});
