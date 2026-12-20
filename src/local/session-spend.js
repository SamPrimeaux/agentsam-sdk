// Atomic admission across concurrent CLI processes resuming the same session.
// A failed/ambiguous request keeps its reservation, including across restarts.
export function reserveSessionSpend(db, sessionId, projectRoot, { delta, limit = Infinity, reserve = false }) {
  if (!Number.isSafeInteger(delta) || (reserve && delta < 0)) throw new Error('invalid_spend_reservation');
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('SELECT state_json FROM agentsam_project_sessions WHERE id=? AND project_root=?').get(sessionId, projectRoot);
    if (!row) throw new Error('spend_session_unavailable');
    const state = JSON.parse(row.state_json);
    const committed = Number(state.spend_committed_units || 0);
    const historical = Math.ceil(Number(state.total_cost_usd || 0) * 1e9);
    if (!Number.isSafeInteger(committed) || !Number.isSafeInteger(historical) || committed < 0 || historical < 0) throw new Error('spend_session_ledger_invalid');
    const next = (reserve ? Math.max(committed, historical) : committed) + delta;
    if (!Number.isSafeInteger(next) || next < 0 || (reserve && next > limit)) throw new Error('spend_session_limit_exceeded');
    db.prepare("UPDATE agentsam_project_sessions SET state_json=json_set(state_json,'$.spend_committed_units',?) WHERE id=?").run(next, sessionId);
    db.exec('COMMIT');
    return next;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
