import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioLifecycleHooks } from './studio-lifecycle-hooks.js';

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
test('rejects unsigned, cross-origin, non-member and injected account data',async()=>{
  const env={DB:db()};
  assert.equal((await handleStudioLifecycleHooks(request('POST',incoming),env,{})).status,401);
  assert.equal((await handleStudioLifecycleHooks(request('POST',incoming,{origin:'https://other.test'}),env,identity)).status,403);
  assert.equal((await handleStudioLifecycleHooks(request('POST',incoming),{DB:db({member:false})},identity)).status,403);
  assert.equal((await handleStudioLifecycleHooks(request('POST',{...incoming,accountId:'au_evil'}),env,identity)).status,400);
  assert.equal((await handleStudioLifecycleHooks(request('POST',{...incoming,event:'ci.completed'}),env,identity)).status,400);
});
test('authenticated caller cannot dispatch an event that is not explicitly enabled',async()=>{
  const env={DB:db({enabled:[]})};
  const res=await handleStudioLifecycleHooks(request('POST',incoming),env,identity,{dispatch:()=>assert.fail('unexpected dispatch')});
  assert.deepEqual(await res.json(),{ok:true,accepted:false,dispatched:0});
});
test('oversized payload and wrong content type fail before dispatch',async()=>{
  const env={DB:db()};
  assert.equal((await handleStudioLifecycleHooks(request('POST',{...incoming,sessionId:'x'.repeat(3000)}),env,identity)).status,413);
  assert.equal((await handleStudioLifecycleHooks(request('POST',incoming,{'content-type':'text/plain'}),env,identity)).status,415);
});
