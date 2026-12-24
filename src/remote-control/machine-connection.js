/**
 * This computer's pairing with an AgentSam Local Studio. `agentsamd pair` and
 * `agentsam runtime connect` write the same file, so either one can finish what
 * the other started.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findOnPath } from '../tunnel/providers.js';
import { writeDeviceIdentity } from './device-identity.js';
import { collectMachineIdentity } from '../lib/terminal/machine-identity.js';

export function findMachineConnection(machines, connectionId) {
  for (const machine of machines) {
    const connection = (machine.connections || [machine]).find((row) =>
      (row.connectionId || row.connection_id) === connectionId);
    if (connection) return { ...machine, ...connection };
  }
  return null;
}

export const DEFAULT_DAEMON_ADDRESS = 'http://127.0.0.1:18765';

function stateDir(home = os.homedir(), env = process.env) {
  const override = String(env?.AGENTSAM_HOME || '').trim();
  return override ? path.resolve(override) : path.join(home, '.agentsam');
}

export const machineConfigPath = (home = os.homedir(), env = process.env) => path.join(stateDir(home, env), 'machine.json');
export const runtimeTokenPath = (home = os.homedir(), env = process.env) => path.join(stateDir(home, env), 'agentsamd.token');

export function writeRuntimeToken(token, home = os.homedir(), env = process.env) {
  const value = String(token || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('The pairing response did not include a valid agentsamd runtime token.');
  const file = runtimeTokenPath(home, env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, value + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
  try { fs.chmodSync(file, 0o600); } catch { /* platform may not support chmod */ }
  return file;
}

export function readMachineConfig(home = os.homedir(), env = process.env) {
  try {
    const cfg = JSON.parse(fs.readFileSync(machineConfigPath(home, env), 'utf8'));
    return cfg && cfg.server && cfg.credential && cfg.connectionId ? cfg : null;
  } catch { return null; }
}

