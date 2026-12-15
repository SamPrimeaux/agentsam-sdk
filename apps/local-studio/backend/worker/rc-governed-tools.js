/**
 * Governance for the hosted AgentSam Remote Control tools, layered on the shared terminal binding
 * (terminal-tool-authorization.js) that rc.terminal.run already uses.
 *
 *  - terminalGate: persisted human approval for a terminal run. The registered terminal tool,
 *    capabilities, account policy and ledger receipt come from the shared binding and executor;
 *    this only adds the approval queue and the single-use claim.
 *  - fsOp: rc.fs.* resolved through the registry (agentsam.rc.fs.*), authorized by the same shared
 *    rule, approved when the registry row requires it, and executed through executeAgentSamTool so
 *    the tool-call ledger records it.
 *
 * Approval is a real, persisted decision (agentsam_approval_queue). A synchronous MCP call cannot
 * wait for a human, so the first call files a pending approval and returns `approval_required`
 * with its id; after a human approves it, the identical call executes once. Each approval is
 * claimed atomically so it can never authorize a second execution.
 */
import { createHash, randomUUID } from 'node:crypto';
import { executeAgentSamTool } from '../../../../src/plugins/runtime.js';
import { RC_PLUGIN_KEY, RC_SOURCE_CLIENT } from './rc-identity.js';
import { requestAgentApproval } from '../../../../src/acp/dependencies.js';

const APPROVAL_TTL_S = 900;

const sha = (v) => createHash('sha256').update(String(v)).digest('hex');
const fail = (code, details = {}) => ({ isError: true, content: [{ type: 'text', text: code }], structuredContent: { error: code, ...details } });
const ok = (structured) => ({ content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }], structuredContent: structured });

/**
 * Default dependencies, bound to the hosted environment. Every one is replaceable in tests.
 * The host injects the pieces it already owns so there is one definition of each:
 *   authorize     (db, accountId, tool) => required capability keys; throws a coded error when denied
 *   invoke        (env, accountId, { operation, lane, connection_id, input }) => machine operation result
 */
export function hostedGovernorDeps(env, { authorize, invoke }) {
  if (typeof authorize !== 'function' || typeof invoke !== 'function') throw new Error('rc_governor_host_bindings_required');
  const db = env.DB;
  return {
    db,
    now: () => Math.floor(Date.now() / 1000),
    async loadFsTool(mcpName) {
      return await db.prepare(`SELECT * FROM agentsam_tools WHERE plugin_key = ? AND is_active = 1 AND COALESCE(is_degraded,0) = 0 AND json_extract(handler_config, '$.mcp_name') = ? LIMIT 1`)
        .bind(RC_PLUGIN_KEY, mcpName).first() || null;
    },
    authorize: (accountId, tool) => authorize(db, accountId, tool),
    async approvalStatus(id, accountId) {
      return db.prepare('SELECT status, terminal_job_id, expires_at FROM agentsam_approval_queue WHERE id = ? AND account_id = ?').bind(id, accountId).first();
    },
    requestApproval: (input) => requestAgentApproval(db, input),
    /** Single-use claim: only one caller can move an approved, unclaimed row to claimed. */
    async claimApproval(id, accountId, claim) {
      const r = await db.prepare(`UPDATE agentsam_approval_queue SET terminal_job_id = ? WHERE id = ? AND account_id = ? AND status = 'approved' AND terminal_job_id IS NULL`).bind(claim, id, accountId).run();
      return Number(r?.meta?.changes || 0) === 1;
    },
    execute: executeAgentSamTool,
    invoke: (accountId, input) => invoke(env, accountId, input),
  };
}

/**
 * @param runtime  Runtime Protocol client (only list is used here).
 * @param deps     hostedGovernorDeps(env) or a test double.
 */
