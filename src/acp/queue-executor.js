import { randomUUID } from 'node:crypto';
import { createAgentRunJobHandler } from './agent-executor.js';
import { appendAgentRunEvent } from './dependencies.js';
import { EXECUTION_TIMEOUTS } from '../../packages/runtime-protocol/src/timeouts.js';

const now = () => Math.floor(Date.now() / 1000);
const changed = result => Number(result?.meta?.changes ?? result?.changes ?? 0);
const terminal = new Set(['completed', 'failed', 'cancelled', 'partial']);
const errorWith = code => Object.assign(new Error(code), { code });
const authorizationJoin = `JOIN agentsam_agent_run r ON r.id=q.source_run_id AND r.account_id=q.account_id
 JOIN accounts a ON a.id=q.account_id AND a.status='active'
 JOIN agentsam_agent_run_event e ON e.run_id=r.id AND e.event_type='run.dispatch_requested' AND e.dedupe_key='dispatch:'||q.id
 JOIN agentsam_approval_queue p ON p.id=json_extract(e.evidence_json,'$.approval_id') AND p.account_id=q.account_id AND p.agent_run_id=r.id`;

/** Durable account-scoped consumer of the existing ACP queue. The execution
 * host supplies the actual runtime. Expired running leases are not replayed:
 * the previous worker may already have performed side effects. */
