import { WorkerEntrypoint } from 'cloudflare:workers';
import { createRuntimeClient } from '../../../../packages/runtime-protocol/src/client.js';
import * as agentsamd from '../../../../packages/runtime-protocol/src/adapters/agentsamd.js';
import { createRcRuntimeBindings } from './terminal-runtime-host.js';
import { createRcMachineToolBinding, terminalToolKey } from './terminal-tool-authorization.js';

// Private IAM service binding only. Resolve the connection and authorization
// again in the SDK. Never accept caller-provided credentials or adapter URLs.
export class IamLocalTerminal extends WorkerEntrypoint {
  async runLocal({ accountId, connectionId, instanceId, command, cwd, timeoutMs, approvalId }) {
    if (!accountId || !connectionId || !instanceId || typeof command !== 'string'
        || !command.trim() || command.length > 20000 || typeof cwd !== 'string' || cwd.length > 4096
        || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 7200000) {
      return { ok: false, error: 'invalid_local_request' };
    }
    try {
      const runtime = createRuntimeClient({
        ...createRcRuntimeBindings(this.env), adapters: { [agentsamd.ADAPTER_ID]: agentsamd },
      });
      const target = (await runtime.list({ accountId })).find(row => row.id === connectionId);
      if (target?.lane !== 'local' || target.instance_id !== instanceId || target.runtime_adapter !== 'agentsamd') {
        return { ok: false, error: 'local_target_mismatch' };
      }
      const receipt = await createRcMachineToolBinding(this.env, runtime).execute({
        accountId, connectionId, approvalId,
        principal: { account_id: accountId, client_id: 'inneranimalmedia-mcp-server' },
        toolKey: terminalToolKey('local'), mcpName: 'rc.terminal.run',
        args: { command, cwd, timeout_ms: timeoutMs },
      });
      if (!receipt.ok) return receipt;
      const result = receipt.result;
      if (result?.connection_id !== connectionId || result.runtime_adapter !== 'agentsamd') {
        return { ok: false, error: 'local_result_mismatch', job_id: receipt.job_id };
      }
      return { ...result, ok: !result.timed_out, job_id: receipt.job_id, execution_id: receipt.execution_id,
        transport_ok: true, shell_ok: !result.timed_out && result.exit_code === 0,
        ...(result.timed_out ? { error: 'execution_timeout' } : {}) };
    } catch (error) {
      return { ok: false, error: error?.code || 'native_local_execution_failed' };
    }
  }
}
