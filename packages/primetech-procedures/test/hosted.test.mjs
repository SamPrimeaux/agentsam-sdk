import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostedPrimeTechExecutor, hostedPrimeTechProcedures } from '../src/hosted.js';
import { calculateAssemblyThickness } from '../../agentsam-architectural-intelligence/mcp/assembly.mjs';
const operations={'arch.assembly.thickness':calculateAssemblyThickness};
const request={id:'arch.assembly.calculate',version:'0.1.0',input:{layers:[{name:'panel',thickness_in:0.5},{name:'board',thickness_in:0.75}]}};
test('hosted executor validates real output and persists account-scoped artifact and receipt',async()=>{
  const objects=new Map();const execute=createHostedPrimeTechExecutor({accountId:'acct_one',operations,bucket:{put:async(k,v,opts)=>objects.set(k,{v,opts})}});
  const result=await execute(request);
  assert.equal(result.output.total_in,1.25);assert.equal(result.output.total_mm,31.75);
  assert.equal(result.status,'completed');assert.equal(result.receipt.written,true);assert.equal(objects.size,2);
  for(const [key,value] of objects){assert.match(key,/^primetech\/hosted\/v1\/acct_one\/ptr_/);assert.equal(value.opts.customMetadata.account_id,'acct_one');}
  const receipt=JSON.parse(objects.get(result.receipt.ref).v);assert.equal(receipt.verification.ok,true);assert.match(receipt.output_sha256,/^[a-f0-9]{64}$/);
});
test('hosted catalog only offers bound operations, rejects unbound, unknown, invalid or caller-scoped input',async()=>{
  assert.deepEqual(hostedPrimeTechProcedures(operations),[{id:'arch.assembly.calculate',version:'0.1.0',effect:'read'}]);
  const execute=createHostedPrimeTechExecutor({accountId:'acct_one',operations,bucket:{put:async()=>assert.fail('invalid request wrote storage')}});
  for(const bad of [{...request,accountId:'other'}, {...request,input:{layers:[{name:'x',thickness_in:-1}]}}, {...request,version:'9.0.0'}, {id:'media.asset.preflight',version:'0.1.0',input:{assetId:'a'}}, {id:'repo.git.status',version:'0.1.0',input:{}}]) await assert.rejects(execute(bad),/primetech_/);
  assert.throws(()=>createHostedPrimeTechExecutor({accountId:'../other',operations,bucket:{put(){}}}),/authenticated_account/);
});
test('an unverified output or failed persistence cannot report a successful execution',async()=>{
  const bad=createHostedPrimeTechExecutor({accountId:'acct_one',operations:{'arch.assembly.thickness':()=>({fake:true})},bucket:{put:async()=>assert.fail('unverified result written')}});
  await assert.rejects(bad(request),/output_verification_failed/);
  const noStorage=createHostedPrimeTechExecutor({accountId:'acct_one',operations,bucket:{put:async()=>{throw Error('storage unavailable')}}});
  await assert.rejects(noStorage(request),/storage unavailable/);
});
