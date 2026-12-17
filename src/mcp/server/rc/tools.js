import { z } from 'zod';
import { registerAuthorizedTool } from '../tools/index.js';
import { boundedTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';

const fail = (error, details = {}) => ({
  isError: true,
  content: [{ type: 'text', text: error === 'approval_required' && details.approval_id
    ? JSON.stringify({ error, approval_id: details.approval_id, job_id: details.job_id })
    : error }],
  structuredContent: { error, ...details },
});
const ok = (structured, text) => ({
  content: [{ type: 'text', text: text || JSON.stringify(structured, null, 2) }],
  structuredContent: structured,
});

const filesystemToolKeys = Object.freeze({
  'rc.fs.list': 'agentsam.rc.fs.list',
  'rc.fs.read': 'agentsam.rc.fs.read',
  'rc.fs.write': 'agentsam.rc.fs.write',
  'rc.fs.edit': 'agentsam.rc.fs.edit',
  'rc.fs.mkdir': 'agentsam.rc.fs.mkdir',
  'rc.fs.move': 'agentsam.rc.fs.move',
  'rc.fs.search': 'agentsam.rc.fs.search',
  'rc.fs.stat': 'agentsam.rc.fs.stat',
  'rc.fs.remove': 'agentsam.rc.fs.remove',
  'rc.process.list': 'agentsam.rc.process.list',
  'rc.process.kill': 'agentsam.rc.process.kill',
});
const sessionToolKeys = Object.freeze({
  'rc.session.start': 'agentsam.rc.session.start',
  'rc.session.list': 'agentsam.rc.session.list',
  'rc.session.input': 'agentsam.rc.session.input',
  'rc.session.output': 'agentsam.rc.session.output',
  'rc.session.signal': 'agentsam.rc.session.signal',
  'rc.session.close': 'agentsam.rc.session.close',
});
const terminalTools = Object.freeze({
  agentsam_terminal_local: { lane: 'local' },
  agentsam_terminal_remote: { lane: 'remote' },
  agentsam_terminal_sandbox: { lane: 'sandbox' },
});
const machineToolKeys = Object.freeze({
  'rc.machine.pair': 'agentsam.rc.machine.pair',
  'rc.machine.update': 'agentsam.rc.machine.update',
  'rc.machine.rotate': 'agentsam.rc.machine.rotate',
  'rc.machine.revoke': 'agentsam.rc.machine.revoke',
  'rc.machine.remove': 'agentsam.rc.machine.remove',
  'rc.machine.tunnel': 'agentsam.rc.machine.tunnel',
});

function resultToMcp(result, targetConnectionId = null) {
  if (!result?.ok) {
    const { ok: _ok, ...details } = result || {};
    const error = result?.error || 'machine_execution_failed';
    // Approval is a resumable execution state, not a failed MCP call.
    // Returning it as isError:true causes clients to discard approval_id.
    if (error === 'approval_required') {
      return {
        content: [{
          type: 'text',
          text: 'Approval required in AgentSam. Approve this operation, then repeat the same tool call with approval_id.',
        }],
        structuredContent: { status: 'approval_required', error, ...details },
      };
    }
    return fail(error, details);
  }
  if (targetConnectionId && result.result?.connection_id && result.result.connection_id !== targetConnectionId) {
    return fail('runtime_connection_mismatch', {
      connection_id: targetConnectionId,
      executed_connection_id: result.result.connection_id,
    });
  }
  const structured = Array.isArray(result.result)
    ? result.tool_key === 'agentsam.rc.machines.list' ? { machines: result.result } : { value: result.result }
    : result.result && typeof result.result === 'object'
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
}

/**
 * Registers the public RC tools and the legacy terminal compatibility name. Every write and machine-management operation
 * delegates to the same host registry, account policy, approval queue and ledger.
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
    const optionalConnectionId = z.string().min(1).optional().describe('Optional account-owned connection id. If omitted, use the selected connection for this lane.');
    const path = z.string().min(1).max(4096).describe('Path on that machine. "~" is its home directory; relative paths resolve from home.');
    const approvalId = z.string().min(1).optional().describe('After approving the operation in AgentSam, repeat the same call with the returned approval_id.');

    async function selectedMachine(connection_id, lane = null, requireExplicit = false) {
      if (!account()) return { error: 'account_required' };
      try {
        const rows = await runtime.list({ accountId: account() });
        let target = connection_id ? rows.find((c) => c.id === connection_id) : null;
        if (connection_id && !target) return { error: 'runtime_connection_not_found', details: { connection_id } };
        if (!connection_id && requireExplicit) return { error: 'machine_connection_id_required' };
        if (!connection_id && lane) {
          const candidates = rows.filter((c) =>
            (c.runtime_adapter || c.runtimeAdapter) === 'agentsamd'
            && (c.lane || c.execution_lane) === lane
            && Number(c.is_active ?? 1) !== 0
          );
          candidates.sort((a, b) =>
            Number(b.is_default === true || b.is_default === 1) - Number(a.is_default === true || a.is_default === 1)
            || Number(a.priority ?? 999) - Number(b.priority ?? 999)
            || String(a.id).localeCompare(String(b.id))
          );
          target = candidates[0] || null;
          if (!target) return { error: 'runtime_connection_missing', details: { lane } };
        }
        if (!target) return { error: 'machine_connection_id_required' };
        const adapter = target.runtime_adapter || target.runtimeAdapter;
        if (adapter !== 'agentsamd') return { error: 'runtime_adapter_unsupported', details: { connection_id: target.id, runtime_adapter: adapter || null } };
        const targetLane = target.lane || target.execution_lane;
        if (!targetLane) return { error: 'runtime_lane_unresolved', details: { connection_id: target.id } };
        if (lane && targetLane !== lane) return { error: 'runtime_lane_mismatch', details: { connection_id: target.id, expected_lane: lane, actual_lane: targetLane } };
        if (Number(target.is_active) === 0) return { error: 'runtime_connection_inactive', details: { connection_id: target.id } };
        return { target: { ...target, lane: targetLane } };
      } catch (error) {
        return { error: error?.code || 'runtime_list_failed', details: { message: String(error?.message || error) } };
      }
    }

    async function executeRegistered({ mcpName, toolKey, args = {}, approval_id = null, target = null }) {
      if (!account()) return fail('account_required');
      if (!machineTools) return fail('rc_machine_tool_binding_required');
      try {
        const result = await machineTools.execute({
          accountId: account(),
          principal,
          connection: target,
          connectionId: target?.id || args.connection_id || null,
          mcpName,
          toolKey,
          args,
          approvalId: approval_id || null,
        });
        return resultToMcp(result, target?.id || args.connection_id || null);
      } catch (error) {
        return fail(error?.code || 'machine_execution_failed', { message: String(error?.message || error) });
      }
    }

    registerAuthorizedTool(server, manifest, principal, 'rc.machines.list', {}, () => executeRegistered({
      mcpName: 'rc.machines.list',
      toolKey: 'agentsam.rc.machines.list',
      args: {},
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.machine.pair', {
      name: z.string().min(1).max(80),
      instance_id: z.string().min(1).optional(),
      runtime_name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64).optional(),
      execution_lane: z.enum(['local', 'remote', 'sandbox']),
      substrate: z.enum(['host', 'vm', 'container', 'sandbox']),
      approval_id: approvalId,
    }, ({ approval_id, ...args }) => executeRegistered({
      mcpName: 'rc.machine.pair', toolKey: machineToolKeys['rc.machine.pair'], args, approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.machine.update', {
      connection_id: connectionId,
      name: z.string().min(1).max(80).optional(),
      execution_lane: z.enum(['local', 'remote', 'sandbox']).optional(),
      is_active: z.boolean().optional(),
      is_default: z.boolean().optional(),
      priority: z.number().int().min(0).max(1000).optional(),
      endpoint_url: z.string().url().optional(),
      approval_id: approvalId,
    }, ({ approval_id, ...args }) => executeRegistered({
      mcpName: 'rc.machine.update', toolKey: machineToolKeys['rc.machine.update'], args, approval_id,
    }));

    for (const [name, toolKey] of [
      ['rc.machine.rotate', machineToolKeys['rc.machine.rotate']],
      ['rc.machine.revoke', machineToolKeys['rc.machine.revoke']],
      ['rc.machine.remove', machineToolKeys['rc.machine.remove']],
    ]) {
      registerAuthorizedTool(server, manifest, principal, name, {
        connection_id: connectionId,
        approval_id: approvalId,
      }, ({ approval_id, ...args }) => executeRegistered({
        mcpName: name, toolKey, args, approval_id,
      }));
    }

    registerAuthorizedTool(server, manifest, principal, 'rc.machine.tunnel', {
      connection_id: connectionId,
      provider: z.string().min(1).max(80).optional(),
      public_url: z.string().url().optional(),
      approval_id: approvalId,
    }, ({ approval_id, ...args }) => executeRegistered({
      mcpName: 'rc.machine.tunnel', toolKey: machineToolKeys['rc.machine.tunnel'], args, approval_id,
    }));

    async function executeMachine({ mcpName, toolKey, connection_id, lane = null, requireExplicit = false, args, approval_id }) {
      // Terminal lanes are selected by the shared runtime policy so supported
      // agentsamd and provider-native targets can coexist without cross-lane fallback.
      if (lane && !requireExplicit) {
        return executeRegistered({
          mcpName,
          toolKey,
          args: { ...args, ...(connection_id ? { connection_id } : {}) },
          approval_id,
        });
      }
      const selected = await selectedMachine(connection_id, lane, requireExplicit);
      if (selected.error) return fail(selected.error, selected.details);
      return executeRegistered({
        mcpName, toolKey, args: { ...args, connection_id: selected.target.id }, approval_id, target: selected.target,
      });
    }

    registerAuthorizedTool(server, manifest, principal, 'agentsam_terminal_local', {
      command: z.string().min(1).max(20000),
      cwd: z.string().max(4096).optional(),
      timeout_ms: z.number().int().positive().optional(),
      connection_id: optionalConnectionId,
      approval_id: approvalId,
    }, ({ connection_id, command, cwd, timeout_ms, approval_id }) => executeMachine({
      mcpName: 'agentsam_terminal_local',
      toolKey: 'agentsam_terminal_local',
      connection_id,
      lane: 'local',
      args: { command, cwd: cwd || '', timeout_ms: boundedTimeoutMs(timeout_ms) },
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'agentsam_terminal_remote', {
      command: z.string().min(1).max(20000),
      cwd: z.string().max(4096).optional(),
      timeout_ms: z.number().int().positive().optional(),
      connection_id: optionalConnectionId,
      approval_id: approvalId,
    }, ({ connection_id, command, cwd, timeout_ms, approval_id }) => executeMachine({
      mcpName: 'agentsam_terminal_remote',
      toolKey: 'agentsam_terminal_remote',
      connection_id,
      lane: 'remote',
      args: { command, cwd: cwd || '', timeout_ms: boundedTimeoutMs(timeout_ms) },
      approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'agentsam_terminal_sandbox', {
      command: z.string().min(1).max(20000),
      cwd: z.string().max(4096).optional(),
      timeout_ms: z.number().int().positive().optional(),
      connection_id: optionalConnectionId,
      approval_id: approvalId,
    }, ({ connection_id, command, cwd, timeout_ms, approval_id }) => executeMachine({
      mcpName: 'agentsam_terminal_sandbox',
      toolKey: 'agentsam_terminal_sandbox',
      connection_id,
      lane: 'sandbox',
      args: { command, cwd: cwd || '', timeout_ms: boundedTimeoutMs(timeout_ms) },
      approval_id,
    }));

    // Older MCP clients can retain the original public name across deployments.
    // Resolve the explicit account-owned target first, then use the same registry
    // key, scope, request hash, approval, ledger and execution handler as its lane.
    // This is not an alternate tool registration in the database.
    registerAuthorizedTool(server, manifest, principal, 'rc.terminal.run', {
      connection_id: connectionId,
      command: z.string().min(1).max(20000),
      cwd: z.string().max(4096).optional(),
      timeout_ms: z.number().int().positive().optional(),
      approval_id: approvalId,
    }, async ({ connection_id, command, cwd, timeout_ms, approval_id }) => {
      if (!account()) return fail('account_required');
      try {
        const rows = await runtime.list({ accountId: account() });
        const target = rows.find(row => row.id === connection_id);
        if (!target) return fail('runtime_connection_not_found', { connection_id });
        const lane = target.lane || target.execution_lane;
        if (!['local', 'remote', 'sandbox'].includes(lane)) return fail('runtime_lane_unresolved', { connection_id });
        const canonical = 'agentsam_terminal_' + lane;
        // The binding revalidates target ownership, eligibility and policy before
        // execution. A legacy call cannot select a default or another connection.
        return executeRegistered({
          mcpName: canonical,
          toolKey: canonical,
          target: { ...target, lane },
          args: { connection_id, command, cwd: cwd || '', timeout_ms: boundedTimeoutMs(timeout_ms) },
          approval_id,
        });
      } catch (error) {
        return fail(error?.code || 'runtime_list_failed');
      }
    });

    registerAuthorizedTool(server, manifest, principal, 'agentsam_terminal_output_get', {
      job_id: z.string().min(12),
      stream: z.enum(['stdout', 'stderr']).optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(16000).optional(),
    }, (args) => executeRegistered({
      mcpName: 'agentsam_terminal_output_get',
      toolKey: 'agentsam_terminal_output_get',
      args,
    }));

    // Search, inspect and remove: same explicit-machine path as the other rc.fs tools.
    registerAuthorizedTool(server, manifest, principal, 'rc.fs.search', {
      connection_id: connectionId,
      path: path.default('~'),
      q: z.string().min(1).max(1000).describe('File-name substring, or content text when mode is "content".'),
      mode: z.enum(['name', 'content']).optional().describe('Default "name".'),
      regex: z.boolean().optional(),
      case_sensitive: z.boolean().optional(),
      include: z.string().min(1).max(200).optional().describe('Filename glob such as *.ts.'),
      hidden: z.boolean().optional().describe('Also search dot-directories, node_modules, dist and similar.'),
      limit: z.number().int().min(1).max(1000).optional(),
      offset: z.number().int().min(0).optional().describe('Use next_offset from the previous page.'),
      timeout_ms: z.number().int().min(100).max(120000).optional(),
    }, ({ connection_id, ...args }) => executeMachine({
      mcpName: 'rc.fs.search', toolKey: filesystemToolKeys['rc.fs.search'], connection_id, requireExplicit: true, args,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.stat', {
      connection_id: connectionId,
      path,
    }, ({ connection_id, path: filePath }) => executeMachine({
      mcpName: 'rc.fs.stat', toolKey: filesystemToolKeys['rc.fs.stat'], connection_id, requireExplicit: true, args: { path: filePath },
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.remove', {
      connection_id: connectionId,
      path,
      recursive: z.boolean().optional().describe('Required to remove a non-empty directory.'),
      approval_id: approvalId,
    }, ({ connection_id, approval_id, ...args }) => executeMachine({
      mcpName: 'rc.fs.remove', toolKey: filesystemToolKeys['rc.fs.remove'], connection_id, requireExplicit: true, args, approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.process.list', {
      connection_id: connectionId,
      q: z.string().max(200).optional().describe('Case-insensitive command substring.'),
      limit: z.number().int().min(1).max(2000).optional(),
    }, ({ connection_id, ...args }) => executeMachine({
      mcpName: 'rc.process.list', toolKey: filesystemToolKeys['rc.process.list'], connection_id, requireExplicit: true, args,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.process.kill', {
      connection_id: connectionId,
      pid: z.number().int().min(2),
      signal: z.enum(['term', 'int', 'hup', 'kill']).optional().describe('Default "term".'),
      approval_id: approvalId,
    }, ({ connection_id, approval_id, ...args }) => executeMachine({
      mcpName: 'rc.process.kill', toolKey: filesystemToolKeys['rc.process.kill'], connection_id, requireExplicit: true, args, approval_id,
    }));

    // Persistent terminal sessions: a long-running shell the agent starts once, types into,
    // and reads by byte offset. The account ledger owns the session id.
    registerAuthorizedTool(server, manifest, principal, 'rc.session.start', {
      connection_id: connectionId,
      cwd: z.string().max(4096).optional(),
      cols: z.number().int().min(1).max(500).optional(),
      rows: z.number().int().min(1).max(300).optional(),
      approval_id: approvalId,
    }, ({ approval_id, ...args }) => executeRegistered({
      mcpName: 'rc.session.start', toolKey: sessionToolKeys['rc.session.start'], args, approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.session.list', {
      connection_id: optionalConnectionId,
      status: z.enum(['active', 'closed']).optional(),
    }, (args) => executeRegistered({
      mcpName: 'rc.session.list', toolKey: sessionToolKeys['rc.session.list'], args,
    }));

    const sessionId = z.string().min(1).max(128).describe('Session id returned by rc.session.start.');
    registerAuthorizedTool(server, manifest, principal, 'rc.session.input', {
      session_id: sessionId,
      data: z.string().max(65536).describe('Keystrokes to send, e.g. a command, or "\\u0003" for Ctrl-C.'),
      enter: z.boolean().optional().describe('Append a newline, which runs the line.'),
      approval_id: approvalId,
    }, ({ approval_id, ...args }) => executeRegistered({
      mcpName: 'rc.session.input', toolKey: sessionToolKeys['rc.session.input'], args, approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.session.output', {
      session_id: sessionId,
      offset: z.number().int().min(0).optional().describe('Byte offset; pass next_offset from the previous read to get only new output. Omit for the latest output.'),
      limit: z.number().int().min(1).max(64000).optional(),
    }, (args) => executeRegistered({
      mcpName: 'rc.session.output', toolKey: sessionToolKeys['rc.session.output'], args,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.session.signal', {
      session_id: sessionId,
      signal: z.enum(['int', 'term', 'hup', 'kill']),
      approval_id: approvalId,
    }, ({ approval_id, ...args }) => executeRegistered({
      mcpName: 'rc.session.signal', toolKey: sessionToolKeys['rc.session.signal'], args, approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.session.close', {
      session_id: sessionId,
      approval_id: approvalId,
    }, ({ approval_id, ...args }) => executeRegistered({
      mcpName: 'rc.session.close', toolKey: sessionToolKeys['rc.session.close'], args, approval_id,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.list', {
      connection_id: connectionId,
      path: path.default('~'),
      depth: z.number().int().min(1).max(8).optional(),
      limit: z.number().int().min(1).max(5000).optional(),
    }, ({ connection_id, ...args }) => executeMachine({
      mcpName: 'rc.fs.list',
      toolKey: filesystemToolKeys['rc.fs.list'],
      connection_id,
      requireExplicit: true,
      args,
    }));

    registerAuthorizedTool(server, manifest, principal, 'rc.fs.read', {
      connection_id: connectionId,
      path,
      max_bytes: z.number().int().positive().max(8 * 1024 * 1024).optional().describe('Refuse files larger than this. Default 1 MiB.'),
    }, ({ connection_id, path: filePath, max_bytes }) => executeMachine({
      mcpName: 'rc.fs.read',
      toolKey: filesystemToolKeys['rc.fs.read'],
      connection_id,
      requireExplicit: true,
      args: { path: filePath, max_bytes: max_bytes || 1024 * 1024 },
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
      requireExplicit: true,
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
      requireExplicit: true,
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
      requireExplicit: true,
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
      requireExplicit: true,
      args,
      approval_id,
    }));
  };
}
