/**
 * This computer's pairing with an AgentSam Local Studio. `agentsamd pair` and
 * `agentsam runtime connect` write the same file, so either one can finish what
 * the other started.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findOnPath } from '../tunnel/providers.js';

export const DEFAULT_DAEMON_ADDRESS = 'http://127.0.0.1:18765';

export const machineConfigPath = (home = os.homedir()) => path.join(home, '.agentsam', 'machine.json');

export function readMachineConfig(home = os.homedir()) {
  try {
    const cfg = JSON.parse(fs.readFileSync(machineConfigPath(home), 'utf8'));
    return cfg && cfg.server && cfg.credential && cfg.connectionId ? cfg : null;
  } catch { return null; }
}

export function writeMachineConfig(cfg, home = os.homedir()) {
  const file = machineConfigPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  return file;
}

export function removeMachineConfig(home = os.homedir()) {
  try { fs.unlinkSync(machineConfigPath(home)); return true; } catch { return false; }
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

async function post(fetchImpl, url, body, bearer) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

/** Trade a one-time code for this machine's credential and save it. */
export async function pairThisMachine({ server, code, endpointUrl = DEFAULT_DAEMON_ADDRESS, fetch: fetchImpl = fetch, home = os.homedir(), env = process.env } = {}) {
  const origin = normalizeServer(server);
  const trimmed = String(code || '').trim();
  if (!trimmed) throw new Error('A pairing code is needed. Create one in Settings → Machines & Runtimes → Add machine.');
  let result;
  try {
    result = await post(fetchImpl, `${origin}/api/machines/pair`, {
      code: trimmed, endpointUrl, hostname: os.hostname(), platform: process.platform, arch: process.arch,
      defaultShell: env.SHELL || '', capabilities: detectCapabilities({ env }),
    });
  } catch (error) {
    throw new Error(`Could not reach ${new URL(origin).host}. Check the address and your connection. (${error.message})`);
  }
  if (result.status !== 201) {
    if (result.payload.error === 'machine_code_invalid_or_used') {
      throw new Error('That code is wrong, already used, or expired. Create a new one in Machines & Runtimes → Add machine.');
    }
    throw new Error(`Pairing was refused (${result.status}${result.payload.error ? ': ' + result.payload.error : ''}).`);
  }
  const cfg = { server: origin, connectionId: result.payload.connectionId, instanceId: result.payload.instanceId, credential: result.payload.credential, endpointUrl: result.payload.endpointUrl || endpointUrl };
  return { cfg, file: writeMachineConfig(cfg, home) };
}

/** Heartbeat. tunnel: { provider, publicUrl } while up, null to clear, undefined to leave alone. */
export async function reportMachine(cfg, { tunnel, fetch: fetchImpl = fetch } = {}) {
  const body = tunnel === undefined ? {} : { tunnel };
  const { status, payload } = await post(fetchImpl, `${cfg.server}/api/machines/report`, body, cfg.credential);
  if (status !== 200) throw new Error(`Local Studio did not accept the update (${status}${payload.error ? ': ' + payload.error : ''}).`);
  return payload;
}
