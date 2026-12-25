import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioLifecycleHooks } from '../../apps/local-studio/backend/worker/studio-lifecycle-hooks.js';
import { registerAccountLifecycleHooks } from '../../src/remote-control/account-lifecycle-hooks.js';
import { createHookRuntime } from '@inneranimalmedia/agentsam-sdk/hooks';

const endpoint='https://studio.test/api/lifecycle/hooks';
const identity={accountId:'au_test_a',userId:'user_a'};
const event='agentsam.session_end';
const eventId='12345678-1234-1234-1234-123456789abc';
const incoming={event,eventId,sessionId:'session_abc'};
function request(method,body,headers={}) {return new Request(endpoint,{method,headers:{'content-type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})});}
function db({enabled=[event],member=true}={}) {
  return {prepare(sql){let args=[];const q={bind(...a){args=a;return q;},first:async()=>{assert.match(sql,/account_memberships/);assert.deepEqual(args,[identity.accountId,identity.userId]);return member?{role:'member'}:null;},
    all:async()=>{assert.match(sql,/agentsam_hook/);assert.equal(args[0],identity.accountId);return {results:enabled.map(event_type=>({event_type}))};}};return q;}};
}
test('authenticated local CLI delivers minimal input to the existing account dispatcher',async()=>{
  const env={DB:db()};const calls=[];const posts=[];
  const runtime=createHookRuntime();
  registerAccountLifecycleHooks(runtime,{
    resolveAuthority:async opts=>{assert.equal(opts.credentialRole,'session');return {value:'test-session-token',kind:'agentsam_local_studio_session',session:{host_origin:'https://studio.test'}};},
    fetchImpl:async(url,init)=>{
      assert.equal(url,endpoint);assert.equal(init.headers.authorization,'Bearer test-session-token');
      if(init.method==='POST')posts.push(JSON.parse(init.body));
      return handleStudioLifecycleHooks(new Request(url,init),env,identity,{
        dispatch:async(_env,e,adapters,options)=>{calls.push(e);assert.equal(options.exactEventOnly,true);
          assert.equal(e.accountId,identity.accountId);assert.equal(e.metadata.actorUserId,identity.userId);
          assert.equal(e.eventKey,event);assert.deepEqual(e.payload,{sessionId:'session_abc',observation:true});
          assert.equal(typeof adapters.workflow,'function');return {ok:true,dispatched:1,duplicates:[]};}
      });
    },
  });
  await runtime.dispatch('session_start',{cwd:'/private/path',config:{secret:'never-ship'}},{session_id:'session_abc'});
  await runtime.dispatch('agent_stop',{output_text:'private prompt'},{session_id:'session_abc'});
  const result=await runtime.dispatch('session_end',{cwd:'/private/path',status:'paused',cumulative_usage:{secret:10}},{session_id:'session_abc'});
  assert.equal(calls.length,1);assert.equal(posts.length,1);
  assert.deepEqual(Object.keys(posts[0]).sort(),['event','eventId','sessionId']);
  assert.equal(posts[0].event,event);
  assert.ok(result.receipts.some(x=>x.status==='completed'));
});
test('logged out and offline CLI preserve local dispatch; offline yields fail-open evidence',async()=>{
  const runtime=createHookRuntime();let local=0;let calls=0;
  runtime.register('session_end',{id:'local',handler:()=>{local++;return{};}});
  registerAccountLifecycleHooks(runtime,{resolveAuthority:async()=>({}),fetchImpl:async()=>{calls++;throw Error('network');}});
  await runtime.dispatch('session_end',{}, {session_id:'session_abc'});
  assert.equal(local,1);assert.equal(calls,0);
  const offline=createHookRuntime();
  registerAccountLifecycleHooks(offline,{resolveAuthority:async()=>({value:'test',session:{host_origin:'https://studio.test'}}),fetchImpl:async()=>{throw Error('network private detail');}});
  const result=await offline.dispatch('session_end',{}, {session_id:'session_abc'});
  assert.equal(result.receipts[0].status,'failed');
});
