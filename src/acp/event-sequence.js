export async function nextEventSeq(database, runId) {
  const row = await database.prepare(`
    UPDATE agentsam_agent_run
    SET event_seq = MAX(
      event_seq,
      COALESCE((
        SELECT MAX(seq)
        FROM agentsam_agent_run_event
        WHERE run_id = ?
      ), -1)
    ) + 1
    WHERE id = ?
    RETURNING event_seq
  `).bind(runId, runId).first();
  if (!row) throw new Error(`agent_run_not_found:${runId}`);
  return Number(row.event_seq);
}
