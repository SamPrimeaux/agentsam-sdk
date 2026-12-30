import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {authorizeConnectedToolAction} from './connected-tool-approval.js';
test('connected mutation asks once, binds exact arguments and consumes the existing approval atomically',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  sqlite.exec(`CREATE TABLE agentsam_approval_queue(
    id TEXT PRIMARY KEY,account_id TEXT,session_id TEXT,conversation_id TEXT,agent_run_id TEXT,tool_call_id TEXT,
    terminal_job_id TEXT,execution_step_id TEXT,capability_key TEXT,workflow_key TEXT,tool_name TEXT,tool_id TEXT,
    tool_key TEXT,handler_key TEXT,route_key TEXT,action_summary TEXT,sanitized_input_json TEXT,response_json TEXT,
    metadata_json TEXT,risk_level TEXT,approval_type TEXT,status TEXT,expires_at INTEGER,created_at INTEGER,decided_at INTEGER
  )`);
  const db={prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {
    first:async()=>stmt.get(...args)||null,run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}})
  };}};}};
  const input={accountId:'a1',authority:'session:s1',sessionId:'s1',conversationId:'c1',
    tool:{id:'t1',tool_key:'github.write',handler_key:'write',risk_level:'high',connector_access_class:'write'},args:{repo:'sam/repo',path:'README'}};
  let approvalId;
  await assert.rejects(()=>authorizeConnectedToolAction(db,input),e=>{approvalId=e.approvalId;return e.code==='approval_required'&&Boolean(approvalId);});
  await assert.rejects(()=>authorizeConnectedToolAction(db,{...input,approvalId}),/approval_required/);
  await assert.rejects(()=>authorizeConnectedToolAction(db,input),e=>e.code==='approval_required'&&e.approvalId===approvalId);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM agentsam_approval_queue").get().n,1);
  sqlite.prepare("UPDATE agentsam_approval_queue SET status='approved' WHERE id=?").run(approvalId);
  await assert.rejects(()=>authorizeConnectedToolAction(db,{...input,approvalId,args:{repo:'other/repo',path:'README'}}),/approval_request_mismatch/);
  await assert.rejects(()=>authorizeConnectedToolAction(db,{...input,approvalId,authority:'session:s2'}),/approval_request_mismatch/);
  const results=await Promise.allSettled([authorizeConnectedToolAction(db,input),authorizeConnectedToolAction(db,{...input,approvalId})]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected'&&x.reason.code==='approval_already_consumed').length,1);
});

