// Hosted ACP delegation is authorized by the existing account policy. The
// profile, prompt and caller-provided spawn metadata are not authority.
import { evaluateAccountToolPolicy } from './account-policy.js';
import { AGENT_RUN_TERMINAL_STATUSES } from '@inneranimalmedia/agentsam-identity/core/service-api-key';

const reject = (code, status = 403) => Object.assign(new Error(code), { code, status });

/**
 * A run is a valid anchor for further authority only while it and every ancestor
 * belong to the account, none is cancelled or finished, there is no cycle and the
 * chain is within the account's spawn depth. Shared by spawn authorization and by
 * credentials issued for a run, so there is one definition of "an active run".
 */
export async function assertAcpRunLineage(db, policy, accountId, runId) {
  const seen = new Set();
  let id = runId;
  let depth = 0;
  while (id) {
    if (seen.has(id)) throw reject('spawn_parent_cycle', 409);
    seen.add(id);
    const row = await db.prepare('SELECT id,parent_run_id,status,cancel_requested FROM agentsam_agent_run WHERE id=? AND account_id=?').bind(id, accountId).first();
    if (!row) throw reject('parent_run_not_found', 404);
    if (row.cancel_requested || AGENT_RUN_TERMINAL_STATUSES.includes(row.status)) {
      throw reject('parent_run_terminal', 409);
    }
    depth++;
    if (!Number.isInteger(policy.max_spawn_depth) || depth > policy.max_spawn_depth) throw reject('spawn_depth_exceeded');
    id = row.parent_run_id;
  }
  return { depth };
}

export async function authorizeAcpDelegation(db, accountId, parentId, input = {}) {
  const policy = await db.prepare('SELECT * FROM agentsam_account_policy WHERE account_id=?').bind(accountId).first();
  if (!policy) throw reject('account_policy_unavailable');
  if (policy.subagents_enabled !== 1) throw reject('subagent_spawn_disabled');
  // The existing ACP executor is a fan-out queue, not a serial delegation
  // scheduler. Do not promise serialization when parallel execution is off.
  if (policy.parallel_execution_enabled !== 1) throw reject('fanout_execution_disabled');
  const decision = evaluateAccountToolPolicy(policy, { risk_level: 'medium' });
  if (!decision.allowed) throw reject(decision.reason);

  const { depth } = await assertAcpRunLineage(db, policy, accountId, parentId);
  // Account caps are reserved atomically against the shared root journal by
  // the spend-control protocol. Spawn-job-specific suballocation remains
  // fail-closed until it has its own shared admission semantics.
  if (input.cost_cap_usd != null || input.costCapUsd != null) {
    throw reject('delegation_cost_enforcement_unavailable', 409);
  }
  return { requires_approval: decision.needsApproval, depth };
}

export async function prepareAcpChildDispatches(result, prepareDispatch) {
  if (!result) return result;
  const ids = [...new Set(result.child_run_ids?.length ? result.child_run_ids : [result.run_id || result.child_run_id].filter(Boolean))];
  if (!ids.length) return result;
  const dispatches = await Promise.all(ids.map(async run_id => {
    try { return {run_id, ...await prepareDispatch(run_id)}; }
    catch (error) { return {run_id, status:'blocked', error:error?.code || 'acp_dispatch_unavailable'}; }
  }));
  return {...result, dispatches, ...(dispatches.length === 1 ? {dispatch:dispatches[0]} : {})};
}
