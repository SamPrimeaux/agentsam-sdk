// Host policy for native workspace reads. Plugin installation and OAuth consent
// authorize capabilities; this layer enforces account-wide restrictions plus the
// registered device/workspace boundary. It does not ask for per-tool grants.
const READ_TOOLS = Object.freeze({
  'workspace.read': 'fs_read_file',
  'workspace.stat': 'agentsam_filesystem_stat_many',
  'workspace.list': 'agentsam_filesystem_walk',
});
const deny = reason => ({ allowed: false, reason });
const riskRank = { low: 0, medium: 1, high: 2, critical: 3 };
const normalizeRisk = value => String(value ?? '').trim().toLowerCase() === 'moderate'
  ? 'medium' : String(value ?? '').trim().toLowerCase();

function approvalModeAllowsAutomatic(policy) {
  const mode = String(policy?.approval_mode || 'auto').trim().toLowerCase();
  if (mode === 'auto') return true;
  if (mode === 'ask') return false;
  if (mode !== 'custom') return false;
  try {
    const rules = JSON.parse(policy?.rules_json || '{}');
    return rules?.approval?.mode === 'auto' || rules?.execution?.approval_mode === 'auto';
  } catch {
    return false;
  }
}

export function createAccountWorkspacePolicy({ db, accountId, workspaceId, connectionId }) {
  if (!db?.prepare || !accountId || !workspaceId || !connectionId) {
    throw new Error('mcp_account_workspace_context_required');
  }
  return async ({ principal, operation }) => {
    const toolKey = READ_TOOLS[operation];
    if (!toolKey || principal?.kind === 'public' || principal?.account_id !== accountId) {
      return deny('mcp_account_scope_denied');
    }
    try {
      const [account, connection, blocked, accountPolicy, tools, workspace] = await Promise.all([
        db.prepare("SELECT id FROM accounts WHERE id=? AND status='active'").bind(accountId).first(),
        db.prepare("SELECT c.id,c.instance_id FROM terminal_connections c JOIN terminal_instances i ON i.id=c.instance_id AND i.account_id=c.account_id WHERE c.id=? AND c.account_id=? AND c.is_active=1 AND i.provider='local'").bind(connectionId, accountId).first(),
        db.prepare("SELECT workspace_id FROM agentsam_workspace_blocklist WHERE workspace_id=? AND owner_user_id=?").bind(workspaceId, accountId).first(),
        db.prepare("SELECT mcp_enabled,max_tool_risk,approval_mode,rules_json FROM agentsam_account_policy WHERE account_id=?").bind(accountId).first(),
        db.prepare("SELECT t.id,p.risk_level AS policy_risk FROM agentsam_tools t LEFT JOIN agentsam_tool_policy p ON p.tool_id=t.id WHERE t.tool_key=? AND t.is_active=1 AND (t.account_id IS NULL OR t.account_id=?)").bind(toolKey, accountId).all(),
        db.prepare("SELECT w.id,w.root_path FROM agentsam_workspace w JOIN workspace_members m ON m.workspace_id=w.id AND m.tenant_id=w.tenant_id WHERE w.id=? AND m.user_id=? AND m.is_active=1 LIMIT 1").bind(workspaceId, accountId).first(),
      ]);
      if (!account || !connection || blocked || !workspace?.root_path) {
        return deny('mcp_workspace_context_denied');
      }
      if (!accountPolicy || Number(accountPolicy.mcp_enabled) === 0) {
        return deny('mcp_account_policy_denied');
      }
      if (!approvalModeAllowsAutomatic(accountPolicy)) {
        return deny('mcp_account_approval_required');
      }
      const registered = tools.results || [];
      if (registered.length !== 1) return deny('mcp_tool_unavailable');

      const ceiling = normalizeRisk(accountPolicy.max_tool_risk || 'high');
      const risk = normalizeRisk(registered[0].policy_risk);
      if (!Object.hasOwn(riskRank, ceiling) || !Object.hasOwn(riskRank, risk) || riskRank[risk] > riskRank[ceiling]) {
        return deny('mcp_risk_denied');
      }
      return { allowed: true, root: workspace.root_path, instanceId: connection.instance_id };
    } catch {
      return deny('mcp_policy_unavailable');
    }
  };
}

/** The paired device remains a runtime boundary; it is not a per-tool approval. */
export function createAccountWorkspaceAuthorizer({ db, accountId, workspaceId, connectionId, resolveDeviceGrant }) {
  if (typeof resolveDeviceGrant !== 'function') throw new Error('mcp_workspace_authority_required');
  const policy = createAccountWorkspacePolicy({ db, accountId, workspaceId, connectionId });
  return async request => {
    const decision = await policy(request);
    if (!decision.allowed) return decision;
    try {
      const grant = await resolveDeviceGrant({
        accountId, workspaceId, connectionId, operation: request.operation, input: request.input,
      });
      if (grant?.allowed !== true || grant.accountId !== accountId || grant.workspaceId !== workspaceId
        || grant.connectionId !== connectionId || grant.root !== decision.root) {
        return deny('mcp_device_grant_required');
      }
      return { allowed: true, root: grant.root };
    } catch {
      return deny('mcp_device_grant_required');
    }
  };
}
