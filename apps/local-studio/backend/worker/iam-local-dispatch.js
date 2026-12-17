export async function runIamLocal(env, { accountId, actorId, connectionId, instanceId, command, cwd, timeoutMs, approvalId }, { makeRuntime, makeBinding }) {
  if (!accountId || !actorId || !connectionId || !instanceId || typeof command !== 'string'
      || !command.trim() || command.length > 20000 || typeof cwd !== 'string' || cwd.length > 4096
      || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 7200000) {
    return { ok: false, error: 'invalid_local_request' };
  }
  try {
    const runtime = makeRuntime(env);
    const target = await runtime.select({
      accountId,
      lane: 'local',
      connectionId,
      operation: 'terminal.execute',
    });
    if (target.instance_id !== instanceId) return { ok: false, error: 'local_target_mismatch' };
    const receipt = await makeBinding(env, runtime).execute({
      accountId, connectionId, approvalId,
      principal: { account_id: accountId, sub: actorId, client_id: 'inneranimalmedia-mcp-server:' + actorId },
      toolKey: 'agentsam_terminal_local', mcpName: 'agentsam_terminal_local',
      args: { command, cwd, timeout_ms: timeoutMs },
    });
    if (!receipt.ok) return receipt;
    const result = receipt.result;
    if (result?.connection_id !== connectionId
      || (result.runtime_adapter && result.runtime_adapter !== target.runtime_adapter)) {
      return { ok: false, error: 'local_result_mismatch', job_id: receipt.job_id };
    }
    return { ...result, ok: !result.timed_out, job_id: receipt.job_id, execution_id: receipt.execution_id,
      transport_ok: true, shell_ok: !result.timed_out && result.exit_code === 0,
      ...(result.timed_out ? { error: 'execution_timeout' } : {}) };
  } catch (error) {
    return { ok: false, error: error?.code || 'native_local_execution_failed' };
  }
}