export function createAcpQueueExecutor({ database, runtimeRegistry, execute, leaseSeconds = EXECUTION_TIMEOUTS.leaseSeconds } = {}) {
  if (!database?.prepare || !database?.batch || typeof runtimeRegistry !== 'function' || typeof execute !== 'function') throw new TypeError('acp_executor_dependencies_required');
  const handler = createAgentRunJobHandler({ runtimeRegistry, execute });
  async function finish(row, status, result = null, error = null) {
    const time = now();
    const lease = [row.id, row.account_id, row.lease_owner, row.lease_generation];
    const code = error ? String(error.code || 'acp_execution_failed').slice(0,120) : null;
    const usage = result?.usage?.cumulative || {};
    const number = n => Math.max(0, Math.trunc(Number(n) || 0));
    const writes = await database.batch([
      database.prepare(`UPDATE agentsam_agent_run SET status=?,completed_at_unix=?,updated_at_unix=?,
        latency_ms=CASE WHEN started_at_unix IS NULL THEN NULL ELSE MAX(0,(?-started_at_unix)*1000) END,
        error_code=?,error_message=?,model_call_count=?,tool_call_count=?,input_tokens=?,cached_input_tokens=?,output_tokens=?,reasoning_tokens=?,cost_usd=?
        WHERE id=? AND account_id=? AND status IN ('queued','running') AND EXISTS (SELECT 1 FROM agentsam_queue_job WHERE id=? AND account_id=? AND lease_owner=? AND lease_generation=? AND status='running')`)
        .bind(status,time,time,time,code,code,number(result?.model_calls),number(result?.tool_calls),number(usage.input_tokens),number(usage.cached_input_tokens),number(usage.output_tokens),number(usage.reasoning_tokens),Math.max(0,Number(result?.cost_usd)||0),row.source_run_id,row.account_id,...lease),
      database.prepare(`UPDATE agentsam_queue_job SET status=?,result_json=?,error_json=?,completed_at_unix=?,updated_at_unix=?,lease_owner=NULL,lease_expires_at=NULL WHERE id=? AND account_id=? AND lease_owner=? AND lease_generation=? AND status='running'`)
        .bind(status==='partial'?'failed':status,result===null?null:JSON.stringify(result),code?JSON.stringify({code}):null,time,time,...lease),
    ]);
    if(changed(writes[0])===1) await appendAgentRunEvent(database,{runId:row.source_run_id,eventType:`run.${status}`,phase:'execute',label:`Agent run ${status}`,evidence:{job_id:row.id,connection_id:result?.connection_id||null,terminal_job_id:result?.terminal_job_id||null,error_code:code},dedupeKey:`execution:${row.id}:terminal`});
    return {job_id:row.id,run_id:row.source_run_id,status,committed:changed(writes[0])===1};
  }
  return Object.freeze({async drainOne(){
    const time=now();
    const stale=await database.prepare(`SELECT q.* FROM agentsam_queue_job q ${authorizationJoin} WHERE q.kind='agent.run' AND q.status='running' AND q.lease_expires_at<=? ORDER BY q.lease_expires_at LIMIT 1`).bind(time).first();
    if(stale)return finish(stale,'failed',null,errorWith('acp_execution_interrupted'));
    const row=await database.prepare(`SELECT q.*,r.cancel_requested,r.status AS run_status,r.model_key,r.reasoning_effort,r.requested_service_tier,p.status AS approval_status,p.expires_at AS approval_expires_at,e.evidence_json AS dispatch_json FROM agentsam_queue_job q ${authorizationJoin}
      WHERE q.kind='agent.run' AND q.status='queued' AND q.available_at<=? AND (r.cancel_requested=1 OR r.status IN ('completed','failed','cancelled','partial') OR p.status IN ('approved','denied','expired') OR (p.status='pending' AND p.expires_at<=?)) ORDER BY CASE q.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END DESC,q.created_at_unix LIMIT 1`).bind(time,time).first();
    if(!row)return null;
    const owner=`acp-${randomUUID()}`;
    const claimed=await database.prepare(`UPDATE agentsam_queue_job SET status='running',lease_owner=?,lease_expires_at=?,lease_generation=lease_generation+1,attempt=attempt+1,updated_at_unix=? WHERE id=? AND account_id=? AND status='queued' AND lease_generation=?`).bind(owner,time+leaseSeconds,time,row.id,row.account_id,row.lease_generation).run();
    if(changed(claimed)!==1)return null;
    row.lease_owner=owner;row.lease_generation=Number(row.lease_generation)+1;
    try{
      if(terminal.has(row.run_status))return finish(row,row.run_status);
      if(row.cancel_requested)return finish(row,'cancelled');
      if(row.approval_status!=='approved')return finish(row,'failed',null,errorWith(row.approval_status==='denied'?'approval_denied':'approval_expired'));
      const authorization=JSON.parse(row.dispatch_json),job=JSON.parse(row.job_json);
      if(job.account_id!==row.account_id||job.payload?.run_id!==row.source_run_id||!authorization.connection_id||!authorization.approval_id)throw errorWith('acp_dispatch_identity_invalid');
      job.payload.runtime_requirements={...job.payload.runtime_requirements,connection_id:authorization.connection_id};
      const started=await database.prepare(`UPDATE agentsam_agent_run SET status='running',started_at_unix=COALESCE(started_at_unix,?),updated_at_unix=? WHERE id=? AND account_id=? AND status='queued' AND cancel_requested=0`).bind(time,time,row.source_run_id,row.account_id).run();
      if(changed(started)!==1)return finish(row,'cancelled');
      await appendAgentRunEvent(database,{runId:row.source_run_id,eventType:'run.started',phase:'execute',label:'Agent runtime dispatch started',evidence:{job_id:row.id,connection_id:authorization.connection_id},dedupeKey:`execution:${row.id}:started`});
      // Keep a healthy long-running execution leased without replaying an expired job.
      let renewal=Promise.resolve(), renewing=false;
      const heartbeat=setInterval(()=>{
        if(renewing)return;
        renewing=true;
        renewal=(async()=>{
          const at=now();
          await database.prepare("UPDATE agentsam_queue_job SET lease_expires_at=?,updated_at_unix=? WHERE id=? AND account_id=? AND lease_owner=? AND lease_generation=? AND status='running' AND lease_expires_at>?").bind(at+leaseSeconds,at,row.id,row.account_id,row.lease_owner,row.lease_generation,at).run();
        })().catch(()=>{}).finally(()=>{renewing=false;});
      },Math.max(100,Math.min(15000,Math.floor(leaseSeconds*1000/3))));
      heartbeat.unref?.();
      let result;
      try{result=await handler(job,{account_id:row.account_id,authorization,model_key:row.model_key,reasoning_effort:row.reasoning_effort,service_tier:row.requested_service_tier});}
      finally{clearInterval(heartbeat);await renewal;}
      if(result?.ok!==true||result.connection_id!==authorization.connection_id||!result.terminal_job_id)throw errorWith('acp_execution_receipt_invalid');
      const current=await database.prepare('SELECT cancel_requested FROM agentsam_agent_run WHERE id=? AND account_id=?').bind(row.source_run_id,row.account_id).first();
      return finish(row,'completed',{...result,cancel_requested:Boolean(current?.cancel_requested)});
    }catch(error){return finish(row,'failed',error?.receipt||null,error);}
  }});
}
