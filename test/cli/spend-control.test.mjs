import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpendController, costUnits, normalizeSpendPolicy, responseCostBound } from '../../src/agent/spend-control.js';
import { createOpenAIResponsesAdapter } from '../../src/providers/openai-responses.js';
import { getModelRecord } from '../../src/models/index.js';

const model = getModelRecord('gpt-6-luna');
const policy = (call, session) => ({max_cost_per_call_usd:call,max_cost_per_session_usd:session});
function fixture(limits, {fail = false, usage = true} = {}) {
  let committed=0, calls=0;
  const requests=[];
  const control=createSpendController({loadPolicy:async()=>limits,
    reserve(units,limit){if(committed+units>limit)throw new Error('spend_session_limit_exceeded');committed+=units;return {units};},
    settle(reservation,actual){committed+=actual-reservation.units;}});
  const provider=createOpenAIResponsesAdapter({apiKey:'fixture',modelRecord:model,spendControl:control,fetchImpl:async(url,options)=>{
    const body=JSON.parse(options.body);requests.push({url,body});
    if(url.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:100});
    calls++;
    if(fail)throw new Error('transport_failure');
    return Response.json({ id:'resp_test', status:'completed', service_tier:'default', output:[], ...(usage?{usage:{input_tokens:100,output_tokens:10}}:{}) });
  }});
  return {provider,requests,committed:()=>committed,calls:()=>calls};
}
const args={model:model.provider_model_id,input:'hello',maxOutputTokens:100};
test('a capped call counts the actual wire input and reconciles measured usage',async()=>{
  const f=fixture(policy(1,1));
  const result=await f.provider.create(args);
  assert.equal(f.calls(),1);assert.equal(f.requests.length,2);
  assert.equal(f.requests[0].body.input,'hello');
  assert.equal(f.requests[1].body.max_output_tokens,100);
  assert.equal(f.requests[1].body.context_management,undefined);
  assert.equal(f.committed(),costUnits(result.cost.total_usd));
});
test('zero and small caps decline generation; continuation also requires admission',async()=>{
  const blocked=fixture(policy(0,1));
  await assert.rejects(blocked.provider.create(args),e=>e.code==='spend_call_limit_exceeded'&&/per-call spend limit/.test(e.message));assert.equal(blocked.calls(),0);
  const f=fixture(policy(1,0.00013));
  await f.provider.create(args);
  await assert.rejects(f.provider.continueWithToolOutputs({...args,previousResponseId:'resp_test', toolOutputs:[{call_id:'call1',output:'result'}]}),/spend_session_limit_exceeded/);
  assert.equal(f.calls(),1);assert.equal(f.requests.at(-1).body.previous_response_id,'resp_test');
});
test('ambiguous billing is retained and unbounded compaction never reaches provider',async()=>{
  const f=fixture(policy(1,1),{fail:true});
  await assert.rejects(f.provider.create(args),/transport_failure/);assert.ok(f.committed()>0);
  await assert.rejects(f.provider.compact({model:model.provider_model_id,previousResponseId:'resp_test'}),/spend_compaction_bound_unavailable/);
  assert.equal(f.calls(),1);
  const g=fixture(policy(1,1),{usage:false});
  await assert.rejects(g.provider.create(args),e=>e.code==='spend_provider_usage_unavailable');assert.ok(g.committed()>0);
});
test('unknown or malformed policy and missing model price fail closed',()=>{
  assert.throws(()=>normalizeSpendPolicy({}),/spend_policy_unavailable/);
  assert.throws(()=>normalizeSpendPolicy(policy(-1,2)),/invalid_spend_limit/);
  assert.throws(()=>responseCostBound({...model,pricing:null},100,100),/spend_cost_bound_unavailable/);
});
