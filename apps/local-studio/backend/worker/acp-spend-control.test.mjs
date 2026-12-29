import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { publishedPricingForModel } from '@inneranimalmedia/agentsam-sdk/models';
import { costUnits, tokenCostBound } from '@inneranimalmedia/agentsam-sdk/agent/spend-control';
import { reserveAcpSpend, recordAcpSpend, getAcpSpend } from './acp-spend-control.js';

function fixture(t){
  const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
  raw.exec(`CREATE TABLE agentsam_agent_run(id TEXT PRIMARY KEY,account_id TEXT,parent_run_id TEXT,status TEXT,cancel_requested INT,model_key TEXT,event_seq INT DEFAULT -1);
  CREATE TABLE agentsam_agent_run_event(event_id TEXT PRIMARY KEY,run_id TEXT,seq INT,event_type TEXT,label TEXT,source_kind TEXT,source_name TEXT,evidence_json TEXT,UNIQUE(run_id,seq));
  CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,max_cost_per_call_usd REAL,max_cost_per_session_usd REAL);
  CREATE TABLE agentsam_model_catalog(model_key TEXT,provider TEXT,context_window INT,max_output_tokens INT,is_active INT);
  CREATE TABLE agentsam_model_pricing(provider TEXT,model_key TEXT,pricing_kind TEXT,currency TEXT,input_rate_per_mtok REAL,output_rate_per_mtok REAL,cache_read_rate_per_mtok REAL,cache_write_5m_rate_per_mtok REAL,fast_mode_input_rate_per_mtok REAL,long_ctx_threshold_tokens INT,long_ctx_input_rate_per_mtok REAL,long_ctx_output_rate_per_mtok REAL,source_url TEXT,source_verified_at TEXT,effective_from TEXT,effective_to TEXT,is_active INT);
  INSERT INTO agentsam_account_policy VALUES('a',1,.00025),('b',1,1);
  INSERT INTO agentsam_agent_run(id,account_id,parent_run_id,status,cancel_requested,model_key) VALUES ('root','a',NULL,'running',0,NULL),('child','a','root','running',0,NULL),('helper','a','child','running',0,NULL),('other','b',NULL,'running',0,NULL);`);
  const db={prepare(sql){return{bind(...params){return{first:async()=>raw.prepare(sql).get(...params),all:async()=>({results:raw.prepare(sql).all(...params)}),run:async()=>({meta:{changes:Number(raw.prepare(sql).run(...params).changes)}})}}}}};
  return {raw,db};
}
const call={ model_key:'openai:gpt-6-luna', input_tokens:100, max_output_tokens:100 };
test('root, child and grandchild contend for one atomic account session cap',async t=>{
  const {db,raw}=fixture(t);
  const outcomes=await Promise.allSettled(['root','child','helper'].map(id=>reserveAcpSpend(db,'a',id,call)));
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,2);
  assert.equal(outcomes.filter(r=>r.status==='rejected').length,1);
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM agentsam_agent_run_event WHERE run_id='root' AND event_type='spend.reserved'").get().n,2);
  await assert.rejects(reserveAcpSpend(db,'a','other',call),/spend_run_unavailable/);
  assert.equal((await reserveAcpSpend(db,'b','other',call)).ok,true);
});
test('zero per-call cap, unknown price and cancellation enforce before admission',async t=>{
  const {db,raw}=fixture(t);
  raw.exec("UPDATE agentsam_account_policy SET max_cost_per_call_usd=0 WHERE account_id='a'");
  await assert.rejects(reserveAcpSpend(db,'a','child',call),/spend_limit_exceeded/);
  await assert.rejects(reserveAcpSpend(db,'a','child',{...call,model_key:'unknown'}),error=>error.code==='spend_cost_bound_unavailable');
  raw.exec("UPDATE agentsam_agent_run SET cancel_requested=1 WHERE id='root'");
  await assert.rejects(reserveAcpSpend(db,'a','helper',call),/spend_run_unavailable/);
});

