import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchStudioHookEvent } from './studio-hook-runtime.js';

function fakeDb(rows){
  const state={executions:[],updates:0};
  return {state,prepare(sql){
    let args=[];
    const statement={
      bind(...values){args=values;return statement;},
      all:async()=>({results:rows}),
      run:async()=>{
        if(sql.includes('INSERT INTO agentsam_hook_execution'))state.executions.push(args);
        if(sql.includes('UPDATE agentsam_hook SET run_count'))state.updates++;
        return {meta:{changes:1}};
      },
    };
    return statement;
  }};
}
const hook={id:'hook_workflow_completed',user_id:'user_a',tenant_id:null,workspace_id:null,
  provider:'account',trigger:'stop',event_type:'workflow.completed',hook_key:'notify-on-completion',
  handler_type:'log_only',handler_config:'{}',metadata:'{}',priority:10,workflow_id:null};

test('dispatches through the shared hook runtime and persists a safe D1 receipt',async()=>{
  const db=fakeDb([hook]);
  const result=await dispatchStudioHookEvent({DB:db},{
    userId:'user_a',trigger:'stop',eventType:'workflow.completed',eventId:'wrun_parent:workflow.completed',
    workflowRunId:'wrun_parent',actor:'user_a',payload:{runId:'wrun_parent',output:{privateValue:'not-persisted'}},
  },{log_only:async()=>({metadata:{recorded:true}})});
  assert.equal(result.ok,true);
  assert.equal(result.dispatched,1);
  assert.equal(result.receipts[0].status,'completed');
  assert.equal(db.state.executions.length,1);
  assert.equal(db.state.updates,1);
  const args=db.state.executions[0];
  assert.equal(args[3],hook.id);
  assert.equal(args[7],'wrun_parent');
  assert.equal(args[14],'workflow.completed');
  assert.equal(args[21],'success');
  assert.equal(JSON.stringify(args).includes('not-persisted'),false);
  assert.deepEqual(JSON.parse(args[19]).payload_keys,['runId','output']);
});

test('unsupported stored handler types create a failed receipt instead of a false success',async()=>{
  const db=fakeDb([{...hook,handler_type:'workers_deploy'}]);
  const result=await dispatchStudioHookEvent({DB:db},{
    userId:'user_a',trigger:'stop',eventType:'workflow.completed',eventId:'event-2',payload:{runId:'wrun_2'},
  },{log_only:async()=>({})});
  assert.equal(result.dispatched,1);
  assert.equal(result.receipts[0].status,'failed');
  assert.equal(db.state.executions[0][21],'fail');
  assert.ok(db.state.executions[0][24]);
  assert.equal(String(db.state.executions[0][24]).includes('workers_deploy'),false,'receipt stores a safe error code, not the handler message');
});
