// Hosted ACP delegation is authorized by the existing account policy. The
// profile, prompt and caller-provided spawn metadata are not authority.
import { evaluateAccountToolPolicy } from './account-policy.js';

const reject = (code, status = 403) => Object.assign(new Error(code), { code, status });

export async function authorizeAcpDelegation(db, accountId, parentId, input = {}) {
  const policy = await db.prepare('SELECT * FROM agentsam_account_policy WHERE account_id=?').bind(accountId).first();
  if (!policy) throw reject('account_policy_unavailable');
  if (policy.subagents_enabled !== 1) throw reject('subagent_spawn_disabled');
  // The existing ACP executor is a fan-out queue, not a serial delegation
  // scheduler. Do not promise serialization when parallel execution is off.
  if (policy.parallel_execution_enabled !== 1) throw reject('fanout_execution_disabled');
  const decision = evaluateAccountToolPolicy(policy, { risk_level: 'medium' });
  if (!decision.allowed) throw reject(decision.reason);

  const seen = new Set();
  let id = parentId;
  let depth = 0;
  while (id) {
    if (seen.has(id)) throw reject('spawn_parent_cycle', 409);
    seen.add(id);
    const row = await db.prepare('SELECT id,parent_run_id,status,cancel_requested FROM agentsam_agent_run WHERE id=? AND account_id=?').bind(id, accountId).first();
    if (!row) throw reject('parent_run_not_found', 404);
    if (row.cancel_requested || ['completed', 'failed', 'cancelled', 'timed_out'].includes(row.status)) {
      throw reject('parent_run_terminal', 409);
    }
    depth++;
    if (!Number.isInteger(policy.max_spawn_depth) || depth > policy.max_spawn_depth) throw reject('spawn_depth_exceeded');
    id = row.parent_run_id;
  }
  // ACP currently records cost caps but the remote CLI adapter does not
  // enforce them. Refuse capped delegated execution rather than risk overspend.
  if (policy.max_cost_per_session_usd != null || policy.max_cost_per_call_usd != null ||
      input.cost_cap_usd != null || input.costCapUsd != null) {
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
