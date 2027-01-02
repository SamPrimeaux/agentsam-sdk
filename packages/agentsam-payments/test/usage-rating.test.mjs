import test from 'node:test';
import assert from 'node:assert/strict';
import {rateTokenUsage,aggregateUsageAtoms,USAGE_ATOMS_PER_NANO_USD,USAGE_ATOMS_PER_CENT,normalizeFinalTokenUsage,
  prepareMetronomeTokenEvent,prepareMetronomeBatch,metronomeRateKey} from '../dist/index.js';
test('exact rating and markup retain fractional cents through aggregation',()=>{
  const r=rateTokenUsage({input_tokens:1},{input_tokens:'0.000000001'},1000);
  assert.deepEqual(r,{providerCostAtoms:'10000',retailAtoms:'11000'});
  const small=rateTokenUsage({input_tokens:1},{input_tokens:'0.15'},1000);
  assert.equal(small.retailAtoms,'1650000000000');
  const first=aggregateUsageAtoms([small.retailAtoms], '0',USAGE_ATOMS_PER_CENT);
  assert.equal(first.units,'0');
  const next=aggregateUsageAtoms(Array(99999).fill(small.retailAtoms),first.remainder,USAGE_ATOMS_PER_CENT);
  assert.equal(next.units,'1');assert.equal(next.remainder,'65000000000000000');
  assert.deepEqual(aggregateUsageAtoms([r.retailAtoms],'0',USAGE_ATOMS_PER_NANO_USD),{units:'0',remainder:'11000'});
  assert.throws(()=>rateTokenUsage({input_tokens:1},{},1000),/rate/);
  assert.throws(()=>rateTokenUsage({output_tokens:1.5},{output_tokens:'1'},1000),/token/);
});
test('OpenAI cache and reasoning are not counted twice',()=>{
  assert.deepEqual(normalizeFinalTokenUsage({format:'openai-responses',cacheWriteTtl:'30m',usage:{
    input_tokens:16000,input_tokens_details:{cached_tokens:12000,cache_write_tokens:3000},
    output_tokens:400,output_tokens_details:{reasoning_tokens:300}}}),{input_tokens:1000,cached_input_tokens:12000,output_tokens:400,cache_write_30m_tokens:3000});
  assert.throws(()=>normalizeFinalTokenUsage({format:'openai-chat',usage:{prompt_tokens:2,prompt_tokens_details:{cached_tokens:3},completion_tokens:1}}),/inconsistent/);
});
test('Anthropic cache durations and Gemini reasoning map to explicit buckets',()=>{
  assert.deepEqual(normalizeFinalTokenUsage({format:'anthropic-messages',usage:{input_tokens:1,output_tokens:2,cache_read_input_tokens:3,
    cache_creation_input_tokens:5,cache_creation:{ephemeral_5m_input_tokens:2,ephemeral_1h_input_tokens:3}}}),
    {input_tokens:1,cached_input_tokens:3,output_tokens:2,cache_write_5m_tokens:2,cache_write_1h_tokens:3});
  assert.deepEqual(normalizeFinalTokenUsage({format:'gemini-generate-content',textOnly:true,toolUse:false,usage:{promptTokenCount:13,cachedContentTokenCount:12,candidatesTokenCount:3,thoughtsTokenCount:1}}),{input_tokens:1,cached_input_tokens:12,output_tokens:4});
  assert.throws(()=>normalizeFinalTokenUsage({format:'anthropic-messages',usage:{input_tokens:1,output_tokens:1,cache_creation_input_tokens:1}}),/duration/);
});
const receipt={usageEventId:'ue_one',customerId:'customer-one',timestamp:'2027-01-01T12:00:00.000Z',billingBackend:'metronome',funding:'platform_managed',
  evidence:'provider_final',status:'succeeded',model:'anthropic/example',provider:'bedrock',contextTier:'standard',serviceTier:'standard',region:'global',tokens:{input_tokens:5,output_tokens:2}};
const rates=new Set(['input_tokens','output_tokens'].map(x=>metronomeRateKey(receipt,x)));
test('Metronome dry-run requires exact rate coverage, final provider evidence and a single selected billing backend',()=>{
  const event=prepareMetronomeTokenEvent(receipt,rates);
  assert.equal(event.transaction_id,'ue_one');assert.equal(event.event_type,'token-billing');assert.equal(event.properties.provider,'bedrock');
  assert.deepEqual(prepareMetronomeBatch([receipt],rates),[event]);assert.deepEqual(prepareMetronomeBatch([receipt],rates),[event]);
  for(const patch of [{funding:'byok'},{funding:'local'},{billingBackend:'stripe'},{billingBackend:'prepaid'},{status:'failed'},{evidence:'client_reported'},{evidence:'estimate'}])
    assert.throws(()=>prepareMetronomeTokenEvent({...receipt,...patch},rates),/not_billable/);
  assert.throws(()=>prepareMetronomeTokenEvent({...receipt,region:'us'},rates),/unmatched_rate/);
  assert.throws(()=>prepareMetronomeBatch([receipt,receipt],rates),/duplicate/);
});
