import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readBasinRuntimeProbeEvidence,testBasinSqlCredential} from './basin-runtime-probes.js';

const env={CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'must-not-use'};
const args=[env,'acct-a','conn_a'];
const credential={value:'dedicated-test-token',accountId:'acct-a',provider:'cloudflare'};
test('uses the account Vault and fixed scoped query; never sends the global token',async()=>{
 const result=await readBasinRuntimeProbeEvidence(...args,{
  resolveCredential:async(e,a,q)=>{
   assert.equal(e,env);assert.equal(a,'acct-a');
   assert.equal(q.provider,'cloudflare');assert.equal(q.secretName,'CLOUDFLARE_BASIN_SQL_TOKEN');
   return credential;
  },
  createExecutor:({token,bucket,accountId})=>{
   assert.equal(token,credential.value);assert.equal(bucket,'agentsam-analytics');assert.equal(accountId,env.CLOUDFLARE_ACCOUNT_ID);
   return async sql=>{
    assert.match(sql,/account_id = 'acct-a'/);assert.match(sql,/source_id = 'conn_a'/);
    assert.match(sql,/domain = 'runtime'/);assert.match(sql,/operation = 'runtime.verify'/);
    return [{event_id:'event-a',account_id:'acct-a',source_id:'conn_a'}];
   };
  }
 });
 assert.deepEqual(result,{status:'queried',reason:null,action:null,eventCount:1,eventIds:['event-a']});
});

test('missing or foreign Vault credential cannot trigger any outbound query',async()=>{
 for(const c of [null,{...credential,accountId:'acct-b'}]){
  const result=await readBasinRuntimeProbeEvidence(...args,{
   resolveCredential:async()=>c,createExecutor:()=>assert.fail('network query attempted'),
  });
  assert.equal(result.eventCount,null);assert.equal(result.reason,'basin_credential_required');assert.ok(result.action);
 }
});

test('empty is zero, provider errors and foreign rows are unavailable with a reason',async()=>{
 const issue=Object.assign(new Error('private token'),{code:'basin_permission_required'});
 for(const [rows,reason,expectedCount] of [[[],null,0],[[{event_id:'foreign',account_id:'acct-b',source_id:'conn_a'}],'basin_scope_mismatch',null],[issue,'basin_permission_required',null]]){
  const result=await readBasinRuntimeProbeEvidence(...args,{
   resolveCredential:async()=>credential,createExecutor:()=>async()=>{if(rows instanceof Error) throw rows;return rows;},
  });
  assert.equal(result.reason,reason);assert.equal(result.eventCount,expectedCount);assert.ok(!JSON.stringify(result).includes('private token'));
 }
});

test('Vault validates exact named Basin credential with no tenant data or platform fallback', async()=>{
 const input=[env,'acct-a','secret-a'];
 const good=await testBasinSqlCredential(...input,{
  resolveCredential:async(e,a,q)=>{assert.equal(a,'acct-a');assert.equal(q.secretName,'CLOUDFLARE_BASIN_SQL_TOKEN');assert.equal(q.credentialId,'secret-a');return credential;},
  createExecutor:({token,bucket})=>{assert.equal(token,credential.value);assert.equal(bucket,'agentsam-analytics');return async sql=>{assert.match(sql,/WHERE 1 = 0 LIMIT 1/);return [];};}
 });
 assert.deepEqual(good,{ok:true,kind:'basin_sql'});
 const bad=await testBasinSqlCredential(...input,{resolveCredential:async()=>({...credential,accountId:'acct-b'}),createExecutor:()=>assert.fail('cross-account query')});
 assert.equal(bad.reason,'basin_credential_required');
 const denied=await testBasinSqlCredential(...input,{resolveCredential:async()=>credential,createExecutor:()=>async()=>{throw Object.assign(new Error('secret'),{code:'basin_permission_required'});}});
 assert.equal(denied.reason,'basin_permission_required');assert.ok(!JSON.stringify(denied).includes('secret'));
});
