import { z } from 'zod';
import { registerAuthorizedTool } from '../tools/index.js';
import { boundedTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';

const fail = (error, details = {}) => ({ isError: true, content: [{ type: 'text', text: error }], structuredContent: { error, ...details } });
const ok = (structured, text) => ({ content: [{ type: 'text', text: text || JSON.stringify(structured, null, 2) }], structuredContent: structured });

/**
 * Registers the RC tools. `runtime` is a Runtime Protocol client (createRuntimeClient) built by the
 * host with an account-scoped connection store, a credential resolver and an explicit adapter set.
 */
export function createRcToolRegistrar({ runtime }) {
  if (typeof runtime?.list !== 'function' || typeof runtime?.execute !== 'function') throw new Error('rc_tools_require_runtime_client');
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
        const result = await runtime.execute({
          accountId: account(), lane: target.lane, connectionId: connection_id,
          job: { command, cwd: cwd || '', timeout_ms: boundedTimeoutMs(timeout_ms) },
        });
        return ok({
          connection_id: result.connection_id, runtime_adapter: result.runtime_adapter, exit_code: result.exit_code,
          timed_out: result.timed_out, duration_ms: result.duration_ms, stdout: result.stdout, stderr: result.stderr,
        });
      } catch (e) {
        return fail(e.code || 'runtime_execute_failed', { connection_id, message: String(e.message || e) });
      }
    });
  };
}
