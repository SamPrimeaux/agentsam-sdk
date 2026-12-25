/**
 * Readiness of a paired computer, as reported by the runtime that owns it.
 *
 * "Connected" is not "ready": the account may accept our credential while the
 * local daemon is down, or while it holds a different runtime token. agentsamd
 * is the only party that can honestly tell the layers apart, so it exposes one
 * authenticated canonical operation, `runtime.verify`, which reports
 * liveness, authentication, a real execution probe and control-plane
 * connectivity separately. This module does not probe anything itself: it
 * calls that operation through the shared runtime protocol and names the layer
 * that failed. It never returns or prints a credential.
 *
 * The daemon can only vouch for what it can observe from the machine itself.
 * Whether AgentSam can reach the machine is a different fact, shown only by
 * running an operation through the hosted path (verifyInboundExecution).
 */
import fs from 'node:fs';
import { grpcStatusForCode } from '@inneranimalmedia/agentsam-errors';
import { invoke } from '../../packages/runtime-protocol/src/adapters/agentsamd.js';
import { runtimeTokenPath, reportMachine } from './machine-connection.js';
import { listenAddr } from '../commands/runtime.js';

// Canonical numeric status + a safe suggested command. The CLI never runs
// remediation automatically from a diagnostic; user approval stays separate.
export function readinessDiagnostic(reason) {
  const table = {
    runtime_token_missing: ['UNAUTHENTICATED','setup'],
    runtime_token_rejected: ['UNAUTHENTICATED','doctor'],
    daemon_unreachable: ['UNAVAILABLE','setup'],
    daemon_outdated: ['FAILED_PRECONDITION','upgrade-runtime'],
    verify_runtime_timeout: ['DEADLINE_EXCEEDED','doctor'],
    exec_timeout: ['DEADLINE_EXCEEDED','doctor'],
    exec_failed: ['INTERNAL','doctor'],
    exec_output_mismatch: ['DATA_LOSS','doctor'],
    credential_rejected: ['UNAUTHENTICATED','doctor'],
    credential_superseded: ['FAILED_PRECONDITION','doctor'],
    control_plane_unreachable: ['UNAVAILABLE','doctor'],
    machine_not_paired: ['FAILED_PRECONDITION','setup'],
    account_session_rejected: ['UNAUTHENTICATED','doctor'],
    inbound_wrong_connection: ['FAILED_PRECONDITION','doctor'],
    inbound_unreachable: ['UNAVAILABLE','doctor'],
  };
  const [code, action] = table[reason] || ['UNKNOWN','doctor'];
  return { code, grpc_status: grpcStatusForCode(code), reason: reason || 'unknown',
    remediation: { automatic: false, command: ['agentsam-rc','remote',action,...(action==='doctor'?['--json']:[])] } };
}

const CONNECTIVITY_REASON = {
  rejected: 'credential_rejected',
  superseded: 'credential_superseded',
  unreachable: 'control_plane_unreachable',
  unpaired: 'machine_not_paired',
  unverified: 'control_plane_unverified',
};

/**
 * @param {{scope?: 'remote'|'local'}} options remote (default) also requires the
 *   control plane to accept the machine's credential; local checks this machine only.
 */
