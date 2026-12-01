import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioHooks } from './studio-hooks.js';

const hookColumns=['id','user_id','provider','trigger','handler_type','is_active','hook_key','event_type','priority','workflow_id'];
const executionColumns=['hook_id','user_id','status','ran_at','duration_ms'];
function fakeDb({hook, hooks=[hook], changes=1, schemaAvailable=true}={}){
  return {prepare(sql){
    let args=[];
    const statement={
      bind(...values){args=values;return statement;},
      all:async()=>{
        if(sql.includes("PRAGMA table_info('agentsam_hook')"))return {results:schemaAvailable?hookColumns.map(name=>({name})):[]};
        if(sql.includes("PRAGMA table_info('agentsam_hook_execution')"))return {results:schemaAvailable?executionColumns.map(name=>({name})):[]};
        if(sql.includes('FROM agentsam_hook h'))return {results:hooks.filter(Boolean)};
        throw new Error('unexpected_all:'+sql);
      },
      first:async()=>{
        if(sql.includes('FROM agentsam_hook WHERE id=?'))return hook&&hook.id===args[0]&&hook.user_id===args[1]
          ?{provider:hook.provider,handler_type:hook.handler_type}:null;
        throw new Error('unexpected_first:'+sql);
      },
      run:async()=>({meta:{changes}}),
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
const baseHook={id:'hook_email_reply_log',user_id:'acct_a',hook_key:'hook_email_reply_log',provider:'resend',
  trigger:'email_reply',handler_type:'agent_turn',event_type:'email_reply',is_active:1,run_count:9,
  last_run_at:'2026-12-01 00:39:49',priority:100,workflow_id:null,execution_count:9,
  last_status:'success',last_execution_at:'2026-12-01 00:39:49',handler_config:'{"secret":"must-not-leak"}',command:'do-not-return'};

test('lists only safe account hook metadata and never exposes handler secrets',async()=>{
  const db=fakeDb({hook:baseHook});
  const response=await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:db},'acct_a');
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.hooks.length,1);
  assert.equal(body.hooks[0].name,'hook_email_reply_log');
  assert.equal(body.hooks[0].provider,'resend');
  assert.equal(body.hooks[0].status,'healthy');
  assert.equal(body.hooks[0].runCount,9);
  assert.equal(body.hooks[0].readOnly,false);
  assert.equal(JSON.stringify(body).includes('must-not-leak'),false);
  assert.equal(JSON.stringify(body).includes('do-not-return'),false);
  assert.deepEqual(body.access,{create:false,update:false,remove:false,toggle:true});
});

test('requires an authenticated account and enforces ownership on toggle',async()=>{
  const db=fakeDb({hook:baseHook});
  assert.equal((await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:db},null)).status,401);
  const response=await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),{DB:db},'acct_b');
  assert.equal(response.status,404);
});

test('allows account-owned hook toggles but blocks platform-managed handlers',async()=>{
  const db=fakeDb({hook:baseHook});
  const ok=await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),{DB:db},'acct_a');
  assert.equal(ok.status,200);
  const managed=fakeDb({hook:{...baseHook,provider:'system'}});
  const blocked=await handleStudioHooks(request('PUT','/api/settings/hooks/hook_email_reply_log/enabled',{enabled:false}),{DB:managed},'acct_a');
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).error,'hook_managed_by_platform');
});

test('reports unavailable hook schema instead of presenting an empty registry',async()=>{
  const response=await handleStudioHooks(request('GET','/api/settings/hooks'),{DB:fakeDb({hook:baseHook,schemaAvailable:false})},'acct_a');
  assert.equal(response.status,503);
  assert.equal((await response.json()).error,'hooks_unavailable');
});
