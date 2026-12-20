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
 */
import fs from 'node:fs';
import { invoke } from '../../packages/runtime-protocol/src/adapters/agentsamd.js';
import { runtimeTokenPath, reportMachine } from './machine-connection.js';
import { listenAddr } from '../commands/runtime.js';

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
  if (scope === 'local') return { ready: true, stage: 'execution', durationMs: execution.duration_ms ?? null, stages: report };
  const connectivity = report.connectivity || {};
  if (!report.ready_remote) {
    return { ready: false, stage: 'connectivity', reason: CONNECTIVITY_REASON[connectivity.state] || 'control_plane_unverified', stages: report };
  }
  return { ready: true, stage: 'connectivity', durationMs: execution.duration_ms ?? null, stages: report };
}

export async function verifyPresence(cfg, { fetchImpl = fetch } = {}) {
  try {
    const result = await reportMachine(cfg, { fetch: fetchImpl });
    return { present: true, connectionId: result?.connectionId || cfg.connectionId };
  } catch (error) {
    return { present: false, reason: error?.status === 401 ? 'credential_rejected' : 'server_unreachable' };
  }
}
