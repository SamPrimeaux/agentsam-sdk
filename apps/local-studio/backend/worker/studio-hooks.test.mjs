import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioHooks } from './studio-hooks.js';

const hookColumns=['id','account_id','user_id','provider','trigger','handler_type','handler_config','is_active','hook_key','event_type','priority','workflow_id','metadata'];
const executionColumns=['id','account_id','hook_id','user_id','status','receipt_status','receipt_json','invocation_id','input_keys_json','output_keys_json','error_code','error_message','correlation_json','ran_at_unix','ran_at','duration_ms','workflow_run_id'];
function fakeDb({hooks=[],workflows=[],executions=[],schemaAvailable=true}={}){
  const state={hooks:hooks.map(row=>({...row})),workflows:workflows.map(row=>({...row})),executions:executions.map(row=>({...row}))};
  return {state,prepare(sql){
    let args=[];
    const statement={
      bind(...values){args=values;return statement;},
      all:async()=>{
        if(sql.includes("PRAGMA table_info('agentsam_hook')"))return {results:schemaAvailable?hookColumns.map(name=>({name})):[]};
        if(sql.includes("PRAGMA table_info('agentsam_hook_execution')"))return {results:schemaAvailable?executionColumns.map(name=>({name})):[]};
        if(sql.includes('FROM agentsam_hook h'))return {results:state.hooks.filter(row=>row.account_id===args[0]&&row.handler_type!=='web_push'&&!JSON.parse(row.metadata||'{}').archived)};
        if(sql.includes('FROM agentsam_workflows w'))return {results:state.workflows.filter(row=>row.account_id===args[0]&&row.lifecycle==='active')};
        if(sql.includes('FROM agentsam_hook_execution WHERE hook_id=?'))return {results:state.executions.filter(row=>row.hook_id===args[0]&&row.account_id===args[1]).map(row=>({...row,legacy_status:row.status}))};
        throw new Error('unexpected_all:'+sql);
      },
      first:async()=>{
        if(sql.includes('FROM agentsam_hook WHERE id=? AND account_id=?')){
          const row=state.hooks.find(item=>item.id===args[0]&&item.account_id===args[1]);
          return row?{id:row.id,account_id:row.account_id,user_id:row.user_id,provider:row.provider,handler_type:row.handler_type,metadata:row.metadata}:null;
        }
        if(sql.includes('SELECT id FROM agentsam_hook WHERE id=? AND account_id=?')){
          const row=state.hooks.find(item=>item.id===args[0]&&item.account_id===args[1]&&!JSON.parse(item.metadata||'{}').archived);
          return row?{id:row.id}:null;
        }
        if(sql.includes('SELECT id FROM agentsam_hook WHERE account_id=? AND hook_key=?')){
          const row=state.hooks.find(item=>item.account_id===args[0]&&item.hook_key===args[1]&&item.id!==args[2]&&!JSON.parse(item.metadata||'{}').archived);
          return row?{id:row.id}:null;
        }
        if(sql.includes('FROM agentsam_workflows w')){
          const row=state.workflows.find(item=>item.id===args[0]&&item.account_id===args[1]&&item.lifecycle==='active');
          return row||null;
        }
        throw new Error('unexpected_first:'+sql);
      },
      run:async()=>{
        if(sql.includes('INSERT INTO agentsam_hook')){
          const [id,account_id,user_id,trigger,metadata,is_active,event_type,hook_key,handler_type,priority,workflow_id]=args;
          state.hooks.push({id,account_id,user_id,provider:'account',trigger,metadata,is_active,event_type,hook_key,handler_type,priority,workflow_id,handler_config:'{}'});
          return {meta:{changes:1}};
        }
        if(sql.includes('UPDATE agentsam_hook SET is_active=0,metadata=')){
          const row=state.hooks.find(item=>item.id===args[1]&&item.account_id===args[2]);
          if(!row)return {meta:{changes:0}};
          row.is_active=0;row.metadata=args[0];return {meta:{changes:1}};
        }
        if(sql.includes('UPDATE agentsam_hook SET is_active=?')){
          const row=state.hooks.find(item=>item.id===args[1]&&item.account_id===args[2]);
          if(!row)return {meta:{changes:0}};
          row.is_active=args[0];return {meta:{changes:1}};
        }
        if(sql.includes('UPDATE agentsam_hook SET trigger=?')){
          const [trigger,event_type,hook_key,handler_type,priority,workflow_id,metadata,is_active,id,account_id]=args;
          const row=state.hooks.find(item=>item.id===id&&item.account_id===account_id);
          if(!row)return {meta:{changes:0}};
          Object.assign(row,{trigger,event_type,hook_key,handler_type,priority,workflow_id,metadata,is_active});
          return {meta:{changes:1}};
        }
        throw new Error('unexpected_run:'+sql);
      },
    };
    return statement;
  }};
}
function identity(accountId='acct_a',userId='user_a'){return {accountId,userId};}
function request(method,path,body){
  return new Request('https://agentsam.inneranimalmedia.com'+path,{
    method,headers:{origin:'https://agentsam.inneranimalmedia.com',...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,
  });
}
const baseHook={id:'hook_email_reply_log',account_id:'acct_a',user_id:'user_a',hook_key:'hook_email_reply_log',provider:'resend',
  trigger:'email_reply',handler_type:'agent_turn',event_type:'email_reply',is_active:1,run_count:9,
  last_run_at:'2026-12-01 00:39:49',priority:100,workflow_id:null,execution_count:9,
  last_status:'completed',last_execution_at:'2026-12-01 00:39:49',metadata:'{"description":"Email reply handler"}',
  handler_config:'{"secret":"must-not-leak"}',command:'do-not-return'};
const activeWorkflow={id:'wf_12345678',display_name:'Notify project owner',workflow_key:'notify-owner',revision:3,lifecycle:'active',account_id:'acct_a',account_name:'Main account'};

test('lists only safe hook metadata scoped to the active account',async()=>{
  const db=fakeDb({hooks:[baseHook,{...baseHook,id:'other-account-hook',account_id:'acct_b'}]});
  const response=await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:db},identity());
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
});

