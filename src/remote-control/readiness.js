/**
 * Execution readiness for a paired computer.
 *
 * "Connected" is not "ready": the account may accept our credential while the
 * local daemon is down, or while the daemon holds a different runtime token.
 * This runs one real command through the daemon's authenticated /v1/exec using
 * the saved runtime token, and confirms the server accepts the device's
 * presence heartbeat. It never returns or prints a credential.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { runtimeTokenPath, reportMachine } from './machine-connection.js';
import { listenAddr } from '../commands/runtime.js';

const TOKEN_HEADER = 'X-Agentsamd-Token';

export async function verifyExecutionReadiness({
  home, env = process.env, fetchImpl = fetch, nodePath = process.execPath, timeoutMs = 10_000,
} = {}) {
  let token = '';
  try { token = fs.readFileSync(runtimeTokenPath(home, env), 'utf8').trim(); } catch { /* reported below */ }
  if (!token) return { ready: false, stage: 'runtime_token', reason: 'runtime_token_missing' };

  const addr = listenAddr(env);
  const base = (addr.startsWith('http') ? addr : `http://${addr}`).replace(/\/$/, '');
  const nonce = crypto.randomBytes(8).toString('hex');
  const started = Date.now();
  let response;
  try {
    response = await fetchImpl(`${base}/v1/exec`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: token },
      body: JSON.stringify({ command: nodePath, args: ['-e', 'process.stdout.write(process.argv[1])', nonce], timeout_ms: timeoutMs }),
      signal: AbortSignal.timeout(timeoutMs + 2000),
    });
  } catch {
    return { ready: false, stage: 'daemon', reason: 'daemon_unreachable' };
  }
  if (response.status === 401) return { ready: false, stage: 'exec', reason: 'runtime_token_rejected' };
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok !== true) return { ready: false, stage: 'exec', reason: body.error || `exec_status_${response.status}` };
  if (String(body.stdout || '') !== nonce) return { ready: false, stage: 'exec', reason: 'exec_output_mismatch' };
  return { ready: true, stage: 'exec', durationMs: Date.now() - started };
}

export async function verifyPresence(cfg, { fetchImpl = fetch } = {}) {
  try {
    const result = await reportMachine(cfg, { fetch: fetchImpl });
    return { present: true, connectionId: result?.connectionId || cfg.connectionId };
  } catch (error) {
    return { present: false, reason: error?.status === 401 ? 'credential_rejected' : 'server_unreachable' };
  }
}
