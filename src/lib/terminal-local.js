/**
 * Local terminal surface discovery (ExecOS profiles + machine identity).
 * Complements remote /api/sdk/context terminal projection — whoami must not
 * claim terminal.available=false when paired devices exist on this machine.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readDeviceIdentity } from '../remote-control/device-identity.js';
import { readMachineConfig, listMachineConfigs } from '../remote-control/machine-connection.js';
import { collectMachineIdentity, normalizeTerminalPlatform } from './terminal/machine-identity.js';

function clean(value) {
  return value == null ? '' : String(value).trim();
}
// Identity alignment with terminal_instances: one machine, one identity.
// Display hostname preserved as reported (Sams-iMac.local is real mDNS);
// only the matching key lowercases and strips .local. darwin -> macos.
export function displayHostname(value) { return clean(value) || null; }
export function normalizeHostname(value) { return hostnameMatchKey(value); }
export function hostnameMatchKey(value) {
  const h = clean(value).toLowerCase().replace(/\.local$/, '');
  return h || null;
}
export function normalizePlatform(value) {
  const p = clean(value).toLowerCase();
  return normalizeTerminalPlatform(p);
}

function homeDirectory(options = {}) {
  return path.resolve(
    clean(options.home)
    || clean(options.env?.HOME)
    || clean(options.env?.USERPROFILE)
    || os.homedir(),
  );
}

function parseEnvFile(filePath) {
  const out = {};
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  } catch {
    /* ignore */
  }
  return out;
}

function listExecosProfiles(options = {}) {
  const dir = path.join(homeDirectory(options), '.execos', 'profiles');
  if (!fs.existsSync(dir)) return [];
  const rows = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.env')) continue;
    const full = path.join(dir, name);
    const env = parseEnvFile(full);
    const instanceId = clean(env.IAM_INSTANCE_ID) || path.basename(name, '.env');
    rows.push({
      id: instanceId,
      instance_id: instanceId,
      name: instanceId,
      kind: 'local_device',
      provider: 'execos',
      compute_provider: 'execos',
      status: clean(env.AGENTSAM_BRIDGE_KEY) || clean(env.IAM_CONNECTION_KEY) ? 'paired' : 'profile',
      hostname: null,
      platform: normalizePlatform(process.platform),
      arch: process.arch === 'arm64' ? 'arm64' : process.arch,
      hw_model: null,
      active_connection_count: clean(env.IAM_CONNECTION_ID) ? 1 : 0,
      default_connection_id: clean(env.IAM_CONNECTION_ID) || null,
      last_seen_at: null,
      last_seen_at_iso: null,
      source: 'execos_profile',
      profile_path: full,
      public_url: clean(env.TUNNEL_URL) || null,
      endpoint_url: clean(env.TUNNEL_URL) || null,
      connection_id: clean(env.IAM_CONNECTION_ID) || null,
      account_id: clean(env.IAM_ACCOUNT_ID) || null,
    });
  }
  return rows;
}

/**
 * @returns {Promise<{ available: boolean, instances: object[], connections: object[], local: object }>}
 */
