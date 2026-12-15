import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteDatabase } from '../../src/local/sqlite.js';
import { applyRuntimeMigrations } from '../../src/local/migrations.js';
import { DatabaseAgentControlClient } from '../../src/acp/database-client.js';
import { appendAgentRunEvent, requestAgentApproval, decideAgentApproval } from '../../src/acp/dependencies.js';
import { createAcpQueueExecutor } from '../../src/acp/queue-executor.js';

async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acp-consumer-'));
 const db=await createLocalSqliteDatabase(path.join(dir,'fixture.sqlite'));
 t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
 await applyRuntimeMigrations(db);
 await db.exec("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY,status TEXT); INSERT OR IGNORE INTO accounts(id,status) VALUES ('acct_exec','active');");
 const control=new DatabaseAgentControlClient({database:db,accountId:'acct_exec',requireAccount:true});
 const runtime={id:'conn_exact',connection_id:'conn_exact',provider:'local',substrate:'host',lifecycle:'persistent',runtime_adapter:'agentsamd',transport:'direct_https',status:'ready',active:true,selectable:true,capabilities:{exec:true}};
 const start=async(requirements={})=>{
  const run=await control.start({objective:'Read a fixture',runtime_requirements:{connection_id:runtime.id,...requirements}});
  const job=await db.prepare('SELECT id FROM agentsam_queue_job WHERE source_run_id=?').bind(run.run_id).first();
  const approval=await requestAgentApproval(db,{account_id:'acct_exec',agent_run_id:run.run_id,approval_type:'terminal',risk_level:'high',action_summary:'Launch fixture',expires_at:Math.floor(Date.now()/1000)+3600});
  await appendAgentRunEvent(db,{runId:run.run_id,eventType:'run.dispatch_requested',evidence:{approval_id:approval.id,connection_id:runtime.id},dedupeKey:`dispatch:${job.id}`});
  return {run,job,approval};
 };
 const decide=(approval,decision)=>decideAgentApproval(db,{id:approval.id,accountId:'acct_exec',actorId:'acct_exec',decision});
 return {db,control,runtime,start,decide};
}

test('approved agent.run claims once, executes exact runtime, persists same D1-shaped run receipt',async t=>{
 const {db,control,runtime,start,decide}=await fixture(t);
 const {run,job,approval}=await start();let calls=0;
 const consumer=createAcpQueueExecutor({database:db,runtimeRegistry:async context=>{assert.equal(context.account_id,'acct_exec');return [runtime];},execute:async request=>{calls++;assert.equal(request.runId,run.run_id);assert.equal(request.runtimeSelection.runtime.connection_id,runtime.id);assert.equal((await control.getRun(run.run_id)).storageStatus,'running');return {ok:true,connection_id:runtime.id,terminal_job_id:'tjob_fixture',output:'actual result',usage:{cumulative:{input_tokens:12,output_tokens:3}},tool_calls:1};}});
 assert.equal(await consumer.drainOne(),null);
 await decide(approval,'approved');
 assert.equal((await consumer.drainOne()).status,'completed');
 assert.equal(await consumer.drainOne(),null);
 assert.equal(calls,1);
 const receipt=await control.receipt(run.run_id);assert.equal(receipt.status,'completed');assert.equal(receipt.execution.jobId,job.id);assert.equal(receipt.execution.result.output,'actual result');assert.equal(receipt.usage.inputTokens,12);assert.equal(receipt.lastEvent.eventType,'run.completed');
});

test('denied and cancelled jobs never execute; expired running lease is not replayed',async t=>{
 const {db,control,runtime,start,decide}=await fixture(t);
 let calls=0;const consumer=createAcpQueueExecutor({database:db,runtimeRegistry:async()=>[runtime],execute:async()=>{calls++;throw Error('must not execute');}});
 const denied=await start();await decide(denied.approval,'denied');assert.equal((await consumer.drainOne()).status,'failed');
 const cancelled=await start();await control.cancel(cancelled.run.run_id);assert.equal((await consumer.drainOne()).status,'cancelled');
 const stale=await start();await decide(stale.approval,'approved');await db.prepare("UPDATE agentsam_queue_job SET status='running',lease_owner='previous',lease_generation=1,lease_expires_at=1 WHERE id=?").bind(stale.job.id).run();await db.prepare("UPDATE agentsam_agent_run SET status='running' WHERE id=?").bind(stale.run.run_id).run();assert.equal((await consumer.drainOne()).status,'failed');assert.equal(calls,0);assert.equal((await control.getRun(stale.run.run_id)).errorCode,'acp_execution_interrupted');
});


test('a running execution renews its lease and cannot be reclaimed while healthy', async t=>{
 const {db,runtime,start,decide}=await fixture(t);
 const {job,approval}=await start();await decide(approval,'approved');
 let release, started, calls=0;
 const ready=new Promise(resolve=>{started=resolve;});
 const held=new Promise(resolve=>{release=resolve;});
 const consumer=createAcpQueueExecutor({database:db,leaseSeconds:3,runtimeRegistry:async()=>[runtime],execute:async()=>{
   calls++;started();await held;return {ok:true,connection_id:runtime.id,terminal_job_id:'tjob_long'};
 }});
 const running=consumer.drainOne();
 try{
   await ready;
   const original=await db.prepare('SELECT lease_expires_at FROM agentsam_queue_job WHERE id=?').bind(job.id).first();
   await new Promise(resolve=>setTimeout(resolve,4100));
   const updated=await db.prepare('SELECT lease_expires_at,status FROM agentsam_queue_job WHERE id=?').bind(job.id).first();
   assert.equal(updated.status,'running');
   assert.ok(updated.lease_expires_at>original.lease_expires_at);
   assert.ok(updated.lease_expires_at>Math.floor(Date.now()/1000));
   assert.equal(await consumer.drainOne(),null);
 }finally{release();await running;}
 assert.equal((await running).status,'completed');
 assert.equal(calls,1);
});

test('approved dispatch rechecks placement and tool availability before execution', async t => {
  const {db, runtime, start, decide} = await fixture(t);
  let calls = 0;
  const consumer = createAcpQueueExecutor({
    database: db, runtimeRegistry: async () => [runtime],
    execute: async () => { calls++; throw Error('unexpected execution'); },
  });
  for (const [lane, git] of [['remote', true], ['local', false]]) {
    runtime.execution_lane = 'local';
    runtime.capabilities['tool.git'] = true;
    const {approval} = await start({execution_lane: 'local', capabilities: ['tool.git']});
    await decide(approval, 'approved');
    runtime.execution_lane = lane;
    runtime.capabilities['tool.git'] = git;
    assert.equal((await consumer.drainOne()).status, 'failed');
  }
  assert.equal(calls, 0);
});

test('portable moderate tool risk is normalized to the approval queue medium vocabulary',async t=>{
 const {db}=await fixture(t);
 const approval=await requestAgentApproval(db,{
  account_id:'acct_exec',approval_type:'tool',risk_level:'moderate',
  action_summary:'Run a moderate-risk portable tool',expires_at:Math.floor(Date.now()/1000)+3600,
 });
 assert.equal(approval.riskLevel,'medium');
 const stored=await db.prepare('SELECT risk_level FROM agentsam_approval_queue WHERE id=? AND account_id=?').bind(approval.id,'acct_exec').first();
 assert.equal(stored.risk_level,'medium');
});
