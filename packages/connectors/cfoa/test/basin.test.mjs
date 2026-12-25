import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverBasinResources} from '../src/families/basin.js';

test('Basin is absent without connected Cloudflare account',async()=>{
 const x=await discoverBasinResources(null);
 assert.equal(x.enabled,false);
 assert.equal(x.warehouses.length,0);
});
test('Basin discovery reads actual authorized catalog and pipeline API results only',async()=>{
 const paths=[];
 const client={accountId:'account-01',async request(_method,path){
   paths.push(path);
   if(path.endsWith('/basin-catalog'))return {result:{warehouses:[{id:'warehouse-1',name:'analytics',status:'active'}]}};
   return {result:[{id:'pipeline-1',name:'events-to-iceberg',status:'running'}]};
 }};
 const data=await discoverBasinResources(client);
 assert.equal(data.status,'connected');
 assert.deepEqual(data.warehouses.map(x=>x.id),['warehouse-1']);
 assert.deepEqual(data.pipelines.map(x=>x.id),['pipeline-1']);
 assert.deepEqual(data.catalogTables,[]);
 assert.ok(paths.every(x=>x.startsWith('/accounts/account-01/')));
});
test('Basin never invents authorized resources when all discovery fails',async()=>{
 const err=()=>Promise.reject(Object.assign(new Error('unauthorized'),{code:'permission_denied'}));
 const data=await discoverBasinResources({accountId:'account',request:err});
 assert.equal(data.status,'permission_required');
 assert.equal(data.warehouses.length,0);
 assert.equal(data.pipelines.length,0);
});

import {createBasinSqlExecutor} from '../src/families/basin.js';

test('Basin SQL calls only the dedicated HTTPS endpoint with the provided bearer credential',async()=>{
 const accountId='a'.repeat(32);
 const query='SELECT event_id FROM agentsam_runtime.events_v1';
 const execute=createBasinSqlExecutor({accountId,bucket:'agentsam-analytics',token:'test-token',fetchImpl:async(url,options)=>{
   assert.equal(url,'https://api.sql.cloudflarestorage.com/api/v1/accounts/'+accountId+'/basin-sql/query/agentsam-analytics');
   assert.equal(options.method,'POST');
   assert.equal(options.redirect,'error');
   assert.equal(options.headers.Authorization,'Bearer test-token');
   assert.deepEqual(JSON.parse(options.body),{query});
   assert.ok(options.signal instanceof AbortSignal);
   return Response.json({success:true,result:{rows:[{event_id:'event-one'}]}});
 }});
 assert.deepEqual(await execute(query),[{event_id:'event-one'}]);
 await assert.rejects(()=>execute('DELETE FROM events'),{code:'basin_query_invalid'});
});

test('Basin SQL fails closed on missing credential, invalid destination, denied access and malformed results',async()=>{
 const options={accountId:'a'.repeat(32),bucket:'agentsam-analytics',token:'test-token'};
 assert.throws(()=>createBasinSqlExecutor({...options,token:''}),{code:'basin_credential_required'});
 assert.throws(()=>createBasinSqlExecutor({...options,bucket:'../evil'}),{code:'basin_destination_invalid'});
 for(const [status,body,code] of [
    [403,{},'basin_permission_required'],[429,{},'basin_rate_limited'],
    [200,{success:false,errors:[{message:'test-token'}]},'basin_query_failed'],
    [200,{success:true,result:{}},'basin_response_invalid']
 ]){
   const execute=createBasinSqlExecutor({...options,fetchImpl:async()=>Response.json(body,{status})});
   await assert.rejects(()=>execute('SELECT 1'),e=>e.code===code&&!String(e).includes('test-token'));
 }
});
