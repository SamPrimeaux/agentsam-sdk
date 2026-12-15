/**
 * Governed execution for the hosted AgentSam Remote Control tools.
 *
 * rc.terminal.run and rc.fs.* previously called the Runtime Protocol client directly, so nothing
 * was approved, no terminal_jobs row existed and the tool-call ledger saw nothing. This governor
 * routes them through the same path ACP uses:
 *
 *   registry tool -> required capabilities active -> account policy/grants -> approval queue
 *   -> executeAgentSamTool (ledger receipt) -> terminal.execute handler (terminal_jobs + output)
 *
 * Approval is a real, persisted human decision (agentsam_approval_queue). A synchronous MCP call
 * cannot wait for a human, so the first call files a pending approval and returns
 * `approval_required` with its id; after a human approves it, the identical call executes once.
 * Each approval is claimed atomically so it can never authorize a second execution.
 *
 * There is no fallback: the connection must be named, must belong to the account, and runs only on
 * its own adapter. cwd is required and is passed through to the agent daemon unchanged.
 */
import { createHash, randomUUID } from 'node:crypto';
import { executeAgentSamTool } from '@inneranimalmedia/agentsam-sdk/plugins';
import { requestAgentApproval } from '../../../../src/acp/dependencies.js';
import { accountPolicyFor, evaluateAccountToolPolicy, getAccountToolGrants } from './account-policy.js';
import { createTerminalRuntimeHandlers, invokeRuntimeOperation } from './terminal-runtime-host.js';
import { boundedTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';

// terminal-runtime-host applies its remote-control target restrictions for this source client.
export const RC_SOURCE_CLIENT = 'agentsamrc-mcp';
export const RC_PLUGIN_KEY = 'agentsam-rc';
const APPROVAL_TTL_S = 900;

const sha = (v) => createHash('sha256').update(String(v)).digest('hex');
const fail = (code, details = {}) => ({ isError: true, content: [{ type: 'text', text: code }], structuredContent: { error: code, ...details } });
const ok = (structured) => ({ content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }], structuredContent: structured });

/** Default dependencies, bound to the hosted environment. Every one is replaceable in tests. */
export function hostedGovernorDeps(env) {
  const db = env.DB;
  return {
    db,
    now: () => Math.floor(Date.now() / 1000),
    async loadTool({ kind, lane, mcpName }) {
      const row = kind === 'terminal'
        ? await db.prepare(`SELECT * FROM agentsam_tools WHERE tool_key = ? AND handler_key = 'terminal.execute' AND is_active = 1 AND COALESCE(is_degraded,0) = 0 LIMIT 1`)
          .bind(`agentsam_terminal_${lane}`).first()
        : await db.prepare(`SELECT * FROM agentsam_tools WHERE plugin_key = ? AND is_active = 1 AND COALESCE(is_degraded,0) = 0 AND json_extract(handler_config, '$.mcp_name') = ? LIMIT 1`)
          .bind(RC_PLUGIN_KEY, mcpName).first();
      return row || null;
    },
    async requiredCapabilities(tool) {
      const r = await db.prepare(`SELECT c.capability_key, c.is_active FROM agentsam_tool_capabilities m JOIN agentsam_capabilities c ON c.capability_key = m.capability_key WHERE m.tool_id = ? AND m.requirement_type = 'required'`).bind(tool.id).all();
      return r.results || [];
    },
    async policyDecision(accountId, tool) {
      const grants = await getAccountToolGrants(db, accountId, tool.tool_key);
      if (grants.some((g) => g.agent_id || g.max_calls_per_day != null || g.risk_level_override)) return { allowed: false, reason: 'scoped_tool_grant_requires_executor_support' };
      return evaluateAccountToolPolicy(await accountPolicyFor(db, accountId), tool, grants);
    },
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
    terminalHandlers: (accountId) => createTerminalRuntimeHandlers(env, { accountId, sourceClient: RC_SOURCE_CLIENT }),
    invoke: (accountId, input) => invokeRuntimeOperation(env, accountId, input),
  };
}

/**
 * @param runtime  Runtime Protocol client (list only is used here; execution is governed).
 * @param deps     hostedGovernorDeps(env) or a test double.
 */
