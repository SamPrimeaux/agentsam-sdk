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
        return {results:rows.filter(row=>row.account_id===args[0])};
      },
      run:async()=>{
        if(sql.includes('INSERT INTO agentsam_hook_execution'))state.executions.push(args);
        if(sql.includes('UPDATE agentsam_hook SET run_count'))state.updates++;
        return {meta:{changes:1}};
      },
    };
    return statement;
  }};
}
const hook={id:'hook_workflow_completed',account_id:'acct_a',user_id:'user_a',
  provider:'account',trigger:'stop',event_type:'workflow.completed',hook_key:'notify-on-completion',
  handler_type:'log_only',handler_config:'{}',metadata:'{}',priority:10,workflow_id:null,is_active:1};

const event={accountId:'acct_a',userId:'user_a',trigger:'stop',eventType:'workflow.completed',
  eventId:'wrun_parent:workflow.completed',workflowRunId:'wrun_parent',actor:'user_a',
  payload:{runId:'wrun_parent',output:{privateValue:'not-persisted'}}};

test('dispatches account-scoped hooks and returns the portable execution receipt',async()=>{
  const db=fakeDb([hook,{...hook,id:'foreign-hook',account_id:'acct_b'}]);
  const result=await dispatchStudioHookEvent({DB:db},event,{log_only:async()=>({metadata:{recorded:true}})});
  assert.equal(result.ok,true);
  assert.equal(result.dispatched,1);
  assert.equal(result.receipts[0].status,'completed');
  assert.equal(result.receipts[0].hookKey,'notify-on-completion');
  assert.equal(result.receipts[0].eventId,event.eventId);
  assert.equal(result.receipts[0].metadata.accountId,'acct_a');
  assert.equal(db.state.executions.length,1);
  assert.equal(db.state.updates,1);
  const args=db.state.executions[0];
  assert.equal(args[1],'acct_a');
  assert.equal(args[2],hook.id);
  assert.equal(args[6],'wrun_parent');
  assert.equal(args[13],'workflow.completed');
  assert.equal(args[20],'success','legacy status remains compatibility-only');
  assert.equal(args[25],'completed','portable receipt status is canonical');
  const receipt=JSON.parse(args[26]);
  assert.equal(receipt.schema,'agentsam.hook-execution-receipt.v1');
  assert.equal(receipt.status,'completed');
  assert.equal(receipt.eventId,event.eventId);
  assert.equal(args[27],event.eventId,'stable event id is the invocation correlation key');
  assert.equal(db.state.queries[0].sql.includes('user_id=?'),false);
  assert.equal(db.state.queries[0].sql.includes('tenant_id'),false);
  assert.equal(db.state.queries[0].sql.includes('workspace_id'),false);
  assert.equal(JSON.stringify(args).includes('not-persisted'),false);
  assert.deepEqual(JSON.parse(args[18]).payload_keys,['runId','output']);
  assert.equal(JSON.stringify(result.receipts).includes('privateValue'),false);
});

test('unsupported stored handler types create a failed receipt instead of a false success',async()=>{
  const db=fakeDb([{...hook,handler_type:'workers_deploy'}]);
  const result=await dispatchStudioHookEvent({DB:db},{
    ...event,eventId:'event-2',payload:{runId:'wrun_2'},
  },{log_only:async()=>({})});
  assert.equal(result.dispatched,1);
  assert.equal(result.receipts[0].status,'failed');
  assert.equal(db.state.executions[0][20],'fail','legacy status remains compatibility-only');
  assert.equal(db.state.executions[0][25],'failed');
  assert.equal(JSON.parse(db.state.executions[0][26]).status,'failed');
  assert.ok(db.state.executions[0][30]);
  assert.equal(String(db.state.executions[0][30]).includes('workers_deploy'),false,'receipt stores a safe error code, not the handler message');
});

test('refuses user-only dispatch context instead of falling back to legacy user ownership',async()=>{
  const db=fakeDb([hook]);
  const result=await dispatchStudioHookEvent({DB:db},{
    userId:'user_a',trigger:'stop',eventType:'workflow.completed',eventId:'event-3',
  },{log_only:async()=>({})});
  assert.equal(result.ok,false);
  assert.deepEqual(result.errors,['hook_event_context_invalid']);
  assert.equal(db.state.executions.length,0);
  assert.equal(db.state.queries.length,0);
});