export async function collectLocalTerminalContext(options = {}) {
  const identity = await (options.collectIdentity || collectMachineIdentity)();
  const profiles = listExecosProfiles(options);
  const device = readDeviceIdentity(homeDirectory(options), options.env || process.env);
  const pairings = listMachineConfigs(homeDirectory(options), options.env || process.env);
  const pairing = readMachineConfig(homeDirectory(options), options.env || process.env);
  // Every pairing on this computer is a selectable local instance/connection,
  // not just the default mirrored to machine.json.
  for (const record of pairings) {
    if (!record.instanceId || profiles.some(row=>row.instance_id===record.instanceId && row.connection_id===record.connectionId)) continue;
    profiles.push({id:record.instanceId,instance_id:record.instanceId,name:device?.name || identity.hostname,kind:'local_device',
      provider:'agentsamd',status:'local_identity',source:'stable_machine_identity',connection_id:record.connectionId,
      endpoint_url:record.endpointUrl || null});
  }
  const instanceId = pairing?.instanceId || device?.instanceId || null;
  if (instanceId && !profiles.some(row=>row.instance_id===instanceId)) {
    profiles.push({id:instanceId,instance_id:instanceId,name:device?.name || identity.hostname,kind:'local_device',
      provider:'agentsamd',status:'local_identity',source:'stable_machine_identity',connection_id:pairing?.instanceId===instanceId?pairing.connectionId:null,
      endpoint_url:pairing?.instanceId===instanceId?pairing.endpointUrl:null});
  }
  const instances = profiles.map((row) => ({
    ...row,
    hostname: row.hostname || identity.hostname || null,
    hostname_key: hostnameMatchKey(row.hostname || identity.hostname),
    hw_model: row.hw_model || identity.model || null,
    arch: row.arch || identity.arch || null,
    platform: normalizePlatform(row.platform || identity.platform),
    daemon_implementation: row.daemon_implementation || null,
    spawn_level: row.spawn_level || 'host',
  }));

  const connections = profiles
    .filter((row) => row.connection_id)
    .map((row) => ({
      id: row.connection_id,
      connection_id: row.connection_id,
      instance_id: row.instance_id,
      name: row.name,
      kind: 'local_device',
      provider: 'execos',
      compute_provider: 'execos',
      transport: 'tunnel',
      transport_provider: 'cloudflare_tunnel',
      endpoint_url: row.endpoint_url,
      route_hostname: null,
      public_url: row.public_url,
      is_active: row.source === 'execos_profile' ? true : null,
      is_default: row.source === 'execos_profile' ? true : null,
      health_status: row.source === 'stable_machine_identity' ? 'unverified' : 'local_profile',
      last_seen_at: null,
      last_seen_at_iso: null,
      source: row.source || 'execos_profile',
    }));

  return {
    available: instances.length > 0 || Boolean(identity?.hostname),
    instances,
    connections,
    local: {
      instance_id: instanceId,
      hostname: identity.hostname || null,
      hostname_key: hostnameMatchKey(identity.hostname),
      platform: normalizePlatform(identity.platform),
      arch: identity.arch || null,
      hw_model: identity.model || null,
      execos_profiles: profiles.length,
    },
  };
}

// Server-known fields win; a local profile only fills what the server did not report.
const definedOnly = (row = {}) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined));

/**
 * Merge remote SDK context terminal with local ExecOS/machine discovery.
 * Local paired devices must remain visible even when remote context is empty.
 * When both sides know an instance, the account's server record is authoritative:
 * a stale ~/.execos profile must not overwrite provider, status, last-seen or
 * connection counts.
 */
export function mergeTerminalContexts(remote = {}, local = {}) {
  const byInstance = new Map();
  for (const row of remote?.instances || []) {
    const id = row?.id || row?.instance_id;
    if (id) byInstance.set(id, { ...row, source: row.source || 'remote' });
  }
  for (const row of local?.instances || []) {
    const id = row?.id || row?.instance_id;
    if (!id) continue;
    if (!byInstance.has(id)) byInstance.set(id, row);
    else byInstance.set(id, { ...row, ...definedOnly(byInstance.get(id)), source: 'merged' });
  }

  const byConnection = new Map();
  for (const row of remote?.connections || []) {
    const id = row?.id || row?.connection_id;
    if (id) byConnection.set(id, { ...row, source: row.source || 'remote' });
  }
  for (const row of local?.connections || []) {
    const id = row?.id || row?.connection_id;
    if (!id) continue;
    if (!byConnection.has(id)) byConnection.set(id, row);
  }

  const instances = [...byInstance.values()];
  const connections = [...byConnection.values()];
  return {
    available: remote?.available === true || local?.available === true || instances.length > 0,
    instances,
    connections,
    local: local?.local || null,
  };
}
