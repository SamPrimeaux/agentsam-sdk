/**
 * Diagnostics bundle for support (`remote --report`). Local facts only:
 * pairing records with credentials redacted, device identity, platform.
 * Never starts remote access, never signs in, never includes a secret value.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listMachineConfigs } from './machine-connection.js';
import { readDeviceIdentity } from './device-identity.js';

const SECRET_KEY = /(credential|token|secret|password|api[_-]?key|authorization)/i;

export function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key,
      SECRET_KEY.test(key) ? (entry ? '[redacted]' : entry) : redactSecrets(entry),
    ]));
  }
  return value;
}

export function buildRemoteReport({ home = os.homedir(), env = process.env, version = '' } = {}) {
  const stateDir = String(env?.AGENTSAM_HOME || '').trim()
    ? path.resolve(env.AGENTSAM_HOME)
    : path.join(home, '.agentsam');
  return redactSecrets({
    schema: 'agentsam.remote-report.v1',
    generated_at: new Date().toISOString(),
    version: version || null,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    hostname: os.hostname(),
    state_dir: stateDir,
    device_identity: readDeviceIdentity(home, env),
    pairings: listMachineConfigs(home, env),
    runtime_token_present: fs.existsSync(path.join(stateDir, 'agentsamd.token')),
    // Names only: values may carry secrets and are never bundled.
    agentsam_env_names: Object.keys(env).filter((key) => key.startsWith('AGENTSAM')).sort(),
  });
}

export function writeRemoteReport({ home = os.homedir(), env = process.env, version = '' } = {}) {
  const report = buildRemoteReport({ home, env, version });
  const dir = path.join(report.state_dir, 'reports');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = report.generated_at.replace(/[:.]/g, '-');
  const file = path.join(dir, `remote-report-${stamp}.json`);
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* platform may not support chmod */ }
  return { file, report };
}