export function createRcGovernor({ runtime, deps }) {
  async function resolveConnection(accountId, connectionId) {
    const rows = await runtime.list({ accountId });
    const target = rows.find((c) => c.id === connectionId);
    if (!target) return { error: fail('runtime_connection_not_found', { connection_id: connectionId }) };
    if (!target.lane) return { error: fail('runtime_lane_unresolved', { connection_id: connectionId }) };
    return { target };
  }

  async function authorize({ accountId, tool, kind, lane, mcpName }) {
    if (!tool) return fail('tool_not_registered', { kind, lane: lane || null, mcp_name: mcpName || null });
    const caps = await deps.requiredCapabilities(tool);
    if (!caps.length || caps.some((c) => Number(c.is_active) !== 1)) return fail('capability_unavailable', { tool_key: tool.tool_key });
    const decision = await deps.policyDecision(accountId, tool);
    if (!decision?.allowed) return fail('policy_denied', { tool_key: tool.tool_key, reason: decision?.reason || null });
    return null;
  }

  /** Returns null when an approved, unclaimed approval was claimed for this exact request. */
  async function gate({ accountId, tool, fingerprint, summary, sanitized, risk }) {
    if (!(Number(tool.requires_approval) === 1 || Number(tool.requires_confirmation) === 1)) return { claim: null };
    const now = deps.now();
    const id = `appr_rc_${sha(`${accountId}|${tool.tool_key}|${fingerprint}|${Math.floor(now / APPROVAL_TTL_S)}`).slice(0, 32)}`;
    const existing = await deps.approvalStatus(id, accountId);
    if (!existing) {
      await deps.requestApproval({
        id, account_id: accountId, tool_call_id: `rc:${id}`, tool_key: tool.tool_key, tool_id: tool.id,
        approval_type: 'terminal', risk_level: risk || tool.risk_level || 'high', action_summary: summary,
        sanitized_input: { ...sanitized, request_sha256: sha(fingerprint) }, expires_at: now + APPROVAL_TTL_S,
      });
      return { error: fail('approval_required', { approval_id: id, expires_in_s: APPROVAL_TTL_S }) };
    }
    if (existing.status === 'denied') return { error: fail('approval_denied', { approval_id: id }) };
    if (existing.status === 'expired' || (existing.expires_at && Number(existing.expires_at) <= now)) return { error: fail('approval_expired', { approval_id: id }) };
    if (existing.status === 'pending') return { error: fail('approval_required', { approval_id: id, pending: true }) };
    if (existing.status !== 'approved') return { error: fail('approval_invalid_state', { approval_id: id }) };
    const claim = `claim:${randomUUID()}`;
    if (!(await deps.claimApproval(id, accountId, claim))) return { error: fail('approval_already_used', { approval_id: id }) };
    return { claim, approval_id: id };
  }

  const mapError = (e, extra) => fail(e?.code || 'runtime_execute_failed', { ...extra, message: String(e?.message || e).slice(0, 300) });

  async function terminalRun({ principal, connection_id, command, cwd, timeout_ms }) {
    const accountId = principal?.account_id;
    if (!accountId) return fail('account_required');
    if (!String(cwd || '').trim()) return fail('cwd_required', { hint: 'Pass an absolute cwd; the daemon is not given a default directory.' });
    try {
      const { target, error } = await resolveConnection(accountId, connection_id);
      if (error) return error;
      const tool = await deps.loadTool({ kind: 'terminal', lane: target.lane });
      const denied = await authorize({ accountId, tool, kind: 'terminal', lane: target.lane });
      if (denied) return denied;
      const timeout = boundedTimeoutMs(timeout_ms);
      const g = await gate({
        accountId, tool, fingerprint: `${connection_id}|${cwd}|${command}`, risk: 'high',
        summary: `Run on ${target.name || connection_id} in ${cwd}: ${String(command).slice(0, 300)}`,
        sanitized: { connection_id, cwd, command: String(command).slice(0, 4000) },
      });
      if (g.error) return g.error;
      const handlers = deps.terminalHandlers(accountId);
      const result = await deps.execute({
        tool, args: { command, cwd, connection_id, timeout_ms: timeout }, db: deps.db, accountId,
        context: { accountId, sourceClient: RC_SOURCE_CLIENT, clientId: principal.client_id || null, idempotencyKey: g.claim || undefined },
        authorizeTool: () => true, requireApproval: () => true, resolveDispatcher: () => handlers['terminal.execute'],
      });
      return ok({
        job_id: result.job_id, connection_id: result.connection_id, runtime_adapter: result.runtime_adapter,
        exit_code: result.exit_code, timed_out: result.timed_out, duration_ms: result.duration_ms,
        stdout: result.stdout, stderr: result.stderr, stdout_truncated: result.stdout_truncated, stderr_truncated: result.stderr_truncated,
        output_available: result.output_available,
      });
    } catch (e) { return mapError(e, { connection_id }); }
  }

  async function fsOp({ principal, mcpName, operation, connection_id, input, summary }) {
    const accountId = principal?.account_id;
    if (!accountId) return fail('account_required');
    try {
      const { target, error } = await resolveConnection(accountId, connection_id);
      if (error) return error;
      const tool = await deps.loadTool({ kind: 'filesystem', mcpName });
      const denied = await authorize({ accountId, tool, kind: 'filesystem', mcpName });
      if (denied) return denied;
      const g = await gate({
        accountId, tool, fingerprint: `${connection_id}|${operation}|${JSON.stringify(input)}`,
        summary: summary || `${operation} on ${target.name || connection_id}: ${input.path || ''}`,
        sanitized: { connection_id, operation, path: input.path, new_path: input.new_path, overwrite: input.overwrite },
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
    } catch (e) { return mapError(e, { connection_id }); }
  }

  return Object.freeze({ terminalRun, fsOp });
}
