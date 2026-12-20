import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { reserveAcpSpend } from './acp-spend-control.js';

function fixture(t){
  const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
  raw.exec(`CREATE TABLE agentsam_agent_run(id TEXT PRIMARY KEY,account_id TEXT,parent_run_id TEXT,status TEXT,cancel_requested INT,model_key TEXT,event_seq INT DEFAULT -1);
  CREATE TABLE agentsam_agent_run_event(event_id TEXT PRIMARY KEY,run_id TEXT,seq INT,event_type TEXT,label TEXT,source_kind TEXT,source_name TEXT,evidence_json TEXT,UNIQUE(run_id,seq));
  CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,max_cost_per_call_usd REAL,max_cost_per_session_usd REAL);
  INSERT INTO agentsam_account_policy VALUES('a',1,.00025),('b',1,1);
  INSERT INTO agentsam_agent_run(id,account_id,parent_run_id,status,cancel_requested,model_key) VALUES ('root','a',NULL,'running',0,NULL),('child','a','root','running',0,NULL),('helper','a','child','running',0,NULL),('other','b',NULL,'running',0,NULL);`);
  const db={prepare(sql){return{bind(...params){return{first:async()=>raw.prepare(sql).get(...params),run:async()=>({meta:{changes:Number(raw.prepare(sql).run(...params).changes)}})}}}}};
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
  await assert.rejects(reserveAcpSpend(db,'a','child',{...call,model_key:'unknown'}),/spend_cost_bound_unavailable/);
  raw.exec("UPDATE agentsam_agent_run SET cancel_requested=1 WHERE id='root'");
  await assert.rejects(reserveAcpSpend(db,'a','helper',call),/spend_run_unavailable/);
});