test('reservation receipt, recorded usage and ledger read give exact, reconcilable metrics',async t=>{
  const {db,raw}=fixture(t);
  raw.exec("UPDATE agentsam_account_policy SET max_cost_per_session_usd=1 WHERE account_id='a'");
  const first=await reserveAcpSpend(db,'a','child',call);
  assert.equal(first.root_run_id,'root');
  assert.equal(first.model_key,'openai:gpt-6-luna');
  assert.equal(first.ledger.reserved_units,first.units);
  assert.equal(first.ledger.reservations,1);
  assert.equal(first.ledger.session_limit_units,1e9);
  assert.equal(first.ledger.remaining_units,1e9-first.units);
  const second=await reserveAcpSpend(db,'a','helper',call);
  assert.equal(second.ledger.reserved_units,first.units+second.units);

  const observed={reservation_id:first.reservation_id,model_key:'openai:gpt-6-luna',input_tokens:90,output_tokens:40,cached_input_tokens:10,service_tier:'default',cost_usd:0.000004};
  const recorded=await recordAcpSpend(db,'a','child',observed);
  assert.equal(recorded.recorded,true);
  assert.equal(recorded.observation.cost_units,4000);
  assert.equal(recorded.observation.reserved_units,first.units);
  assert.equal((await recordAcpSpend(db,'a','child',observed)).duplicate,true,'one observation per reservation');
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM agentsam_agent_run_event WHERE event_type='spend.observed'").get().n,1);

  const ledger=await getAcpSpend(db,'a','helper');
  assert.equal(ledger.root_run_id,'root');
  assert.equal(ledger.reserved.units,first.units+second.units);
  assert.equal(ledger.reserved.count,2);
  assert.deepEqual({units:ledger.observed.units,count:ledger.observed.count,i:ledger.observed.input_tokens,o:ledger.observed.output_tokens,c:ledger.observed.cached_input_tokens},{units:4000,count:1,i:90,o:40,c:10});
  assert.equal(ledger.unobserved_reservations,1);
  assert.equal(ledger.remaining_units,1e9-first.units-second.units,'observed usage never releases a reservation');
  assert.deepEqual(ledger.by_model.map(m=>[m.model_key,m.reservations,m.observations]),[['openai:gpt-6-luna',2,1]]);
});
test('observations are bound to their own reservation, run lineage and account',async t=>{
  const {db}=fixture(t);
  const r=await reserveAcpSpend(db,'a','child',call);
  await assert.rejects(recordAcpSpend(db,'a','child',{reservation_id:'evt_nope'}),/spend_reservation_unknown/);
  await assert.rejects(recordAcpSpend(db,'a','helper',{reservation_id:r.reservation_id}),/spend_reservation_run_mismatch/);
  await assert.rejects(recordAcpSpend(db,'a','child',{reservation_id:r.reservation_id,model_key:'other'}),/spend_reservation_model_mismatch/);
  await assert.rejects(recordAcpSpend(db,'a','child',{reservation_id:r.reservation_id,input_tokens:-1}),/spend_observation_invalid:input_tokens/);
  await assert.rejects(recordAcpSpend(db,'a','child',{reservation_id:r.reservation_id,cost_usd:'x'}),/spend_observation_invalid:cost_usd/);
  await assert.rejects(recordAcpSpend(db,'b','child',{reservation_id:r.reservation_id}),/spend_run_unavailable/);
  await assert.rejects(getAcpSpend(db,'b','child'),/spend_run_unavailable/);
});

test('non-OpenAI models reserve at their published context-window bound, not a blanket refusal',async t=>{
  const {db,raw}=fixture(t);
  raw.exec("UPDATE agentsam_account_policy SET max_cost_per_call_usd=2,max_cost_per_session_usd=5 WHERE account_id='a'");
  const request={model_key:'muse-ember-1.1',input_tokens:1_048_576,max_output_tokens:4096,bound:'context_window'};
  const units=costUnits(tokenCostBound(publishedPricingForModel('muse-ember-1.1'),1_048_576,4096));
  for(const model_key of ['muse-ember-1.1','meta:muse-ember-1.1']){
    const receipt=await reserveAcpSpend(db,'a','child',{...request,model_key});
    assert.equal(receipt.units,units);
    assert.equal(receipt.model_key,model_key);
  }
  for(const model_key of ['anthropic:claude-opus-5-6','gemini:gemini-4-neon','xai:grok-4.7']){
    const receipt=await reserveAcpSpend(db,'a','child',{model_key,input_tokens:20_000,max_output_tokens:4096,bound:'provider_count'});
    assert.equal(receipt.units,costUnits(tokenCostBound(publishedPricingForModel(model_key),20_000,4096)));
  }
  // A short prompt with a long reply allowance is an ordinary call.
  assert.equal((await reserveAcpSpend(db,'a','child',{model_key:'anthropic:claude-opus-5-6',input_tokens:527,max_output_tokens:32_768,bound:'provider_count'})).ok,true);
  const refused=error=>error.code==='spend_cost_bound_unavailable';
  await assert.rejects(reserveAcpSpend(db,'a','child',{...request,model_key:'meta:not-published'}),refused);
  await assert.rejects(reserveAcpSpend(db,'a','child',{...request,max_output_tokens:undefined}),refused);
});
