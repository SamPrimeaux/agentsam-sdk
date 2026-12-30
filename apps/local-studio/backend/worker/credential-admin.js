/** Credential-management authority is distinct from account membership. */
export async function credentialAdminAccess(db, accountId, actorId) {
  if (!accountId || !actorId) return accessForRole(null);
  const row = await db.prepare(`SELECT m.role FROM account_memberships m
    JOIN accounts a ON a.id=m.account_id AND a.status='active'
    JOIN auth_users u ON u.id=m.user_id AND u.status='active'
    WHERE m.account_id=? AND m.user_id=? AND m.status='active' LIMIT 1`)
    .bind(accountId, actorId).first();
  return accessForRole(row?.role ?? null);
}

function accessForRole(role) {
  const manage = role === 'owner' || role === 'admin';
  return { role, can_view: manage, can_create: manage, can_rotate: manage,
    can_revoke: manage, can_view_usage: manage, can_issue_permanent: role === 'owner', spend_controls_supported: false,
    subject_types: manage ? ['account', 'repo', 'instance', 'connection'] : [] };
}

/** Subjects come from the same tables checked by Identity when minting. */
export async function credentialSubjects(db, accountId) {
  const queries = [
    ['repo', 'SELECT id, name AS label FROM code_repositories WHERE account_id=? AND is_active=1 ORDER BY name,id LIMIT 250'],
    ['instance', 'SELECT id, name AS label FROM terminal_instances WHERE account_id=? ORDER BY name,id LIMIT 250'],
    ['connection', `SELECT c.id,c.name AS label FROM terminal_connections c
      JOIN terminal_instances i ON i.id=c.instance_id AND i.account_id=c.account_id
      WHERE c.account_id=? ORDER BY c.name,c.id LIMIT 250`],
  ];
  const rows = await Promise.all(queries.map(async ([type, sql]) => {
    const { results } = await db.prepare(sql).bind(accountId).all();
    return (results || []).map(row => ({ type, id: row.id, label: row.label || row.id }));
  }));
  return [{type:'account', id:accountId, label:'Current account'}, ...rows.flat()];
}

/** A malformed or expired expiry must never turn into an unlimited key. */
export function credentialExpiration(body, now = Math.floor(Date.now()/1000)) {
  const mode = String(body.expiration ?? body.expires ?? '30d').trim().toLowerCase();
  const durations = {'1d':1,'1 day':1,'7d':7,'7 days':7,'30d':30,'30 days':30,
    '90d':90,'90 days':90,'1y':365,'1 year':365};
  if (Object.hasOwn(durations, mode)) return now + durations[mode]*86400;
  if (mode === 'never') return null;
  if (mode !== 'custom' || !Number.isSafeInteger(body.expires_at_unix) || body.expires_at_unix <= now)
    throw new Error('credential_expiration_invalid');
  return body.expires_at_unix;
}

/** Existing ACP journal is the authority. No unattributed event is assigned to a
 * credential and no absence of measurements is represented as zero cost. */
export async function credentialUsage(db, accountId, credentials, now = new Date()) {
  const start = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)/1000);
  const end = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()+1, 1)/1000);
  const {results} = await db.prepare(`SELECT json_extract(e.evidence_json,'$.credential_id') AS credential_id,
    COUNT(CASE WHEN e.event_type='spend.reserved' THEN 1 END) AS reservations,
    SUM(CASE WHEN e.event_type='spend.reserved' THEN json_extract(e.evidence_json,'$.units') END) AS reserved_units,
    COUNT(CASE WHEN e.event_type='spend.observed' THEN 1 END) AS observations,
    SUM(CASE WHEN e.event_type='spend.observed' THEN json_extract(e.evidence_json,'$.cost_units') END) AS observed_units
    FROM agentsam_agent_run_event e JOIN agentsam_agent_run r ON r.id=e.run_id
    WHERE r.account_id=? AND e.created_at_unix>=? AND e.created_at_unix<?
      AND e.event_type IN ('spend.reserved','spend.observed')
      AND json_extract(e.evidence_json,'$.credential_id') IS NOT NULL
    GROUP BY 1`).bind(accountId,start,end).all();
  const byId = new Map((results || []).map(row => [row.credential_id,row]));
  return credentials.map(credential => {
    const row=byId.get(credential.id);
    return {...credential, monthly_spend_usd:null,
      usage: {status:row ? 'partial' : 'unavailable', source:'acp_client_reported',
        period_start_unix:start, period_end_unix:end,
        reservations:row?.reservations ?? null, reserved_units:row?.reserved_units ?? null,
        observations:row?.observations ?? null, observed_units:row?.observed_units ?? null,
        reason:'Credential-attributed ACP observations are not settled account billing.'}};
  });
}
