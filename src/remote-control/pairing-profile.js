/** A local namespace for exactly one hosted account/device/runtime pairing.
 * No hostname, email or local UUID acts as authority. The server owns instance IDs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { machineConfigPath, readMachineConfig } from './machine-connection.js';

const root = (home, env) => path.join(path.dirname(machineConfigPath(home, env)), 'remote-controller', 'profiles');
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
// Separate explicit identity logins without deriving authority from an email or
// replacing the default browser session. The existing session API still owns storage.
export function pairingAuthHome({ home = os.homedir(), env = process.env, hostOrigin, accountId }) {
  return path.join(path.dirname(machineConfigPath(home, env)), 'remote-controller', 'auth', digest([hostOrigin, accountId]));
}

const keyFor = ({ hostOrigin, accountId, instanceId = '', runtimeName = '', connectionId = '' }) => digest([hostOrigin, accountId, instanceId, runtimeName, connectionId]);
const matchesScope = (scope, query) => scope.hostOrigin === query.hostOrigin && scope.accountId === query.accountId && scope.runtimeName === (query.runtimeName || '');
const descriptor = (dir) => path.join(dir, 'profile.json');

function profileAt(dir, home, env, query) {
  try {
    const st = fs.lstatSync(descriptor(dir));
    if (!st.isFile() || (process.platform !== 'win32' && st.mode & 0o077)) return null;
    const profile = JSON.parse(fs.readFileSync(descriptor(dir), 'utf8'));
    if (!matchesScope(profile, query) || path.basename(dir) !== keyFor(profile) || !Number.isInteger(profile.port) || profile.port < 1024 || profile.port > 65535) return null;
    const scopedEnv = { ...env, AGENTSAM_HOME: dir, AGENTSAMD_LISTEN: '127.0.0.1:' + profile.port, AGENTSAM_RC_PROFILE: path.basename(dir), AGENTSAM_RC_BASE_HOME: env.AGENTSAM_HOME || '' };
    const config = readMachineConfig(home, scopedEnv);
    // A descriptor cannot make another account's stored credentials usable.
    if (config && (config.server !== profile.hostOrigin || config.accountId !== profile.accountId || (profile.connectionId && config.connectionId !== profile.connectionId))) return null;
    const instanceId = config?.instanceId || profile.instanceId || '';
    return { env: scopedEnv, profile, instanceId, config };
  } catch { return null; }
}

export function hasPairingProfiles(home = os.homedir(), env = process.env) {
  try { return fs.readdirSync(root(home, env), { withFileTypes: true }).some(e => e.isDirectory() && /^[a-f0-9]{24}$/.test(e.name)); }
  catch { return false; }
}

export function findPairingProfile({ home = os.homedir(), env = process.env, ...query }) {
  let profiles;
  try { profiles = fs.readdirSync(root(home, env), { withFileTypes: true }); } catch { return null; }
  const candidates = profiles.filter(e => e.isDirectory() && /^[0-9a-f]{24}$/.test(e.name))
    .map(e => profileAt(path.join(root(home, env), e.name), home, env, query)).filter(Boolean)
    .filter(p => query.instanceId ? p.instanceId === query.instanceId : Boolean(p.config));
  if (query.connectionId) return candidates.find(p => p.config?.connectionId === query.connectionId || (!p.config && p.profile.connectionId === query.connectionId)) || null;
  if (candidates.length > 1) throw new Error('Several local AgentSam device pairings match this account. Select the exact device with --instance-id.');
  return candidates[0] || null;
}

// Read-only local status when the authority is unreachable. Never use this
// to authorize an operation, refresh, revoke, or choose between accounts.
export function findUnambiguousLocalStatusProfile({ home = os.homedir(), env = process.env, hostOrigin }) {
  let entries;
  try { entries = fs.readdirSync(root(home, env), { withFileTypes: true }); } catch { return null; }
  const matches = entries.filter(e => e.isDirectory() && /^[a-f0-9]{24}$/.test(e.name)).map(e => {
    const dir = path.join(root(home, env), e.name);
    try {
      const scope = JSON.parse(fs.readFileSync(descriptor(dir), 'utf8'));
      if (scope.hostOrigin !== hostOrigin || !scope.accountId) return null;
      return profileAt(dir, home, env, scope);
    } catch { return null; }
  }).filter(p => p?.config);
  return matches.length === 1 ? matches[0] : null;
}

async function freePort() {
  const server = net.createServer();
  return await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

export async function createPairingProfile({ home = os.homedir(), env = process.env, hostOrigin, accountId, instanceId = '', runtimeName = '', connectionId = '' } = {}) {
  if (!hostOrigin || !accountId) throw new Error('AgentSam must verify the account before creating local pairing state.');
  const query = { hostOrigin, accountId, instanceId, runtimeName, connectionId };
  const dir = path.join(root(home, env), keyFor(query));
  const previous = profileAt(dir, home, env, query);
  if (previous) return previous;
  const base = root(home, env);
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const lockPath = path.join(base, '.allocate.lock');
  let lock;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { lock = fs.openSync(lockPath, 'wx', 0o600); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  if (lock === undefined) throw new Error('Another local AgentSam pairing is being prepared. Try again.');
  try {
    const concurrent = profileAt(dir, home, env, query);
    if (concurrent) return concurrent;
    // Dormant profiles still reserve their listeners. An OS-assigned free
    // port can otherwise be allocated to two profiles before either starts.
    const reserved = new Set([18765, Number(String(env.AGENTSAMD_LISTEN || '').split(':').at(-1))]);
    for (const child of fs.readdirSync(base, { withFileTypes: true })) {
      if (!child.isDirectory() || !/^[a-f0-9]{24}$/.test(child.name)) continue;
      try { reserved.add(JSON.parse(fs.readFileSync(descriptor(path.join(base, child.name)), 'utf8')).port); } catch { /* incomplete descriptor */ }
    }
    let port;
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const candidate = await freePort();
      if (!reserved.has(candidate)) { port = candidate; break; }
    }
    if (!port) throw new Error('No available listener for this AgentSam pairing.');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const profile = { ...query, port };
    fs.writeFileSync(descriptor(dir), JSON.stringify(profile) + '\n', { mode: 0o600, flag: 'wx' });
    const result = profileAt(dir, home, env, query);
    if (!result) throw new Error('The selected AgentSam profile is invalid; existing local credentials were preserved.');
    return result;
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}
