import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEVICE_IDENTITY_SCHEMA = 'agentsam.remote-device.v1';
export const isDeviceInstanceId = (value) => /^tinst_[a-z0-9]+(?:_[a-z0-9]+)*$/i.test(value);

function homeDirectory(home = os.homedir(), env = process.env) {
  const override = String(env?.AGENTSAM_HOME || '').trim();
  return override ? path.resolve(override) : path.join(path.resolve(String(home || os.homedir())), '.agentsam');
}

export function deviceIdentityPath(home = os.homedir(), env = process.env) {
  return path.join(homeDirectory(home, env), 'remote-controller', 'device.json');
}

export function readDeviceIdentity(home = os.homedir(), env = process.env) {
  try {
    const file = deviceIdentityPath(home, env);
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value?.schema !== DEVICE_IDENTITY_SCHEMA || !isDeviceInstanceId(String(value.instanceId || ''))) return null;
    return {
      schema: DEVICE_IDENTITY_SCHEMA,
      instanceId: String(value.instanceId),
      hostOrigin: String(value.hostOrigin || ''),
      name: String(value.name || os.hostname()).slice(0, 120),
      createdAt: value.createdAt || null,
      updatedAt: value.updatedAt || null,
    };
  } catch {
    return null;
  }
}

export function writeDeviceIdentity(identity = {}, home = os.homedir(), env = process.env) {
  const instanceId = String(identity.instanceId || identity.instance_id || '').trim();
  if (!isDeviceInstanceId(instanceId)) throw new Error('agentsam_device_identity_invalid');
  const file = deviceIdentityPath(home, env);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  const previous = readDeviceIdentity(home, env);
  const now = new Date().toISOString();
  const value = {
    schema: DEVICE_IDENTITY_SCHEMA,
    instanceId,
    hostOrigin: String(identity.hostOrigin || previous?.hostOrigin || ''),
    name: String(identity.name || identity.hostname || previous?.name || os.hostname()).slice(0, 120),
    createdAt: previous?.createdAt || now,
    updatedAt: now,
  };
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  return file;
}