export async function verifyExecutionReadiness({
  home, env = process.env, fetchImpl = fetch, timeoutMs = 15_000, scope = 'remote',
} = {}) {
  let token = '';
  try { token = fs.readFileSync(runtimeTokenPath(home, env), 'utf8').trim(); } catch { /* reported below */ }
  if (!token) return { ready: false, stage: 'authentication', reason: 'runtime_token_missing' };

  const addr = listenAddr(env);
  const connection = {
    base_url: addr.startsWith('http') ? addr : `http://${addr}`,
    token,
    capabilities: { operations: ['runtime.verify'] },
  };
  const bounded = (url, init) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const outcome = await invoke({
    connection, operation: 'runtime.verify', input: scope === 'local' ? { skip_connectivity: true } : {}, fetch: bounded,
  });

  if (!outcome.ok) {
    const code = outcome.error?.code;
    if (code === 'transport_error') return { ready: false, stage: 'liveness', reason: 'daemon_unreachable' };
    if (outcome.status === 401 || code === 'auth_required') return { ready: false, stage: 'authentication', reason: 'runtime_token_rejected' };
    if (code === 'runtime_operation_unsupported' || outcome.status === 404) return { ready: false, stage: 'liveness', reason: 'daemon_outdated' };
    return { ready: false, stage: 'liveness', reason: `verify_${code || outcome.status || 'failed'}` };
  }

  const report = outcome.result?.result || {};
  const execution = report.execution || {};
  if (!execution.ok) return { ready: false, stage: 'execution', reason: execution.reason || 'exec_failed', stages: report };
  if (scope === 'local') return { ready: true, stage: 'execution', durationMs: execution.duration_ms ?? null, ...(execution.duration_ms == null ? { durationUnavailableReason: execution.unavailable?.duration_ms || 'measurement_contract_unavailable' } : {}), stages: report };
  const connectivity = report.connectivity || {};
  // "valid" means AgentSam accepted this machine's credential on an OUTBOUND
  // request. It does not show that AgentSam can reach the machine; only
  // verifyInboundExecution (the hosted path) can.
  if (connectivity.state !== 'valid') {
    return { ready: false, stage: 'connectivity', reason: CONNECTIVITY_REASON[connectivity.state] || 'control_plane_unverified', stages: report };
  }
  return { ready: true, stage: 'connectivity', durationMs: execution.duration_ms ?? null, ...(execution.duration_ms == null ? { durationUnavailableReason: execution.unavailable?.duration_ms || 'measurement_contract_unavailable' } : {}), stages: report };
}

const INBOUND_REASON = {
  runtime_connection_not_found: 'connection_not_registered',
  runtime_operation_unsupported: 'inbound_operation_unsupported',
  runtime_credential_missing: 'inbound_credential_missing',
  runtime_endpoint_missing: 'no_endpoint_registered',
  transport_error: 'inbound_unreachable',
  runtime_dispatch_failed: 'inbound_unreachable',
};

/**
 * Whether the HOSTED execution path can run an operation on this machine.
 *
 * Calls the same account-authenticated route the IDE and hosted MCP use
 * (Runtime Protocol invoke against this account's selected connection), so a
 * pass proves the whole inbound chain: connection selection, credential
 * retrieval, registered transport/tunnel, daemon authentication and a real
 * execution round trip. The probe runs with skip_connectivity because the
 * hosted side is the thing being tested, and it must answer for this
 * connection id, not any other.
 */
export async function verifyInboundExecution({ requestStudio, studioOptions = {}, connectionId, lane = 'local', timeoutMs = 30_000 } = {}) {
  if (!connectionId) return { verified: false, stage: 'inbound', reason: 'connection_not_registered' };
  const started = Date.now();
  let response;
  try {
    response = await requestStudio('/api/work/ide/runtime/operation', {
      ...studioOptions,
      method: 'POST',
      body: { lane, connection_id: connectionId, operation: 'runtime.verify', input: { skip_connectivity: true } },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const status = Number(error?.status || 0);
    const remoteError = error?.payload?.error;
    const code = String((typeof remoteError === 'object' ? remoteError?.code : remoteError) || error?.code || '').slice(0, 80);
    if (status === 401) return { verified: false, stage: 'inbound', reason: 'account_session_rejected' };
    if (INBOUND_REASON[code]) return { verified: false, stage: 'inbound', reason: INBOUND_REASON[code] };
    if (status) return { verified: false, stage: 'inbound', reason: `hosted_${/^[a-z0-9_]+$/.test(code) ? code : status}` };
    return { verified: false, stage: 'inbound', reason: 'hosted_unreachable' };
  }
  const result = response?.result || {};
  // The hosted path must have answered for THIS connection and adapter.
  if (result.connection_id !== connectionId) return { verified: false, stage: 'inbound', reason: 'inbound_wrong_connection' };
  const report = result.result && typeof result.result === 'object' ? result.result : result;
  if (!report.execution?.ok) return { verified: false, stage: 'inbound', reason: report.execution?.reason || 'inbound_execution_failed' };
  return { verified: true, stage: 'inbound', durationMs: Date.now() - started, transport: result.transport || null };
}

export async function verifyPresence(cfg, { fetchImpl = fetch, home, env } = {}) {
  try {
    const result = await reportMachine(cfg, { fetch: fetchImpl, home, env });
    return { present: true, connectionId: result?.connectionId || cfg.connectionId };
  } catch (error) {
    return { present: false, reason: error?.status === 401 ? 'credential_rejected' : 'server_unreachable' };
  }
}
