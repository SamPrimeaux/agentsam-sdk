import { z } from 'zod';
import { registerAuthorizedTool } from '../tools/index.js';
import { boundedTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';

const fail = (error, details = {}) => ({
  isError: true,
  content: [{ type: 'text', text: error }],
  structuredContent: { error, ...details },
});
const ok = (structured, text) => ({
  content: [{ type: 'text', text: text || JSON.stringify(structured, null, 2) }],
  structuredContent: structured,
});

const terminalToolKey = (lane) => 'agentsam_terminal_' + lane;
const filesystemToolKeys = Object.freeze({
  'rc.fs.list': 'agentsam.rc.fs.list',
  'rc.fs.read': 'agentsam.rc.fs.read',
  'rc.fs.write': 'agentsam.rc.fs.write',
  'rc.fs.edit': 'agentsam.rc.fs.edit',
  'rc.fs.mkdir': 'agentsam.rc.fs.mkdir',
  'rc.fs.move': 'agentsam.rc.fs.move',
});

/**
 * Registers the portable AgentSam RC tools.
 *
 * Every machine operation must be delegated to the host's registry-backed
 * machineTools binding. There is deliberately no standalone runtime fallback:
 * an unconfigured host can list health/connections, but cannot execute.
 */
export function createRcToolRegistrar({ runtime, machineTools = null }) {
  if (typeof runtime?.list !== 'function' || typeof runtime?.invoke !== 'function') {
    throw new Error('rc_tools_require_runtime_client');
  }
  if (machineTools != null && typeof machineTools.execute !== 'function') {
    throw new Error('rc_machine_tool_binding_invalid');
  }

  return function registerRcTools(server, { manifest, principal }) {
    const account = () => principal?.account_id || null;
    const connectionId = z.string().min(1).describe('Id of the connection to act on, from rc.machines.list.');
    const path = z.string().min(1).max(4096).describe('Path on that machine. "~" is its home directory; relative paths resolve from home.');
    const approvalId = z.string().min(1).optional().describe('After approving the operation in AgentSam, repeat the same call with the returned approval_id.');

    registerAuthorizedTool(server, manifest, principal, 'rc.health', {}, async () =>
      ok({ ok: true, account_id: account(), client_id: principal?.client_id || null }));

    registerAuthorizedTool(server, manifest, principal, 'rc.machines.list', {}, async () => {
      if (!account()) return fail('account_required');
      try {
        const connections = await runtime.list({ accountId: account() });
        // RC owns agentsamd connections only. Do not surface legacy ExecOS records
        // as RC machines or permit them as an implicit execution fallback.
        return ok({ connections: connections
          .filter((c) => (c.runtime_adapter || c.runtimeAdapter) === 'agentsamd')
          .map((c) => ({
            id: c.id,
            name: c.name,
            instance_id: c.instance_id,
            lane: c.lane,
            runtime_adapter: c.runtime_adapter || c.runtimeAdapter,
            transport: c.transport,
            is_default: c.is_default,
            is_active: c.is_active,
            health_status: c.health_status,
            last_seen_at: c.last_seen_at,
          })) });
      } catch (e) {
        return fail(e.code || 'runtime_list_failed', { message: String(e.message || e) });
      }
    });

    async function executeMachine({ mcpName, toolKey, connection_id, args, approval_id }) {
      if (!account()) return fail('account_required');
      if (!machineTools) return fail('rc_machine_tool_binding_required');
      try {
        const rows = await runtime.list({ accountId: account() });
        const target = rows.find((c) => c.id === connection_id);
        if (!target) return fail('runtime_connection_not_found', { connection_id });
        const adapter = target.runtime_adapter || target.runtimeAdapter;
        if (adapter !== 'agentsamd') return fail('runtime_adapter_unsupported', { connection_id, runtime_adapter: adapter || null });
        if (!target.lane) return fail('runtime_lane_unresolved', { connection_id });
        const result = await machineTools.execute({
          accountId: account(),
          principal,
          connection: target,
          mcpName,
          toolKey: typeof toolKey === 'function' ? toolKey(target) : toolKey,
          args,
          approvalId: approval_id || null,
        });
        if (!result?.ok) {
          const { ok: _ok, ...details } = result || {};
          const error = result?.error || 'machine_execution_failed';
          // Approval is a resumable execution state, not a failed MCP call.
          // Returning it as isError:true causes some MCP clients to discard the
          // structured approval_id needed to resume the exact approved request.
          if (error === 'approval_required') {
            const structured = { status: 'approval_required', error, ...details };
            return {
              content: [{
                type: 'text',
                text: 'Approval required in AgentSam. Approve this operation, then repeat the same tool call with approval_id.',
              }],
              structuredContent: structured,
            };
          }
          return fail(error, details);
        }
        if (result.result?.connection_id && result.result.connection_id !== target.id) {
          return fail('runtime_connection_mismatch', { connection_id: target.id, executed_connection_id: result.result.connection_id });
        }
        const structured = result.result && typeof result.result === 'object'
          ? { ...result.result }
          : { value: result.result };
        const safeStructured = Object.fromEntries(
          Object.entries(structured).filter(([key]) => key !== 'account_id' && key !== 'client_id'),
        );
        return ok({
          ...safeStructured,
          execution_id: result.execution_id,
          job_id: result.job_id,
          execution_step_id: result.execution_step_id,
          tool_call_id: result.tool_call_id,
          tool_key: result.tool_key,
        });
      } catch (e) {
        return fail(e.code || 'machine_execution_failed', { connection_id, message: String(e.message || e) });
      }
    }

    registerAuthorizedTool(server, manifest, principal, 'rc.terminal.run', {
      connection_id: connectionId,
      command: z.string().min(1).max(20000),
      cwd: z.string().max(4096).optional(),
      timeout_ms: z.number().int().positive().optional(),
      approval_id: approvalId,
    }, ({ connection_id, command, cwd, timeout_ms, approval_id }) => executeMachine({
      mcpName: 'rc.terminal.run',
      toolKey: (target) => terminalToolKey(target.lane),
      connection_id,
      args: { command, cwd: cwd || '', timeout_ms: boundedTimeoutMs(timeout_ms) },
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.list', {
      connection_id: connectionId,
      path: path.default('~'),
      depth: z.number().int().min(1).max(8).optional(),
      limit: z.number().int().min(1).max(5000).optional(),
      approval_id: approvalId,
    }, ({ connection_id, approval_id, ...args }) => executeMachine({
      mcpName: 'rc.fs.list',
      toolKey: filesystemToolKeys['rc.fs.list'],
      connection_id,
      args,
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.read', {
      connection_id: connectionId,
      path,
      max_bytes: z.number().int().positive().max(8 * 1024 * 1024).optional().describe('Refuse files larger than this. Default 1 MiB.'),
      approval_id: approvalId,
    }, ({ connection_id, approval_id, path: filePath, max_bytes }) => executeMachine({
      mcpName: 'rc.fs.read',
      toolKey: filesystemToolKeys['rc.fs.read'],
      connection_id,
      args: { path: filePath, max_bytes: max_bytes || 1024 * 1024 },
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.write', {
      connection_id: connectionId,
      path,
      content: z.string().max(4 * 1024 * 1024),
      overwrite: z.boolean().optional().describe('Allow replacing an existing file.'),
      expected_sha256: z.string().length(64).optional().describe('Replace only if the file still has this sha256 (from rc.fs.read).'),
      approval_id: approvalId,
    }, ({ connection_id, approval_id, ...args }) => executeMachine({
      mcpName: 'rc.fs.write',
      toolKey: filesystemToolKeys['rc.fs.write'],
      connection_id,
      args,
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.edit', {
      connection_id: connectionId,
      path,
      old_text: z.string().min(1).max(200000),
      new_text: z.string().max(200000),
      approval_id: approvalId,
    }, ({ connection_id, approval_id, ...args }) => executeMachine({
      mcpName: 'rc.fs.edit',
      toolKey: filesystemToolKeys['rc.fs.edit'],
      connection_id,
      args,
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.mkdir', {
      connection_id: connectionId,
      path,
      approval_id: approvalId,
    }, ({ connection_id, approval_id, path: directoryPath }) => executeMachine({
      mcpName: 'rc.fs.mkdir',
      toolKey: filesystemToolKeys['rc.fs.mkdir'],
      connection_id,
      args: { path: directoryPath },
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.move', {
      connection_id: connectionId,
      path,
      new_path: z.string().min(1).max(4096).describe('Destination path on that machine.'),
      overwrite: z.boolean().optional(),
      approval_id: approvalId,
    }, ({ connection_id, approval_id, ...args }) => executeMachine({
      mcpName: 'rc.fs.move',
      toolKey: filesystemToolKeys['rc.fs.move'],
      connection_id,
      args,
      approval_id,
    }));
  };
}