export function createRcGovernor({ runtime, deps }) {
  const needsApproval = (tool) => Number(tool.requires_approval) === 1 || Number(tool.requires_confirmation) === 1;

  /** { claim } when no approval is needed or an approved row was claimed; { error } otherwise. */
  async function gate({ accountId, tool, fingerprint, summary, sanitized, risk }) {
    if (!needsApproval(tool)) return { claim: null };
    const now = deps.now();
    const bucket = Math.floor(now / APPROVAL_TTL_S);
    const approvalId = (window) => `appr_rc_${sha(`${accountId}|${tool.tool_key}|${fingerprint}|${window}`).slice(0, 32)}`;
    let id = approvalId(bucket);
    let existing = await deps.approvalStatus(id, accountId);
    // A request made just before a 15-minute boundary remains valid after it.
    // Reuse the immediately previous bucket while its persisted expiry is live.
    if (!existing) {
      const previousId = approvalId(bucket - 1);
      const previous = await deps.approvalStatus(previousId, accountId);
      if (previous && previous.status !== 'expired' && (previous.expires_at == null || Number(previous.expires_at) > now)) {
        id = previousId;
        existing = previous;
      }
    }
    if (!existing) {
      await deps.requestApproval({
        id, account_id: accountId, tool_call_id: `rc:${id}`, tool_key: tool.tool_key, tool_id: tool.id,
        approval_type: 'terminal', risk_level: risk || tool.risk_level || 'high', action_summary: summary,
        sanitized_input: { ...sanitized, request_sha256: sha(fingerprint) }, expires_at: now + APPROVAL_TTL_S,
      });
      return { error: fail('approval_required', { approval_id: id, expires_in_s: APPROVAL_TTL_S }) };
    }
    if (existing.status === 'denied') return { error: fail('approval_denied', { approval_id: id }) };
    if (existing.status === 'expired' || (existing.expires_at != null && Number(existing.expires_at) <= now)) return { error: fail('approval_expired', { approval_id: id }) };
    if (existing.status === 'pending') return { error: fail('approval_required', { approval_id: id, pending: true }) };
    if (existing.status !== 'approved') return { error: fail('approval_invalid_state', { approval_id: id }) };
    const claim = `claim:${randomUUID()}`;
    if (!(await deps.claimApproval(id, accountId, claim))) return { error: fail('approval_already_used', { approval_id: id }) };
    return { claim, approval_id: id };
  }

  /** Approval for one exact terminal request (connection, cwd, command) on an already-resolved tool. */
  async function terminalGate({ principal, tool, connection, command, cwd, timeout_ms }) {
    const accountId = principal?.account_id;
    if (!accountId) return { error: fail('account_required') };
    const lane = connection.lane || 'unknown';
    const runtimeAdapter = connection.runtime_adapter || connection.runtimeAdapter || 'unknown';
    return gate({
      accountId, tool,
      fingerprint: `${connection.id}|${lane}|${runtimeAdapter}|${cwd}|${timeout_ms ?? ''}|${command}`,
      risk: 'high',
      summary: `Run on ${connection.name || connection.id} (${lane}/${runtimeAdapter}) in ${cwd}: ${String(command).slice(0, 300)}`,
      sanitized: { connection_id: connection.id, lane, runtime_adapter: runtimeAdapter, cwd, timeout_ms: timeout_ms ?? null, command: String(command).slice(0, 4000) },
    });
  }

  async function fsOp({ principal, mcpName, operation, connection_id, input, summary }) {
    const accountId = principal?.account_id;
    if (!accountId) return fail('account_required');
    try {
      const rows = await runtime.list({ accountId });
      const target = rows.find((c) => c.id === connection_id);
      if (!target) return fail('runtime_connection_not_found', { connection_id });
      if (!target.lane) return fail('runtime_lane_unresolved', { connection_id });
      const tool = await deps.loadFsTool(mcpName);
      if (!tool) return fail('tool_not_registered', { mcp_name: mcpName });
      await deps.authorize(accountId, tool);
      const lane = target.lane || 'unknown';
      const runtimeAdapter = target.runtime_adapter || target.runtimeAdapter || 'unknown';
      const g = await gate({
        accountId, tool,
        fingerprint: `${connection_id}|${lane}|${runtimeAdapter}|${mcpName}|${operation}|${JSON.stringify(input)}`,
        summary: summary || `${operation} on ${target.name || connection_id} (${lane}/${runtimeAdapter}): ${input.path || ''}`,
        sanitized: { connection_id, lane, runtime_adapter: runtimeAdapter, mcp_name: mcpName, operation, path: input.path, new_path: input.new_path, overwrite: input.overwrite },
      });
      if (g.error) return g.error;
      const result = await deps.execute({
        tool, args: { connection_id, operation, input }, db: deps.db, accountId,
        context: { accountId, sourceClient: RC_SOURCE_CLIENT, clientId: principal.client_id || null, idempotencyKey: g.claim || undefined },
        authorizeTool: () => true, requireApproval: () => true,
        resolveDispatcher: () => async () => deps.invoke(accountId, { operation, lane: target.lane, connection_id, input }),
      });
      const { account_id: _account, ...safe } = result || {};
      return ok({ connection_id, ...safe });
    } catch (e) {
      return fail(e?.code || 'runtime_execute_failed', { connection_id, message: String(e?.message || e).slice(0, 300) });
    }
  }

  return Object.freeze({ terminalGate, fsOp });
}
