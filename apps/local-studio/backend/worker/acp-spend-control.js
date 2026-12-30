import { getModelRecord } from '@inneranimalmedia/agentsam-sdk/models';
import { costUnits, tokenCostBound } from '@inneranimalmedia/agentsam-sdk/agent/spend-control';
import { loadModelFacts } from './model-pricing.js';
import { nextEventSeq } from '@inneranimalmedia/agentsam-sdk/acp/event-sequence';

// The client declares the input it was bounded at (a provider count, or the model's whole
// context window) and its output maximum. What that costs is decided here.
async function reservationBound(db, input) {
  const facts = await loadModelFacts(db, input?.model_key);
  if (facts?.context_window && input.input_tokens > facts.context_window) throw new Error('spend_cost_bound_unavailable');
  if (facts?.max_output_tokens && input.max_output_tokens > facts.max_output_tokens) throw new Error('spend_cost_bound_unavailable');
  return tokenCostBound(facts?.pricing, input?.input_tokens, input?.max_output_tokens);
}

// One root journal owns the reservation ledger for the entire execution tree.
// The INSERT is the admission transaction: concurrent workers cannot each
// observe the old balance and then independently consume the same funds.
// A reservation is never released on untrusted CLI-reported usage or timeout.
export async function reserveAcpSpend(db, accountId, runId, input, {credentialId = null} = {}) {
  const units = costUnits(await reservationBound(db, input));
  const modelKey = getModelRecord(input.model_key)?.model_key ?? input.model_key;
  const lineage = await db.prepare(`WITH RECURSIVE ancestry(id,parent_run_id,status,cancel_requested) AS (
    SELECT id,parent_run_id,status,cancel_requested FROM agentsam_agent_run WHERE account_id=? AND id=? AND status='running'
    UNION
    SELECT r.id,r.parent_run_id,r.status,r.cancel_requested FROM agentsam_agent_run r JOIN ancestry a ON r.id=a.parent_run_id WHERE r.account_id=?
  ) SELECT id FROM ancestry WHERE parent_run_id IS NULL AND NOT EXISTS(SELECT 1 FROM ancestry WHERE cancel_requested<>0 OR status IN ('completed','failed','cancelled','timed_out'))`).bind(accountId,runId,accountId).first();
  if (!lineage) throw new Error('spend_run_unavailable');
  const root = lineage.id;
  const seq = await nextEventSeq(db,root);
  const eventId = `evt_${crypto.randomUUID()}`;
  const evidence = JSON.stringify({ units, run_id:runId, model_key:modelKey, input_tokens:input.input_tokens, max_output_tokens:input.max_output_tokens, credential_id:credentialId });
  const result = await db.prepare(`INSERT INTO agentsam_agent_run_event(event_id,run_id,seq,event_type,label,source_kind,source_name,evidence_json)
    SELECT ?,r.id,?,'spend.reserved','Model spend reserved','sam','acp-spend-control',?
    FROM agentsam_agent_run r JOIN agentsam_account_policy p ON p.account_id=r.account_id
    WHERE r.id=? AND r.account_id=? AND r.cancel_requested=0 AND r.status IN ('running','queued','partial')
      AND EXISTS(SELECT 1 FROM agentsam_agent_run child WHERE child.id=? AND child.account_id=r.account_id AND child.status='running' AND child.cancel_requested=0 AND (child.model_key IS NULL OR child.model_key=?))
      AND (p.max_cost_per_call_usd IS NULL OR ?<=CAST(p.max_cost_per_call_usd*1000000000 AS INTEGER))
      AND (p.max_cost_per_session_usd IS NULL OR ?+COALESCE((SELECT SUM(CAST(json_extract(e.evidence_json,'$.units') AS INTEGER)) FROM agentsam_agent_run_event e WHERE e.run_id=r.id AND e.event_type='spend.reserved'),0)<=CAST(p.max_cost_per_session_usd*1000000000 AS INTEGER))
  `).bind(eventId,seq,evidence,root,accountId,runId,modelKey,units,units).run();
  if (Number(result.meta?.changes ?? result.changes ?? 0)!==1) throw new Error('spend_limit_exceeded_or_run_unavailable');
  // The receipt carries the exact ledger position after admission, so callers never re-derive it.
  const totals = await ledgerTotals(db, root);
  const limits = await accountLimits(db, accountId);
  return {ok:true,units,reservation_id:eventId,root_run_id:root,model_key:modelKey,
    ledger:{reserved_units:totals.reserved_units,reservations:totals.reservations,...limits,
      remaining_units:limits.session_limit_units==null?null:Math.max(0,limits.session_limit_units-totals.reserved_units)}};
}

