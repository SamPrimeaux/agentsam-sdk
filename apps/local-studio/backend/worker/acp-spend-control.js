import { getModelRecord } from '@inneranimalmedia/agentsam-sdk/models';
import { costUnits, responseCostBound } from '@inneranimalmedia/agentsam-sdk/agent/spend-control';
import { nextEventSeq } from '@inneranimalmedia/agentsam-sdk/acp/event-sequence';

// One root journal owns the reservation ledger for the entire execution tree.
// The INSERT is the admission transaction: concurrent workers cannot each
// observe the old balance and then independently consume the same funds.
// A reservation is never released on untrusted CLI-reported usage or timeout.
export async function reserveAcpSpend(db, accountId, runId, input) {
  const record = getModelRecord(input?.model_key);
  const units = costUnits(responseCostBound(record, input?.input_tokens, input?.max_output_tokens));
  const lineage = await db.prepare(`WITH RECURSIVE ancestry(id,parent_run_id,status,cancel_requested) AS (
    SELECT id,parent_run_id,status,cancel_requested FROM agentsam_agent_run WHERE account_id=? AND id=? AND status='running'
    UNION
    SELECT r.id,r.parent_run_id,r.status,r.cancel_requested FROM agentsam_agent_run r JOIN ancestry a ON r.id=a.parent_run_id WHERE r.account_id=?
  ) SELECT id FROM ancestry WHERE parent_run_id IS NULL AND NOT EXISTS(SELECT 1 FROM ancestry WHERE cancel_requested<>0 OR status IN ('completed','failed','cancelled','timed_out'))`).bind(accountId,runId,accountId).first();
  if (!lineage) throw new Error('spend_run_unavailable');
  const root = lineage.id;
  const seq = await nextEventSeq(db,root);
  const eventId = `evt_${crypto.randomUUID()}`;
  const evidence = JSON.stringify({ units, run_id:runId, model_key:record.model_key, input_tokens:input.input_tokens, max_output_tokens:input.max_output_tokens });
  const result = await db.prepare(`INSERT INTO agentsam_agent_run_event(event_id,run_id,seq,event_type,label,source_kind,source_name,evidence_json)
    SELECT ?,r.id,?,'spend.reserved','Model spend reserved','sam','acp-spend-control',?
    FROM agentsam_agent_run r JOIN agentsam_account_policy p ON p.account_id=r.account_id
    WHERE r.id=? AND r.account_id=? AND r.cancel_requested=0 AND r.status IN ('running','queued','partial')
      AND EXISTS(SELECT 1 FROM agentsam_agent_run child WHERE child.id=? AND child.account_id=r.account_id AND child.status='running' AND child.cancel_requested=0 AND (child.model_key IS NULL OR child.model_key=?))
      AND (p.max_cost_per_call_usd IS NULL OR ?<=CAST(p.max_cost_per_call_usd*1000000000 AS INTEGER))
      AND (p.max_cost_per_session_usd IS NULL OR ?+COALESCE((SELECT SUM(CAST(json_extract(e.evidence_json,'$.units') AS INTEGER)) FROM agentsam_agent_run_event e WHERE e.run_id=r.id AND e.event_type='spend.reserved'),0)<=CAST(p.max_cost_per_session_usd*1000000000 AS INTEGER))
  `).bind(eventId,seq,evidence,root,accountId,runId,record.model_key,units,units).run();
  if (Number(result.meta?.changes ?? result.changes ?? 0)!==1) throw new Error('spend_limit_exceeded_or_run_unavailable');
  return {ok:true,units,reservation_id:eventId};
}
