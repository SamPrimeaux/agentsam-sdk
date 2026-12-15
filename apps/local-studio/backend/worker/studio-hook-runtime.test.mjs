import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchStudioHookEvent } from './studio-hook-runtime.js';

function fakeDb(rows){
  const state={executions:[],updates:0,queries:[]};
  return {state,prepare(sql){
    let args=[];
    const statement={
      bind(...values){args=values;return statement;},
      all:async()=>{
        state.queries.push({sql,args});
        if(sql.includes('FROM agentsam_hook'))return {results:rows.filter(row=>row.account_id===args[0]&&row.is_active===1)};
        throw new Error('unexpected_all:'+sql);
      },
      first:async()=>null,
      run:async()=>{
        state.queries.push({sql,args});
        if(sql.includes('INSERT INTO agentsam_hook_execution'))state.executions.push({sql,args});
        else if(sql.includes('UPDATE agentsam_hook SET run_count'))state.updates+=1;
        else throw new Error('unexpected_run:'+sql);
        return {meta:{changes:1}};
      },
    };
    return statement;
  }};
}

const hook={id:'hook_workflow_completed',account_id:'acct_a',user_id:'user_creator',scope_type:'account',scope_ref:'acct_a',
  provider:'account',trigger:'stop',event_type:'workflow.completed',hook_key:'notify-on-completion',
  handler_type:'log_only',handler_config_json:'{}',metadata_json:'{}',match_json:'{"eventType":"workflow.completed","trigger":"stop"}',
  failure_mode:'open',timeout_ms:15000,priority:10,workflow_id:null,is_active:1};
const event={id:'wrun_parent:workflow.completed',eventKey:'workflow.completed',occurredAt:1797386400000,
  source:{kind:'workflow',ref:'wf_parent'},accountId:'acct_a',correlationId:'wrun_parent',
  metadata:{trigger:'stop',actorUserId:'user_a',workflowRunId:'wrun_parent'},
  payload:{runId:'wrun_parent',output:{privateValue:'not-persisted'}}};

test('dispatches an account-owned orchestration event and persists a contract receipt without legacy ownership filters',async()=>{
  const db=fakeDb([hook]);
  const result=await dispatchStudioHookEvent({DB:db},event,{log_only:async({hook:definition})=>({metadata:{recorded:true,hook_id:definition.id}})});
  assert.equal(result.ok,true);
  assert.equal(result.dispatched,1);
  assert.equal(result.receipts[0].status,'completed');
  assert.equal(db.state.executions.length,1);
  assert.equal(db.state.updates,1);
  const select=db.state.queries.find(row=>row.sql.includes('FROM agentsam_hook'));
  assert.match(select.sql,/WHERE account_id=\?/);
  assert.doesNotMatch(select.sql,/WHERE[^`]*(?:user_id|tenant_id|workspace_id)=\?/);
  assert.equal(select.args[0],'acct_a');
  const receipt=db.state.executions[0];
  const columns=receipt.sql.match(/INSERT INTO agentsam_hook_execution \(([\s\S]*?)\) VALUES/)[1].split(',').map(value=>value.trim());
  const values={};let argumentIndex=0;
  for(const column of columns){
    if(column==='ran_at')values[column]='datetime(now)';
    else if(column==='created_at_unix')values[column]='unixepoch()';
    else values[column]=receipt.args[argumentIndex++];
  }
  assert.equal(argumentIndex,receipt.args.length,'every receipt binding maps to a declared column');
  assert.equal(values.account_id,'acct_a');
  assert.equal(values.user_id,'user_a','user_id is actor/audit context, not the owner');
  assert.equal(values.tenant_id,undefined);
  assert.equal(values.workspace_id,undefined);
  assert.equal(values.workflow_run_id,'wrun_parent');
  assert.equal(values.status,'success');
  assert.equal(values.receipt_status,'completed');
  assert.equal(values.error_message,null,'native exception text is never persisted in the legacy message column');
  assert.equal(JSON.stringify(receipt.args).includes('not-persisted'),false);
  assert.deepEqual(JSON.parse(values.payload_json).payload_keys,['runId','output']);
  const portable=JSON.parse(values.receipt_json);
  assert.ok(portable.schema);
  assert.equal(portable.eventId,event.id);
  assert.equal(portable.status,'completed');
  assert.equal(portable.metadata.accountId,'acct_a');
  assert.equal(portable.metadata.eventKey,'workflow.completed');
});

test('unsupported stored handler types create a failed account-scoped receipt instead of a false success',async()=>{
  const db=fakeDb([{...hook,handler_type:'workers_deploy'}]);
  const result=await dispatchStudioHookEvent({DB:db},{...event,id:'event-2',payload:{runId:'wrun_2'}});
  assert.equal(result.dispatched,1);
  assert.equal(result.receipts[0].status,'failed');
  const receipt=db.state.executions[0];
  const columns=receipt.sql.match(/INSERT INTO agentsam_hook_execution \(([\s\S]*?)\) VALUES/)[1].split(',').map(value=>value.trim());
  const values=Object.fromEntries(columns.slice(0,25).map((column,index)=>[column,receipt.args[index]]));
  values.ran_at='datetime(now)';values.created_at_unix='unixepoch()';
  columns.slice(27).forEach((column,index)=>{values[column]=receipt.args[25+index];});
  assert.equal(values.account_id,'acct_a');
  assert.equal(values.status,'fail');
});

test('does not dispatch another account’s hooks even when the legacy actor identifier matches',async()=>{
  const db=fakeDb([{...hook,account_id:'acct_b',scope_ref:'acct_b'}]);
  const result=await dispatchStudioHookEvent({DB:db},event,{log_only:async()=>({})});
  assert.equal(result.ok,true);
  assert.equal(result.dispatched,0);
  assert.equal(db.state.executions.length,0);
  assert.equal(db.state.updates,0);
});

test('requires canonical account and event context',async()=>{
  const db=fakeDb([hook]);
  const result=await dispatchStudioHookEvent({DB:db},{...event,accountId:null});
  assert.deepEqual(result.errors,['hook_event_context_invalid']);
  assert.equal(db.state.queries.length,0);
});

test('enforces the portable match_json filter before invoking an account hook',async()=>{
  const db=fakeDb([{...hook,match_json:'{"eventType":"workflow.completed","trigger":"stop","payload":{"kind":"expected"}}'}]);
  let invoked=0;
  const result=await dispatchStudioHookEvent({DB:db},{...event,payload:{kind:'actual'}},{log_only:async()=>{invoked+=1;return {};}});
  assert.equal(result.dispatched,0);
  assert.equal(invoked,0);
  assert.equal(db.state.executions.length,0);
});