const toUnits = (usd) => usd == null ? null : Math.floor(Number(usd) * 1e9 + 1e-6);

async function accountLimits(db, accountId) {
  const p = await db.prepare('SELECT max_cost_per_call_usd,max_cost_per_session_usd FROM agentsam_account_policy WHERE account_id=?').bind(accountId).first();
  return { call_limit_units: toUnits(p?.max_cost_per_call_usd), session_limit_units: toUnits(p?.max_cost_per_session_usd) };
}

async function lineageRoot(db, accountId, runId) {
  const row = await db.prepare(`WITH RECURSIVE ancestry(id,parent_run_id) AS (
    SELECT id,parent_run_id FROM agentsam_agent_run WHERE account_id=? AND id=?
    UNION
    SELECT r.id,r.parent_run_id FROM agentsam_agent_run r JOIN ancestry a ON r.id=a.parent_run_id WHERE r.account_id=?
  ) SELECT id FROM ancestry WHERE parent_run_id IS NULL`).bind(accountId, runId, accountId).first();
  return row?.id || null;
}

async function ledgerTotals(db, root) {
  const row = await db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN event_type='spend.reserved' THEN CAST(json_extract(evidence_json,'$.units') AS INTEGER) END),0) AS reserved_units,
      COUNT(CASE WHEN event_type='spend.reserved' THEN 1 END) AS reservations,
      COALESCE(SUM(CASE WHEN event_type='spend.observed' THEN CAST(json_extract(evidence_json,'$.cost_units') AS INTEGER) END),0) AS observed_units,
      COUNT(CASE WHEN event_type='spend.observed' THEN 1 END) AS observations,
      COALESCE(SUM(CASE WHEN event_type='spend.observed' THEN CAST(json_extract(evidence_json,'$.input_tokens') AS INTEGER) END),0) AS input_tokens,
      COALESCE(SUM(CASE WHEN event_type='spend.observed' THEN CAST(json_extract(evidence_json,'$.output_tokens') AS INTEGER) END),0) AS output_tokens,
      COALESCE(SUM(CASE WHEN event_type='spend.observed' THEN CAST(json_extract(evidence_json,'$.cached_input_tokens') AS INTEGER) END),0) AS cached_input_tokens
    FROM agentsam_agent_run_event WHERE run_id=? AND event_type IN ('spend.reserved','spend.observed')`).bind(root).first();
  const n = (key) => Number(row?.[key] || 0);
  return { reserved_units: n('reserved_units'), reservations: n('reservations'), observed_units: n('observed_units'), observations: n('observations'),
    input_tokens: n('input_tokens'), output_tokens: n('output_tokens'), cached_input_tokens: n('cached_input_tokens') };
}

const count = (value, field) => {
  if (value == null) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`spend_observation_invalid:${field}`);
  return value;
};

/**
 * Record what a provider call actually used against its reservation. The figures are
 * client-reported: they never release or reduce the reservation (the ledger stays an upper bound),
 * but they are kept exactly, once per reservation, so reserved-vs-actual is measurable per run tree.
 */
export async function recordAcpSpend(db, accountId, runId, input, {credentialId = null} = {}) {
  const reservationId = typeof input?.reservation_id === 'string' ? input.reservation_id : '';
  if (!reservationId) throw new Error('spend_observation_invalid:reservation_id');
  const root = await lineageRoot(db, accountId, runId);
  if (!root) throw new Error('spend_run_unavailable');
  const reservation = await db.prepare(`SELECT evidence_json FROM agentsam_agent_run_event WHERE event_id=? AND run_id=? AND event_type='spend.reserved'`).bind(reservationId, root).first();
  if (!reservation) throw new Error('spend_reservation_unknown');
  const reserved = JSON.parse(reservation.evidence_json);
  if (reserved.run_id !== runId) throw new Error('spend_reservation_run_mismatch');
  if (reserved.credential_id && reserved.credential_id !== credentialId) throw new Error('spend_reservation_credential_mismatch');
  if (input.model_key !== undefined && input.model_key !== reserved.model_key) throw new Error('spend_reservation_model_mismatch');
  const costUsd = input.cost_usd == null ? null : Number(input.cost_usd);
  if (costUsd !== null && (!Number.isFinite(costUsd) || costUsd < 0)) throw new Error('spend_observation_invalid:cost_usd');
  const existing = await db.prepare(`SELECT event_id FROM agentsam_agent_run_event WHERE run_id=? AND event_type='spend.observed' AND json_extract(evidence_json,'$.reservation_id')=?`).bind(root, reservationId).first();
  if (existing) return { ok: true, recorded: false, duplicate: true, observation_id: existing.event_id, reservation_id: reservationId };
  const observation = {
    reservation_id: reservationId, run_id: runId, model_key: reserved.model_key, reserved_units: reserved.units,
    credential_id: reserved.credential_id ?? null,
    input_tokens: count(input.input_tokens, 'input_tokens'), output_tokens: count(input.output_tokens, 'output_tokens'),
    cached_input_tokens: count(input.cached_input_tokens, 'cached_input_tokens'),
    service_tier: typeof input.service_tier === 'string' ? input.service_tier.slice(0, 32) : null,
    cost_usd: costUsd, cost_units: costUsd === null ? null : costUnits(costUsd), source: 'client_reported',
  };
  const eventId = `evt_${crypto.randomUUID()}`;
  const seq = await nextEventSeq(db, root);
  const result = await db.prepare(`INSERT INTO agentsam_agent_run_event(event_id,run_id,seq,event_type,label,source_kind,source_name,evidence_json)
    SELECT ?,?,?,'spend.observed','Model spend observed','sam','acp-spend-control',?
    WHERE NOT EXISTS (SELECT 1 FROM agentsam_agent_run_event WHERE run_id=? AND event_type='spend.observed' AND json_extract(evidence_json,'$.reservation_id')=?)
    `).bind(eventId, root, seq, JSON.stringify(observation),root,reservationId).run();
  if (Number(result.meta?.changes ?? result.changes ?? 0) !== 1) {
    const winner=await db.prepare("SELECT event_id FROM agentsam_agent_run_event WHERE run_id=? AND event_type='spend.observed' AND json_extract(evidence_json,'$.reservation_id')=?").bind(root,reservationId).first();
    if (winner) return {ok:true,recorded:false,duplicate:true,observation_id:winner.event_id,reservation_id:reservationId};
    throw new Error('spend_observation_not_recorded');
  }
  return { ok: true, recorded: true, duplicate: false, observation_id: eventId, reservation_id: reservationId, observation };
}

/** Exact ledger position for a run tree: limits, reserved vs observed, tokens, per model. */
export async function getAcpSpend(db, accountId, runId) {
  const root = await lineageRoot(db, accountId, runId);
  if (!root) throw new Error('spend_run_unavailable');
  const [totals, limits] = await Promise.all([ledgerTotals(db, root), accountLimits(db, accountId)]);
  const models = await db.prepare(`SELECT json_extract(evidence_json,'$.model_key') AS model_key,
      COUNT(CASE WHEN event_type='spend.reserved' THEN 1 END) AS reservations,
      COALESCE(SUM(CASE WHEN event_type='spend.reserved' THEN CAST(json_extract(evidence_json,'$.units') AS INTEGER) END),0) AS reserved_units,
      COUNT(CASE WHEN event_type='spend.observed' THEN 1 END) AS observations,
      COALESCE(SUM(CASE WHEN event_type='spend.observed' THEN CAST(json_extract(evidence_json,'$.cost_units') AS INTEGER) END),0) AS observed_units
    FROM agentsam_agent_run_event WHERE run_id=? AND event_type IN ('spend.reserved','spend.observed')
    GROUP BY 1 ORDER BY 1`).bind(root).all();
  return { ok: true, run_id: runId, root_run_id: root, unit: 'usd_nano', limits,
    reserved: { units: totals.reserved_units, count: totals.reservations },
    observed: { units: totals.observed_units, count: totals.observations, source: 'client_reported',
      input_tokens: totals.input_tokens, output_tokens: totals.output_tokens, cached_input_tokens: totals.cached_input_tokens },
    unobserved_reservations: Math.max(0, totals.reservations - totals.observations),
    remaining_units: limits.session_limit_units == null ? null : Math.max(0, limits.session_limit_units - totals.reserved_units),
    by_model: (models.results || []).map((m) => ({ model_key: m.model_key, reservations: Number(m.reservations), reserved_units: Number(m.reserved_units),
      observations: Number(m.observations), observed_units: Number(m.observed_units) })) };
}
