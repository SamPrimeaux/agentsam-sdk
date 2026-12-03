const roles = new Set(['owner', 'admin', 'editor', 'member', 'viewer']);
const operators = new Set(['owner', 'admin', 'editor', 'member']);
export const canManageWorkflowGrants = role => role === 'owner' || role === 'admin';
export const canEditWorkflow = role => canManageWorkflowGrants(role) || role === 'editor';
export const canRunWorkflow = role => operators.has(role);
export const WORKFLOW_ACCOUNT_HEADER = 'x-agentsam-account';

const MEMBERSHIP = `FROM account_memberships m
  JOIN accounts a ON a.id=m.account_id AND a.status='active'
  JOIN auth_users u ON u.id=m.user_id AND u.status='active'
  WHERE m.user_id=? AND m.status='active'`;
const SELECT = 'SELECT a.id AS accountId, a.display_name AS label, a.type AS accountType, m.role, u.default_account_id AS preferred ';

export async function workflowMembership(db, actorId, accountId) {
  if (!actorId || !accountId) return null;
  const row = await db.prepare(SELECT + MEMBERSHIP + ' AND m.account_id=?').bind(actorId, accountId).first();
  return row && roles.has(row.role) ? row : null;
}

export async function workflowScope(db, actorId, requested) {
  if (!actorId) return { status: 401, error: 'Sign in to open workflows.' };
  const rows = (await db.prepare(SELECT + MEMBERSHIP + ' ORDER BY coalesce(a.display_name,a.id),a.id').bind(actorId).all()).results || [];
  const active = rows.filter(row => roles.has(row.role));
  const accounts = active.map(row => ({
    id: row.accountId, label: row.label || row.accountId, role: row.role,
    canEdit: canEditWorkflow(row.role), canRun: canRunWorkflow(row.role), canManageGrants: canManageWorkflowGrants(row.role),
  }));
  if (!accounts.length) return { status: 403, error: 'No active workflow account membership.' };
  const account = requested !== null && requested !== undefined
    ? active.find(row => row.accountId === requested)
    : active.find(row => row.accountId === row.preferred) ?? (active.length === 1 ? active[0] : null);
  if (!account && requested != null) return { status: 403, error: 'This account is not available to the signed-in member.' };
  return { account, actorId, accounts };
}
