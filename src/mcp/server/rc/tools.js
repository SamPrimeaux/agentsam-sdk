import { z } from 'zod';
import { registerAuthorizedTool } from '../tools/index.js';
import { boundedTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';
import { executeAgentSamTool } from '../../../plugins/runtime.js';

const newCallId = () => `atcl_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

/**
 * Standalone terminal binding: used only when a deployment injects no registry-backed binding.
 * The call still runs through executeAgentSamTool; it dispatches straight to the Runtime Protocol
 * client on the explicitly selected connection and has no ledger of its own.
 */
function standaloneTerminalBinding(runtime) {
  return Object.freeze({
    async resolve({ accountId, connection }) {
      return {
        tool: { tool_key: 'rc.terminal.run', handler_key: 'terminal.execute', dispatch_target: 'internal' },
        dispatch: async ({ args }) => runtime.execute({
          accountId, lane: connection.lane, connectionId: connection.id,
          job: { command: args.command, cwd: args.cwd || '', timeout_ms: args.timeout_ms },
        }),
      };
    },
  });
}

const fail = (error, details = {}) => ({ isError: true, content: [{ type: 'text', text: error }], structuredContent: { error, ...details } });
const ok = (structured, text) => ({ content: [{ type: 'text', text: text || JSON.stringify(structured, null, 2) }], structuredContent: structured });

/**
 * Registers the RC tools. `runtime` is a Runtime Protocol client (createRuntimeClient) built by the
 * host with an account-scoped connection store, a credential resolver and an explicit adapter set.
 * `terminal` binds rc.terminal.run to the deployment's registered terminal tool:
 *   resolve({ accountId, principal, connection }) -> { tool, dispatch, db?, context?, authorizeTool?, requireApproval? }
 * Whatever the binding, the command runs through the shared executeAgentSamTool executor.
 * `governor` is an optional injected { terminalGate, fsOp }. When present, rc.terminal.run requires an
 * explicit cwd and a persisted approval before it executes, and rc.fs.* go through the governor
 * (registry, approval, ledger receipt) instead of calling the runtime client directly.
 */
// Registry tool name (handler_config.mcp_name) for each machine operation.
const FS_MCP_NAME = Object.freeze({
  'filesystem.list': 'rc.fs.list', 'filesystem.read': 'rc.fs.read', 'filesystem.write': 'rc.fs.write',
  'filesystem.patch': 'rc.fs.edit', 'filesystem.mkdir': 'rc.fs.mkdir', 'filesystem.rename': 'rc.fs.move',
});

export function createRcToolRegistrar({ runtime, terminal = null, governor = null }) {
  if (typeof runtime?.list !== 'function' || typeof runtime?.execute !== 'function') throw new Error('rc_tools_require_runtime_client');
  if (terminal != null && typeof terminal.resolve !== 'function') throw new Error('rc_terminal_binding_invalid');
  const terminalBinding = terminal || standaloneTerminalBinding(runtime);
  return function registerRcTools(server, { manifest, principal }) {
    const account = () => principal?.account_id || null;

    registerAuthorizedTool(server, manifest, principal, 'rc.health', {}, async () =>
      ok({ ok: true, account_id: account(), client_id: principal?.client_id || null }));

    registerAuthorizedTool(server, manifest, principal, 'rc.machines.list', {}, async () => {
      if (!account()) return fail('account_required');
      try {
        const connections = await runtime.list({ accountId: account() });
        return ok({ connections: connections.map((c) => ({
          id: c.id, name: c.name, instance_id: c.instance_id, lane: c.lane, runtime_adapter: c.runtime_adapter,
          transport: c.transport, is_default: c.is_default, is_active: c.is_active, health_status: c.health_status, last_seen_at: c.last_seen_at,
        })) });
      } catch (e) { return fail(e.code || 'runtime_list_failed', { message: String(e.message || e) }); }
    });

    registerAuthorizedTool(server, manifest, principal, 'rc.terminal.run', {
      connection_id: z.string().min(1).describe('Id of the connection to run on, from rc.machines.list.'),
      command: z.string().min(1).max(20000),
      cwd: z.string().max(4096).optional(),
      timeout_ms: z.number().int().positive().optional(),
    }, async ({ connection_id, command, cwd, timeout_ms }) => {
      if (!account()) return fail('account_required');
      try {
        const rows = await runtime.list({ accountId: account() });
        const target = rows.find((c) => c.id === connection_id);
        if (!target) return fail('runtime_connection_not_found', { connection_id });
        if (!target.lane) return fail('runtime_lane_unresolved', { connection_id });
        const accountId = account();
        const binding = await terminalBinding.resolve({ accountId, principal, connection: target });
        if (!binding?.tool?.tool_key || typeof binding.dispatch !== 'function') return fail('rc_terminal_binding_unavailable', { connection_id });
        const effectiveTimeoutMs = boundedTimeoutMs(timeout_ms);
        let claim = null;
        if (governor) {
          if (!String(cwd || '').trim()) return fail('cwd_required', { hint: 'Pass an absolute cwd; the daemon is not given a default directory.' });
          const g = await governor.terminalGate({ principal, tool: binding.tool, connection: target, command, cwd, timeout_ms: effectiveTimeoutMs });
          if (g.error) return g.error;
          claim = g.claim;
        }
        const callId = newCallId();
        const result = await executeAgentSamTool({
          tool: binding.tool,
          args: { connection_id, command, cwd: cwd || '', timeout_ms: effectiveTimeoutMs },
          accountId, db: binding.db, callId,
          context: { ...(binding.context || {}), accountId, toolCallId: callId, ...(claim ? { idempotencyKey: claim } : {}) },
          authorizeTool: binding.authorizeTool, requireApproval: binding.requireApproval,
          resolveDispatcher: () => binding.dispatch,
        });
        if (result?.connection_id && result.connection_id !== connection_id) {
          return fail('runtime_connection_mismatch', { connection_id, executed_connection_id: result.connection_id });
        }
        return ok({
          connection_id: result.connection_id, runtime_adapter: result.runtime_adapter, exit_code: result.exit_code,
          timed_out: result.timed_out, duration_ms: result.duration_ms, stdout: result.stdout, stderr: result.stderr,
          tool_key: binding.tool.tool_key,
          ...(binding.db ? { tool_call_id: callId } : {}),
          ...(result.job_id ? {
            job_id: result.job_id, output_available: Boolean(result.output_available),
            stdout_truncated: Boolean(result.stdout_truncated), stderr_truncated: Boolean(result.stderr_truncated),
          } : {}),
        });
      } catch (e) {
        return fail(e.code || 'runtime_execute_failed', { connection_id, message: String(e.message || e) });
      }
    });
    // Machine file operations. Each runs on the explicitly selected connection through the same
    // runtime client as rc.terminal.run, so there is no fallback to another machine or provider.
    const connectionId = z.string().min(1).describe('Id of the connection to act on, from rc.machines.list.');
    const path = z.string().min(1).max(4096).describe('Path on that machine. "~" is its home directory; relative paths resolve from home.');

    async function onMachine(connection_id, operation, input) {
      if (!account()) return fail('account_required');
      if (governor) return governor.fsOp({ principal, mcpName: FS_MCP_NAME[operation], operation, connection_id, input });
      try {
        const rows = await runtime.list({ accountId: account() });
        const target = rows.find((c) => c.id === connection_id);
        if (!target) return fail('runtime_connection_not_found', { connection_id });
        if (!target.lane) return fail('runtime_lane_unresolved', { connection_id });
        const result = await runtime.invoke({ accountId: account(), lane: target.lane, connectionId: connection_id, operation, input });
        const { account_id: _account, ...safe } = result;
        return ok(safe);
      } catch (e) {
        return fail(e.code || 'runtime_operation_failed', { connection_id, message: String(e.message || e) });
      }
    }

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.list', {
      connection_id: connectionId, path: path.default('~'),
      depth: z.number().int().min(1).max(8).optional(), limit: z.number().int().min(1).max(5000).optional(),
    }, ({ connection_id, ...input }) => onMachine(connection_id, 'filesystem.list', input));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.read', {
      connection_id: connectionId, path,
      max_bytes: z.number().int().positive().max(8 * 1024 * 1024).optional().describe('Refuse files larger than this. Default 1 MiB.'),
    }, ({ connection_id, path: p, max_bytes }) => onMachine(connection_id, 'filesystem.read', { path: p, max_bytes: max_bytes || 1024 * 1024 }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.write', {
      connection_id: connectionId, path,
      content: z.string().max(4 * 1024 * 1024),
      overwrite: z.boolean().optional().describe('Allow replacing an existing file.'),
      expected_sha256: z.string().length(64).optional().describe('Replace only if the file still has this sha256 (from rc.fs.read).'),
    }, ({ connection_id, ...input }) => onMachine(connection_id, 'filesystem.write', input));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.edit', {
      connection_id: connectionId, path,
      old_text: z.string().min(1).max(200000), new_text: z.string().max(200000),
    }, async ({ connection_id, path: p, old_text, new_text }) => {
      const read = await onMachine(connection_id, 'filesystem.read', { path: p, max_bytes: 8 * 1024 * 1024 });
      if (read.isError) return read;
      return onMachine(connection_id, 'filesystem.patch', { path: p, expected_sha256: read.structuredContent.sha256, old_text, new_text });
    });

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.mkdir', {
      connection_id: connectionId, path,
    }, ({ connection_id, path: p }) => onMachine(connection_id, 'filesystem.mkdir', { path: p }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.move', {
      connection_id: connectionId, path, new_path: z.string().min(1).max(4096).describe('Destination path on that machine.'),
      overwrite: z.boolean().optional(),
    }, ({ connection_id, ...input }) => onMachine(connection_id, 'filesystem.rename', input));
  };
}
