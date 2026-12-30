// Account policy is the single account-wide execution policy. Plugin OAuth grants
// authorize delegated capabilities; this evaluator only applies account restrictions.
const RANK = { low: 0, medium: 1, high: 2, critical: 3 };
const REMOTE = new Set(['remote_jsonrpc', 'iam_mcp_catalog', 'http_rest', 'http_graphql', 'webhook']);
const normalizeRisk = value => String(value ?? '').trim().toLowerCase() === 'moderate'
  ? 'medium' : String(value ?? '').trim().toLowerCase();

export function routineRead(tool) {
  return tool?.connector_access_class === 'read'
    && normalizeRisk(tool?.risk_level) === 'low';
}

export async function accountPolicyFor(db, accountId) {
  if (!db?.prepare || !accountId) throw new Error('account_policy_context_required');
  // Reads on every discovery/run should not acquire D1's writer lock.
  // Seed only a missing record; the conflict guard handles concurrent first use.
  const read = () => db.prepare('SELECT * FROM agentsam_account_policy WHERE account_id=?').bind(accountId).first();
  const existing = await read();
  if (existing) return existing;
  // A new account starts with OAuth-granted tools available automatically.
  // Existing explicit Ask/Custom preferences remain untouched.
  const seed = db.prepare("INSERT INTO agentsam_account_policy(account_id,approval_mode) VALUES (?,'auto') ON CONFLICT(account_id) DO NOTHING").bind(accountId);
  if (typeof seed.run === 'function') await seed.run();
  return read();
}

export function evaluateAccountToolPolicy(policy, tool, {delegatedMachineOperation=false} = {}) {
  if (!policy) return { allowed: false, needsApproval: false, reason: 'account_policy_unavailable' };

  const mcp = tool?.is_mcp_surface === true
    || tool?.plugin_kind === 'mcp'
    || ['remote_jsonrpc', 'iam_mcp_catalog'].includes(tool?.plugin_transport)
    || tool?.dispatch_target === 'mcp';
  const terminal = tool?.handler_type === 'terminal'
    || tool?.domain === 'terminal'
    || tool?.capability_key === 'terminal.execute'
    || String(tool?.tool_key || '').startsWith('agentsam_terminal_')
    || tool?.handler_key === 'terminal.execute';

  if (terminal && Number(policy.terminal_enabled) === 0) {
    return { allowed: false, needsApproval: false, reason: 'terminal_disabled' };
  }
  if (mcp && Number(policy.mcp_enabled) === 0) {
    return { allowed: false, needsApproval: false, reason: 'mcp_disabled' };
  }
  if (REMOTE.has(tool?.plugin_transport) && Number(policy.network_enabled) === 0) {
    return { allowed: false, needsApproval: false, reason: 'network_disabled' };
  }

  const pluginAuthorized = Boolean(String(tool?.plugin_key || '').trim());
  const risk = normalizeRisk(tool?.risk_level);
  const ceiling = normalizeRisk(policy.max_tool_risk || 'high');
  // Risk level is descriptive metadata for authorized plugin tools; the
  // legacy ceiling must not hard-deny plugin writes the user authorized.
  if (!pluginAuthorized && (!Object.hasOwn(RANK, risk) || !Object.hasOwn(RANK, ceiling) || RANK[risk] > RANK[ceiling])) {
    return { allowed: false, needsApproval: false, reason: 'risk_ceiling_exceeded' };
  }

  const mode = String(policy.approval_mode || 'auto').trim().toLowerCase();
  if (!['ask', 'auto', 'custom'].includes(mode)) {
    return { allowed: false, needsApproval: false, reason: 'approval_mode_invalid' };
  }
  let customRequiresApproval = true;
  if (mode === 'custom') {
    try {
      const rules = JSON.parse(policy.rules_json || '{}');
      customRequiresApproval = rules?.approval?.mode !== 'auto'
        && rules?.execution?.approval_mode !== 'auto';
    } catch {
      customRequiresApproval = true;
    }
  }

  // OAuth grants establish access; the account's execution mode determines
  // whether an authorized action requires review. A generic high/write label
  // (including terminal.execute) is not a second per-call permission gate.
  // Critical, unknown-risk and explicitly confirmation-required actions remain
  // reviewable. Legacy requires_approval flags must not override Auto.
  const modeApproval = mode === 'ask' || (mode === 'custom' && customRequiresApproval);
  const mandatoryReview = risk === 'critical' || !Object.hasOwn(RANK, risk)
    || Number(tool?.requires_confirmation) === 1;
  return {
    allowed: true,
    needsApproval: pluginAuthorized
      ? !delegatedMachineOperation && (mandatoryReview || (!routineRead(tool) && modeApproval))
      : modeApproval,
    reason: null,
  };
}

