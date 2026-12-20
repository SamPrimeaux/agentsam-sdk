import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { authorizeAcpDelegation, prepareAcpChildDispatches } from './acp-delegation-policy.js';

function fixture(t) {
  const raw = new DatabaseSync(':memory:'); t.after(()=>raw.close());
  raw.exec(`CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,subagents_enabled INTEGER,parallel_execution_enabled INTEGER,max_spawn_depth INTEGER,max_tool_risk TEXT,approval_mode TEXT,max_cost_per_session_usd REAL,max_cost_per_call_usd REAL);
  CREATE TABLE agentsam_agent_run(id TEXT PRIMARY KEY, account_id TEXT, parent_run_id TEXT,status TEXT,cancel_requested INTEGER);
  INSERT INTO agentsam_account_policy VALUES('a',1,1,2,'medium','ask',NULL,NULL);
  INSERT INTO agentsam_agent_run VALUES('root','a',NULL,'running',0),('child','a','root','running',0),('grandchild','a','child','running',0),('other','b',NULL,'running',0);`);
  return {raw, db:{prepare(sql){return {bind(...args){return {first: async()=>raw.prepare(sql).get(...args)}}}}}};
}
test('account policy owns delegation, depth and approval; input cannot grant them', async t=>{
  const {db,raw}=fixture(t);
  assert.deepEqual(await authorizeAcpDelegation(db,'a','root',{requires_approval:false}),{requires_approval:true,depth:1});
  assert.equal((await authorizeAcpDelegation(db,'a','child')).depth,2);
  await assert.rejects(authorizeAcpDelegation(db,'a','grandchild'), {code:'spawn_depth_exceeded'});
  await assert.rejects(authorizeAcpDelegation(db,'a','other'), {code:'parent_run_not_found'});
  await assert.rejects(authorizeAcpDelegation(db,'b','other'), {code:'account_policy_unavailable'});
  raw.exec("UPDATE agentsam_account_policy SET subagents_enabled=0 WHERE account_id='a'");
  await assert.rejects(authorizeAcpDelegation(db,'a','root',{subagents_enabled:true}),{code:'subagent_spawn_disabled'});
});
test('parallel disabled, cancelled parent, risk and budget cap fail closed',async t=>{
  const {db,raw}=fixture(t);
  raw.exec("UPDATE agentsam_account_policy SET parallel_execution_enabled=0");
  await assert.rejects(authorizeAcpDelegation(db,'a','root'),{code:'fanout_execution_disabled'});
  raw.exec("UPDATE agentsam_account_policy SET parallel_execution_enabled=1,max_tool_risk='low'");
  await assert.rejects(authorizeAcpDelegation(db,'a','root'),{code:'risk_ceiling_exceeded'});
  raw.exec("UPDATE agentsam_account_policy SET max_tool_risk='medium',max_cost_per_call_usd=1");
  assert.equal((await authorizeAcpDelegation(db,'a','root')).depth,1);
  await assert.rejects(authorizeAcpDelegation(db,'a','root',{cost_cap_usd:1}),{code:'delegation_cost_enforcement_unavailable'});
  raw.exec("UPDATE agentsam_account_policy SET max_cost_per_call_usd=NULL; UPDATE agentsam_agent_run SET cancel_requested=1 WHERE id='root'");
  await assert.rejects(authorizeAcpDelegation(db,'a','child'),{code:'parent_run_terminal'});
});
test('prepare each independent child and preserve per-child failures',async()=>{
  const seen=[];
  const result=await prepareAcpChildDispatches({child_run_ids:['a','b','a']},async id=>{
    seen.push(id);if(id==='b')throw Object.assign(new Error(),{code:'offline'});return {approval_id:'appr_'+id};
  });
  assert.deepEqual(seen,['a','b']);
  assert.deepEqual(result.dispatches,[{run_id:'a',approval_id:'appr_a'},{run_id:'b',status:'blocked',error:'offline'}]);
  assert.equal((await prepareAcpChildDispatches({run_id:'root'},async()=>({approval_id:'a'}))).dispatch.approval_id,'a');
  let calls=0;await prepareAcpChildDispatches({status:'awaiting_approval',child_run_ids:[]},async()=>{calls++});assert.equal(calls,0);
});