test('creates account-owned workflow hooks only for workflows in the same account',async()=>{
  const db=fakeDb({workflows:[activeWorkflow]});
  const payload={name:'Notify on completion',description:'Send the next workflow a completion event',eventType:'workflow.completed',handlerType:'workflow',workflowId:activeWorkflow.id,priority:20,enabled:true};
  const response=await handleStudioHooks(request('POST','/api/settings/hooks',payload),{DB:db},identity());
  assert.equal(response.status,201);
  const row=db.state.hooks[0];
  assert.equal(row.account_id,'acct_a');
  assert.equal(row.user_id,'user_a','user_id is retained only as creator/audit metadata');
  assert.equal(row.provider,'account');
  assert.equal(row.trigger,'stop');
  assert.equal(row.event_type,'workflow.completed');
  assert.equal(row.handler_type,'workflow');
  assert.equal(row.workflow_id,activeWorkflow.id);
  assert.equal(JSON.parse(row.handler_config).secret,undefined);
  const denied=fakeDb({workflows:[{...activeWorkflow,account_id:'acct_b'}]});
  const deniedResponse=await handleStudioHooks(request('POST','/api/settings/hooks',payload),{DB:denied},identity());
  assert.equal(deniedResponse.status,400);
  assert.equal((await deniedResponse.json()).error,'hook_workflow_not_available');
});

test('updates, toggles, and archives hooks by account rather than creator user',async()=>{
  const db=fakeDb({hooks:[{...baseHook,provider:'account',handler_type:'log_only',event_type:'workflow.completed',trigger:'stop'}]});
  const updated=await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log',{
    name:'Updated hook',description:'Updated description',eventType:'workflow.failed',handlerType:'log_only',workflowId:null,priority:40,enabled:true,
  }),{DB:db},identity('acct_a','different-member'));
  assert.equal(updated.status,200);
  assert.equal(db.state.hooks[0].event_type,'workflow.failed');
  assert.equal(db.state.hooks[0].trigger,'error');
  const paused=await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),{DB:db},identity('acct_a','different-member'));
  assert.equal(paused.status,200);
  assert.equal(db.state.hooks[0].is_active,0);
  const removed=await handleStudioHooks(request('DELETE','/api/settings/hooks/hook_email_reply_log'),{DB:db},identity('acct_a','different-member'));
  assert.equal(removed.status,200);
  assert.equal(JSON.parse(db.state.hooks[0].metadata).archived,true);
  assert.equal(db.state.hooks[0].is_active,0);
});

test('exposes only same-account workflows and execution receipts',async()=>{
  const db=fakeDb({workflows:[activeWorkflow,{...activeWorkflow,id:'wf_other',account_id:'acct_b'}],hooks:[{...baseHook,provider:'account',handler_type:'log_only'}],executions:[{
    id:'hexec_123',hook_id:baseHook.id,account_id:'acct_a',user_id:'user_a',status:'success',receipt_status:'completed',receipt_json:JSON.stringify({schema:'agentsam.hook-execution-receipt.v1',executionId:'hexec_123',hookKey:'hook_email_reply_log',eventId:'event-123',status:'completed',startedAt:100,completedAt:182,durationMs:82,metadata:{inputKeys:['eventType'],outputKeys:['workflowRunId']}}),event_type:'workflow.completed',action:'workflow',
    actor:'user_a',target_type:'workflow',target_id:activeWorkflow.id,workflow_run_id:'wrun_123',duration_ms:82,ran_at:'2026-12-03 05:00:00',
    payload_json:'{"private":"do-not-expose"}',output:'{"secret":"do-not-expose"}',
  },{
    id:'hexec_other',hook_id:baseHook.id,account_id:'acct_b',user_id:'user_b',status:'success',receipt_status:'completed',receipt_json:'{}',workflow_run_id:'wrun_other',
  }]});
  const workflows=await (await handleStudioHooks(request('GET','/api/settings/hooks/workflows'),{DB:db},identity())).json();
  assert.equal(workflows.workflows.length,1);
  const history=await (await handleStudioHooks(request('GET',`/api/settings/hooks/${baseHook.id}/executions`),{DB:db},identity())).json();
  assert.equal(history.executions.length,1);
  assert.equal(history.executions[0].workflowRunId,'wrun_123');
  assert.equal(history.executions[0].status,'completed');
  assert.equal(history.executions[0].receipt.schema,'agentsam.hook-execution-receipt.v1');
  assert.equal(history.executions[0].receipt.eventId,'event-123');
  assert.equal(history.executions[0].legacyStatus,'success');
  assert.equal(JSON.stringify(history).includes('do-not-expose'),false);
});

test('requires authenticated account context and protects managed or foreign hooks',async()=>{
  const db=fakeDb({hooks:[baseHook]});
  assert.equal((await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:db},null)).status,401);
  assert.equal((await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:db},{userId:'user_a'})).status,401);
  assert.equal((await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),{DB:db},identity('acct_b','user_b'))).status,404);
  const managed=fakeDb({hooks:[{...baseHook,provider:'system'}]});
  const blocked=await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),{DB:managed},identity());
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).error,'hook_managed_by_platform');
});

test('reports unavailable hook schema instead of presenting an empty registry',async()=>{
  const response=await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:fakeDb({hooks:[baseHook],schemaAvailable:false})},identity());
  assert.equal(response.status,503);
  assert.equal((await response.json()).error,'hooks_unavailable');
});
