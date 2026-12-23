import test from 'node:test';
import assert from 'node:assert/strict';
import { collectHostedCloudflare, collectHostedProviderEvidence } from '../../src/providers/account-provider-evidence.js';
import { runCloudflare } from '../../src/commands/cloudflare.js';
import { collectCredentialsAudit } from '../../src/lib/credentials-audit.js';
const authority={value:'fixture_account_key',kind:'agentsam_api_key'};
const connection={ok:true,connection:{connection_id:'connection1',cloudflare_account_id:'cf1',scopes:['read']},account_selection_required:false};
const permissions={ok:true,connection_id:'connection1',granted_scopes:['read'],available_permissions:[{},{}],
  available_capabilities:[{id:'read',scopes:['read']},{id:'write',scopes:['write']}]};
test('hosted Cloudflare grant and resource read are independent of a machine token',async()=>{
  const routes=[];
  const result=await collectHostedCloudflare({env:{CLOUDFLARE_API_TOKEN:'LOCAL_NOT_USED'},accountAuthority:authority,
    requestStudio:async(route,options)=>{
      routes.push(route);
      assert.equal((await options.authorityLoader()).value,authority.value);
      if(route.endsWith('/permissions'))return permissions;
      if(route.includes('/resources?'))return {ok:true,status:'partial',r2:{status:'connected',available:true,count:1},images:{status:'needs_scope',available:false}};
      return connection;
    }});
  assert.equal(result.granted_count,1);assert.equal(result.offered_count,2);
  assert.equal(result.capabilities[0].grant_state,'granted');
  assert.equal(result.capabilities[1].grant_state,'missing_scope');
  assert.equal(result.probes['cloudflare.r2'].verified,true);
  assert.equal(result.probes['cloudflare.images'].verified,false);
  assert.match(routes[2],/connection_id=connection1/);
  assert.doesNotMatch(JSON.stringify(result),/LOCAL_NOT_USED|fixture_account_key/);
});
test('mismatched connection or changing grant never unions scopes or probes resources',async()=>{
  let calls=0;
  const result=await collectHostedCloudflare({accountAuthority:authority,requestStudio:async(route)=>{
    calls++;return route.endsWith('/permissions')?{...permissions,connection_id:'different'}:connection;
  }});
  assert.equal(result.state,'account_selection_required');assert.equal(calls,2);
});
test('Cloudflare status uses hosted connection by default even when local token is present',async()=>{
  const result=await runCloudflare(['status','--json'],{env:{CLOUDFLARE_API_TOKEN:'local'},write:()=>{},
    hostedLoader:async()=>({plane:'account',state:'grant_observed',granted_count:1,offered_count:2,probes:{}})});
  assert.equal(result.plane,'account');
});
test('account audit does not execute native provider tools unless explicitly selected',async()=>{
  const report=await collectCredentialsAudit({env:{},home:'/tmp/nonexistent-agentsam-evidence-test',disableOsStore:true,verify:true,
    execute:async()=>{throw new Error('native command must not run')},
    hostedLoader:async()=>({state:'identity_verified',plane:'account',provider_inventory:{state:'observed',grants:[]}})});
  assert.equal(report.hosted.state,'identity_verified');
  assert.equal(report.options.local_probe,false);
  assert.equal(report.github.verified,null);
});
test('hosted account inventory does not substitute local credentials on authorization failure',async()=>{
  const result=await collectHostedProviderEvidence({accountAuthority:authority,requestStudio:async()=>{const err=new Error('denied');err.status=403;throw err;},
    modelInventoryLoader:async()=>{throw new Error('not authorized')}});
  assert.equal(result.state,'needs_authorization');
});

test('hosted Cloudflare search and execution use the shared plugin dispatcher, not local credentials', async () => {
  const requests = [];
  const options = {
    env: {CLOUDFLARE_API_TOKEN:'local-must-not-be-used'},
    write:()=>{},
    requestStudio: async (route, request) => {
      requests.push({route,method:request.method,authorityMode:request.authorityMode,body:request.body});
      return {ok:true,result:{ok:true}};
    },
  };
  await runCloudflare(['search','list Workers scripts','--account','a'.repeat(32),'--json'],options);
  await runCloudflare(['execute','return await cloudflare.context()','--json'],options);
  assert.deepEqual(requests.map(r=>r.route), ['/api/plugins/tools/execute','/api/plugins/tools/execute']);
  assert.ok(requests.every(r=>r.method==='POST'&&r.authorityMode==='account'));
  assert.deepEqual(requests[0].body,{tool_key:'cloudflare-api-runtime.search',arguments:{query:'list Workers scripts',account_id:'a'.repeat(32)}});
  assert.deepEqual(requests[1].body,{tool_key:'cloudflare-api-runtime.execute',arguments:{code:'return await cloudflare.context()'}});
});