export function writeMachineConfig(cfg, home = os.homedir(), env = process.env) {
  const file = machineConfigPath(home, env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
  try { fs.chmodSync(file, 0o600); } catch { /* platform may not support chmod */ }
  return file;
}

export function removeMachineConfig(home = os.homedir(), env = process.env) {
  let removed = false;
  for (const file of [machineConfigPath(home, env), runtimeTokenPath(home, env)]) {
    try { fs.unlinkSync(file); removed = true; } catch { /* already absent */ }
  }
  return removed;
}

export function normalizeServer(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { throw new Error('That does not look like an address. Copy it from your browser, for example https://agentsam.example.com'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The address must start with http:// or https://');
  return url.origin;
}

export function detectCapabilities({ env = process.env } = {}) {
  const tools = ['cloudflared', 'tailscale', 'ngrok', 'ssh', 'docker', 'git'].filter((name) => findOnPath(name, env));
  return { exec: true, tools };
}

async function post(fetchImpl, url, body, bearer, signal) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
    signal,
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

/** Trade a one-time code for this machine's credential and save it. */
export async function pairThisMachine({ server, code, endpointUrl = DEFAULT_DAEMON_ADDRESS, fetch: fetchImpl = fetch, home = os.homedir(), env = process.env, collectIdentity = collectMachineIdentity } = {}) {
  const origin = normalizeServer(server);
  const trimmed = String(code || '').trim();
  if (!trimmed) throw new Error('A pairing code is needed. Create one in Settings → Machines & Runtimes → Add machine.');
  let result;
  try {
    // Normalized platform (macos not darwin), display hostname, hw model when
    // the OS reports one) so the server never has to guess whether two
    // records are the same computer. No raw OS machine-id is collected.
    const identity = await collectIdentity().catch(() => ({}));
    result = await post(fetchImpl, `${origin}/api/machines/pair`, {
      code: trimmed, endpointUrl,
      hostname: identity.hostname || os.hostname(),
      platform: identity.platform || process.platform,
      arch: identity.arch || process.arch,
      hwModel: identity.model || undefined,
      defaultShell: env.SHELL || '', capabilities: detectCapabilities({ env }),
    });
  } catch (error) {
    throw new Error(`Could not reach ${new URL(origin).host}. Check the address and your connection. (${error.message})`);
  }
  if (result.status !== 201) {
    if (String(result.payload.error || '').startsWith('machine_code_')) {
      throw new Error('That code is wrong, already used, or expired. Create a new one in Machines & Runtimes → Add machine.');
    }
    throw new Error(`Pairing was refused (${result.status}${result.payload.error ? ': ' + result.payload.error : ''}).`);
  }
  if (!result.payload.connectionId || !result.payload.instanceId || !result.payload.credential) {
    throw new Error('The pairing response was incomplete. Create a new pairing code and try again.');
  }
  const cfg = { server: origin, connectionId: result.payload.connectionId, instanceId: result.payload.instanceId, credential: result.payload.credential, endpointUrl: result.payload.endpointUrl || endpointUrl };
  // Renewing the credential of the same connection must not forget how the
  // customer chose to reach this computer (including an explicit "local only").
  const previous = readMachineConfig(home, env);
  if (previous && previous.connectionId === cfg.connectionId && previous.server === cfg.server && previous.remoteAccess !== undefined) cfg.remoteAccess = previous.remoteAccess;
  const file = writeMachineConfig(cfg, home, env);
  try {
    const tokenFile = writeRuntimeToken(result.payload.runtimeToken, home, env);
    writeDeviceIdentity({ instanceId: result.payload.instanceId, hostOrigin: origin, name: os.hostname() }, home, env);
    return { cfg, file, tokenFile };
  } catch (error) {
    removeMachineConfig(home, env);
    throw error;
  }
}

/**
 * After an owner-confirmed merge, this computer's connection lives under the
 * survivor instance. The server reports that instance id; adopt it locally
 * so saved state stops pointing at the merged-away record. Best effort: a
 * read-only home must not break heartbeats.
 */
export function healMachineInstanceId(cfg, instanceId, home = os.homedir(), env = process.env) {
  if (!cfg || !instanceId || cfg.instanceId === instanceId) return false;
  try {
    const saved = readMachineConfig(home, env);
    if (!saved || saved.connectionId !== cfg.connectionId || saved.server !== cfg.server) return false;
    writeMachineConfig({ ...saved, instanceId }, home, env);
    cfg.instanceId = instanceId;
    return true;
  } catch { return false; }
}

/** Heartbeat. tunnel: { provider, publicUrl } while up, null to clear, undefined to leave alone. */
export async function reportMachine(cfg, { tunnel, fetch: fetchImpl = fetch, home = os.homedir(), env = process.env } = {}) {
  const body = { ...(tunnel === undefined ? {} : { tunnel }) };
  const { status, payload } = await post(fetchImpl, `${cfg.server}/api/machines/report`, body, cfg.credential, AbortSignal.timeout(10_000));
  if (status !== 200) throw Object.assign(new Error(`Local Studio did not accept the update (${status}${payload.error ? ': ' + payload.error : ''}).`), { status });
  healMachineInstanceId(cfg, payload.instanceId, home, env);
  return payload;
}

/**
 * Ask the account authority whether this computer's saved credential is still
 * the live one. Read-only: it records no heartbeat. Only an explicit refusal is
 * `rejected`; an unreachable server is `unverified`, never evidence of drift.
 */
export async function verifyMachineCredential(cfg, { fetch: fetchImpl = fetch, home = os.homedir(), env = process.env } = {}) {
  let result;
  try {
    result = await post(fetchImpl, `${cfg.server}/api/machines/report`, { verify: true }, cfg.credential, AbortSignal.timeout(10_000));
  } catch (error) {
    return { state: 'unverified', reason: 'server_unreachable' };
  }
  const { status, payload } = result;
  if (status === 200 && payload.verified === true) {
    healMachineInstanceId(cfg, payload.instanceId, home, env);
    return { state: 'valid', connectionId: payload.connectionId, instanceId: payload.instanceId || cfg.instanceId || null };
  }
  if (status === 401 || payload.error === 'machine_credential_invalid') return { state: 'rejected', reason: 'machine_credential_invalid' };
  if (payload.error === 'machine_connection_superseded') return { state: 'superseded', reason: payload.error };
  return { state: 'unverified', reason: payload.error || `status_${status}` };
}
