/**
 * AgentSam Remote Control lifecycle.
 *
 * One user-facing command owns the existing setup/pairing, agentsamd service,
 * and optional user-selected network transport. It does not provision a new
 * Worker, registry, credential system, or execution provider.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { confirm, isCancel } from '@clack/prompts';
import { runSetupRuntime } from './setup.js';
import { runRuntime, probeAgentsamd } from './runtime.js';
import { runConnect, runDisconnect } from './runtime-connect.js';
import { findMachineConnection, readMachineConfig, removeMachineConfig, reportMachine } from '../lib/machine-connection.js';
import { isDeviceInstanceId, readDeviceIdentity, writeDeviceIdentity } from '../lib/device-identity.js';
import { readAccountSession } from '../lib/account-session.js';
import { authenticateViaBrowser, resolveAccountAuthority } from '../lib/auth.js';
import { resolveLocalStudioHostOrigin, resolvePlatformAccountIssuer } from '../lib/app-authority.js';
import { studioRequest } from '../lib/studio-client.js';
import { TUNNEL_PROVIDERS } from '../tunnel/providers.js';

const execFileAsync = promisify(execFile);
const line = (write, value = '') => write(`${value}\n`);

function stateRoot(home = os.homedir(), env = process.env) {
  const override = String(env?.AGENTSAM_HOME || '').trim();
  return override ? path.resolve(override) : path.join(home, '.agentsam');
}

export function managedTunnelStatePath(home = os.homedir(), env = process.env) {
  return path.join(stateRoot(home, env), 'remote-controller', 'tunnel.json');
}

function readManagedTunnel(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value?.schema !== 'agentsam.remote-tunnel.v1' ||
        !Number.isInteger(value.pid) || value.pid <= 0 ||
        !TUNNEL_PROVIDERS.some((provider) => provider.bin === value.bin)) return null;
    return value;
  } catch {
    return null;
  }
}

async function processCommand(pid) {
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 5000 });
    return String(stdout || '').trim();
  }
  const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'args='], { timeout: 5000 });
  return String(stdout || '').trim();
}

function matchesManagedProcess(state, command, platform = process.platform) {
  const expectedBin = path.basename(state.bin).toLowerCase();
  const tokens = String(command || '').split(/\s+/).filter(Boolean);
  const binaryMatches = platform === 'win32'
    ? String(command || '').toLowerCase().includes('"' + expectedBin + '.exe"') ||
      String(command || '').toLowerCase().includes('"' + expectedBin + '"')
    : tokens.some((token) => path.basename(token).toLowerCase() === expectedBin);
  const argsMatch = platform === 'win32' ||
    (state.args || []).every((arg) => String(command || '').includes(String(arg)));
  return binaryMatches && argsMatch;
}

async function inspectManagedTunnel(file, { platform = process.platform, processCommandImpl = processCommand } = {}) {
  const state = readManagedTunnel(file);
  if (!state) return { running: false };
  try {
    const command = await processCommandImpl(state.pid);
    if (!matchesManagedProcess(state, command, platform)) {
      return { running: false, stale: true, provider: state.provider, pid: state.pid };
    }
    return { running: true, provider: state.provider, pid: state.pid, address: state.address || null };
  } catch {
    return { running: false, stale: true, provider: state.provider, pid: state.pid };
  }
}

export async function stopManagedTunnel(file, { platform = process.platform, kill = process.kill, processCommandImpl = processCommand } = {}) {
  const state = readManagedTunnel(file);
  if (!state) {
    try { fs.unlinkSync(file); } catch { /* absent or stale */ }
    return { found: false, stopped: false };
  }

  let command = '';
  try {
    command = await processCommandImpl(state.pid);
  } catch {
    try { fs.unlinkSync(file); } catch { /* stale state */ }
    return { found: true, stopped: false, stale: true, pid: state.pid };
  }

  if (!matchesManagedProcess(state, command, platform)) {
    try { fs.unlinkSync(file); } catch { /* stale or replaced process */ }
    return { found: true, stopped: false, stale: true, pid: state.pid };
  }

  try {
    if (platform === 'win32') {
      await execFileAsync('taskkill', ['/PID', String(state.pid), '/T', '/F'], { timeout: 10000 });
    } else {
      kill(state.pid, 'SIGTERM');
    }
  } catch (error) {
    if (error?.code !== 'ESRCH') return { found: true, stopped: false, pid: state.pid, error: error.message };
  }
  try { fs.unlinkSync(file); } catch { /* tunnel session may remove it */ }
  return { found: true, stopped: true, pid: state.pid, provider: state.provider };
}

function parseRemoteArgs(argv = []) {
  const helpRequested = argv.includes('--help') || argv.includes('-h');
  const args = helpRequested ? [] : [...argv];
  const first = args[0] || '';
  const command = helpRequested ? 'help' : (first && !first.startsWith('-') ? args.shift() : 'start');
  const flags = {
    yes: false, json: false, dryRun: false, localOnly: false, logout: false,
    server: '', name: '', instanceId: '', runtimeName: '', lane: 'local', substrate: 'host',
    via: '', target: '', address: '', port: '', remotePort: '',
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--yes' || arg === '-y') flags.yes = true;
    else if (arg === '--logout') flags.logout = true;
    else if (arg === '--json') flags.json = true;
    else if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--local-only') flags.localOnly = true;
    else if (arg === '--server' || arg === '--host') flags.server = String(args[++i] || '').trim();
    else if (arg === '--instance-id' || arg === '--runtime-name') {
      const value = String(args[++i] || '').trim();
      if (!value || value.startsWith('-')) throw new Error(`${arg} requires a value`);
      if (arg === '--instance-id') flags.instanceId = value;
      else flags.runtimeName = value;
    }
    else if (arg === '--name') flags.name = String(args[++i] || '').trim();
    else if (arg === '--lane') flags.lane = String(args[++i] || '').trim().toLowerCase();
    else if (arg === '--substrate') flags.substrate = String(args[++i] || '').trim().toLowerCase();
    else if (arg === '--via') flags.via = String(args[++i] || '').trim().toLowerCase();
    else if (arg === '--target') flags.target = String(args[++i] || '').trim();
    else if (arg === '--address') flags.address = String(args[++i] || '').trim();
    else if (arg === '--port') flags.port = String(args[++i] || '').trim();
    else if (arg === '--remote-port') flags.remotePort = String(args[++i] || '').trim();
    else throw new Error(`unknown remote option: ${arg}`);
  }
  if (command === 'logout') flags.logout = true;
  if (!['start', 'status', 'stop', 'doctor', 'disconnect', 'logout', 'help'].includes(command)) {
    throw new Error(`unknown remote command: ${command}`);
  }
  if (flags.instanceId && !isDeviceInstanceId(flags.instanceId)) throw new Error('Invalid machine instance ID.');
  if ((flags.instanceId || flags.runtimeName) && (command !== 'start' || flags.logout)) {
    throw new Error('--instance-id and --runtime-name are only available when starting Remote Control.');
  }
  if (!['local', 'remote', 'sandbox'].includes(flags.lane)) throw new Error('remote lane must be local, remote, or sandbox');
  if (!['host', 'vm', 'container', 'sandbox'].includes(flags.substrate)) throw new Error('remote substrate must be host, vm, container, or sandbox');
  if (flags.lane === 'sandbox' && flags.substrate === 'host') throw new Error('Sandbox execution requires a container, VM, or sandbox substrate.');
  if (flags.localOnly && flags.via) throw new Error('--local-only cannot be combined with --via');
  if (flags.via && flags.via !== 'local' && flags.via !== 'url' && !TUNNEL_PROVIDERS.some((provider) => provider.id === flags.via)) {
    throw new Error(`unknown remote transport "${flags.via}"; choose local, url, ${TUNNEL_PROVIDERS.map((provider) => provider.id).join(', ')}`);
  }
  if (flags.via === 'url' && !/^https:\/\//i.test(flags.address)) throw new Error('--via url requires --address https://…');
  if (flags.via === 'ssh' && !flags.target) throw new Error('--via ssh requires --target user@server');
  return { command, flags };
}

function setupArgs(flags, yes, instanceId = flags.instanceId) {
  const args = [];
  if (yes) args.push('--yes');
  if (flags.server) args.push('--host', flags.server);
  if (flags.name) args.push('--name', flags.name);
  if (instanceId) args.push('--instance-id', instanceId);
  if (flags.runtimeName) args.push('--runtime-name', flags.runtimeName);
  if (flags.lane) args.push('--lane', flags.lane);
  if (flags.substrate) args.push('--substrate', flags.substrate);
  if (flags.json) args.push('--json');
  if (flags.dryRun) args.push('--dry-run');
  return args;
}

function connectArgs(flags) {
  const args = [];
  if (flags.via) args.push('--via', flags.via);
  else if (flags.localOnly) args.push('--via', 'local');
  if (flags.address) args.push('--address', flags.address);
  if (flags.target) args.push('--target', flags.target);
  if (flags.port) args.push('--port', flags.port);
  if (flags.remotePort) args.push('--remote-port', flags.remotePort);
  if (flags.yes) args.push('--yes');
  if (flags.json) args.push('--json');
  return args;
}

async function remoteSnapshot({ home, env, fetchImpl, authorityLoader, root, readConfig, probeRuntime, requestStudio, processCommandImpl, platform }) {
  const config = readConfig(home, env);
  const local = await probeRuntime({ env });
  const managedPath = managedTunnelStatePath(home, env);
  const tunnel = await inspectManagedTunnel(managedPath, { platform, processCommandImpl });
  let machine = null;
  let serverError = null;

  if (config) {
    const session = readAccountSession({ env, home });
    const hostOrigin = config.server || session?.host_origin || resolveLocalStudioHostOrigin({ root });
    try {
      const result = await requestStudio('/api/machines', {
        method: 'GET', env, home, fetchImpl, authorityLoader,
        authorityMode: 'account', hostOrigin, root,
      });
      const rows = result?.machines || [];
      const row = findMachineConnection(rows, config.connectionId);
      if (row) {
        machine = {
          connection_id: row.connectionId || row.connection_id,
          instance_id: row.instanceId || row.instance_id || null,
          name: row.name || null,
          status: row.status || null,
          transport: row.transport || null,
          endpoint_url: row.endpointUrl || row.endpoint_url || null,
          is_active: Boolean(row.isActive ?? row.is_active),
          is_default: Boolean(row.isDefault ?? row.is_default),
          last_seen_at: row.lastSeenAt || row.last_seen_at || null,
        };
      } else {
        serverError = 'paired_machine_not_visible_to_account';
      }
    } catch (error) {
      serverError = error?.message || String(error);
    }
  }

  return {
    schema: 'agentsam.remote-controller.status.v1',
    running: Boolean(local.ok),
    local_runtime: { ok: Boolean(local.ok), url: local.url || null, error: local.error || null },
    pairing: config ? {
      connected: true,
      server: config.server,
      connection_id: config.connectionId,
      instance_id: config.instanceId,
    } : { connected: false },
    machine,
    remote_access: {
      configured: Boolean(machine?.is_active && machine?.endpoint_url),
      endpoint_url: machine?.endpoint_url || null,
      transport: machine?.transport || null,
      status: machine?.is_active && machine?.endpoint_url ? 'endpoint_registered' : config ? 'paired_only' : 'not_paired',
    },
    managed_tunnel: tunnel,
    server_error: serverError,
  };
}

async function ensureRemoteAccountAuthority({ options, env, home, hostOrigin, write }) {
  const authorityLoader = options.authorityLoader || resolveAccountAuthority;
  let authority = await authorityLoader({ env, home, fetchImpl: options.fetchImpl });
  if (authority?.value) return authority;

  line(write, 'No saved AgentSam account session. Opening browser authorization…');
  const authenticate = options.authenticateViaBrowserImpl || authenticateViaBrowser;
  await authenticate({
    env,
    home,
    hostOrigin,
    issuer: resolvePlatformAccountIssuer(env),
    input: options.input,
    output: options.output,
    openImpl: options.openImpl,
    promptToOpenUrlImpl: options.promptToOpenUrlImpl,
    fetchImpl: options.fetchImpl,
  });
  authority = await authorityLoader({ env, home, fetchImpl: options.fetchImpl });
  if (!authority?.value) throw new Error(authority?.error || 'agentsam_account_authorization_failed');
  return authority;
}

export async function runRemote(argv = [], options = {}) {
  const write = options.write || ((value) => process.stdout.write(value));
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const parsed = parseRemoteArgs(argv);
  const { command, flags } = parsed;
  const runSetup = options.runSetupRuntimeImpl || runSetupRuntime;
  const runConnectImpl = options.runConnectImpl || runConnect;
  const runRuntimeImpl = options.runRuntimeImpl || runRuntime;
  const runDisconnectImpl = options.runDisconnectImpl || runDisconnect;
  const readConfig = options.readMachineConfigImpl || readMachineConfig;
  const probeRuntime = options.probeAgentsamdImpl || probeAgentsamd;
  const requestStudio = options.studioRequestImpl || studioRequest;
  const report = options.reportMachineImpl || reportMachine;
  const statePath = options.managedTunnelStatePath || managedTunnelStatePath(home, env);

  if (command === 'help') {
    line(write, 'AgentSam Remote Control');
    line(write, '');
    line(write, '  npx @inneranimalmedia/agentsam-rc@latest remote start [--via cloudflare|tailscale|ngrok|ssh|url] [--local-only]');
    line(write, '  npx @inneranimalmedia/agentsam-rc@latest remote status [--json]');
    line(write, '  npx @inneranimalmedia/agentsam-rc@latest remote doctor [--json]');
    line(write, '  npx @inneranimalmedia/agentsam-rc@latest remote stop');
    line(write, '  npx @inneranimalmedia/agentsam-rc@latest remote --logout');
    line(write, '');
    line(write, '  --instance-id <id>     Attach to a machine already registered to your account.');
    line(write, '  --runtime-name <name>  Pair an additional runtime on that machine.');
    line(write, '  remote opens browser sign-in when needed, pairs this machine, and starts agentsamd.');
    line(write, '  stop keeps the pairing; --logout revokes server credentials and removes local secrets.');
    return 0;
  }

  if (flags.logout || command === 'logout') {
    const config = await readConfig(home, env);
    const savedIdentity = readDeviceIdentity(home, env);
    const instanceId = config?.instanceId || config?.instance_id || savedIdentity?.instanceId || '';
    if (instanceId) {
      writeDeviceIdentity({ instanceId, name: savedIdentity?.name || os.hostname() }, home, env);
    }

    const hostOrigin = String(config?.server || readAccountSession({ env, home })?.host_origin || resolveLocalStudioHostOrigin({ root: options.root })).trim().replace(/\/+$/, '');
    if (config?.connectionId) {
      await ensureRemoteAccountAuthority({ options, env, home, hostOrigin, write });
      try {
        await requestStudio(`/api/machines/${encodeURIComponent(config.connectionId)}/revoke`, {
          method: 'POST', body: {}, env, home,
          fetchImpl: options.fetchImpl,
          authorityLoader: options.authorityLoader,
          authorityMode: 'account',
          hostOrigin,
          root: options.root,
        });
      } catch (error) {
        line(write, `Could not revoke this device on AgentSam: ${error?.message || error}`);
        line(write, 'Local credentials were kept so you can retry logout.');
        return 2;
      }
      line(write, `Server-side device credentials revoked: ${config.connectionId}`);
    } else if (instanceId) {
      line(write, 'There is no local pairing to revoke. Revoke the individual connection from AgentSam if needed.');
    }

    const tunnel = await stopManagedTunnel(statePath, {
      platform: options.platform, kill: options.killProcess, processCommandImpl: options.processCommandImpl,
    });
    if (tunnel.error) line(write, `Tunnel stop warning: ${tunnel.error}`);
    let runtimeCode = 0;
    try {
      const stopped = await runRuntimeImpl(['stop'], { ...options, write, env, home });
      runtimeCode = typeof stopped === 'number' ? stopped : (stopped?.ok === false ? 2 : 0);
    } catch (error) {
      runtimeCode = 2;
      line(write, `Runtime stop warning: ${error?.message || error}`);
    }
    (options.removeMachineConfigImpl || removeMachineConfig)(home, env);
    line(write, 'Local machine credentials removed. Your AgentSam account session remains signed in.');
    if (instanceId) line(write, `Stable device identity retained for future pairing: ${instanceId}`);
    return runtimeCode;
  }

  if (command === 'start') {
    if (!interactive && !flags.yes && !flags.dryRun) {
      line(write, 'Non-interactive start requires --yes. Use --dry-run to inspect the setup plan.');
      return 1;
    }
    if (!interactive && !flags.via && !flags.localOnly && !flags.dryRun) {
      line(write, 'Non-interactive start must choose a transport: --via <provider> or --local-only.');
      return 1;
    }
    if (flags.yes && !flags.via && !flags.localOnly && !flags.dryRun) {
      line(write, 'Choose remote access explicitly with --via <provider>, or use --local-only.');
      return 1;
    }

    if (flags.dryRun) return runSetup(setupArgs(flags, false), { ...options, write, env, home });

    if (!flags.yes) {
      const planCode = await runSetup([...setupArgs(flags, false), '--dry-run'], { ...options, write, env, home });
      if (planCode !== 0) return planCode;
      const approve = options.confirmFn || confirm;
      const accepted = await approve({
        message: 'Install or start the AgentSam machine runtime and pair it with this account?',
        initialValue: false,
      });
      if (isCancel(accepted) || accepted !== true) {
        line(write, 'Cancelled. No runtime changes were made.');
        return 0;
      }
    }

    const existingConfig = await readConfig(home, env);
    const savedIdentity = readDeviceIdentity(home, env);
    const hostOrigin = String(flags.server || existingConfig?.server || readAccountSession({ env, home })?.host_origin || resolveLocalStudioHostOrigin({ root: options.root })).trim().replace(/\/+$/, '');
    await ensureRemoteAccountAuthority({ options, env, home, hostOrigin, write });
    const instanceId = flags.instanceId || existingConfig?.instanceId || existingConfig?.instance_id || savedIdentity?.instanceId || '';
    const setupCode = await runSetup(setupArgs(flags, true, instanceId), { ...options, write, env, home });
    if (setupCode !== 0) return setupCode;
    const pairedConfig = await readConfig(home, env);
    if (pairedConfig?.instanceId || pairedConfig?.instance_id) {
      writeDeviceIdentity({ instanceId: pairedConfig.instanceId || pairedConfig.instance_id, name: flags.name || savedIdentity?.name || os.hostname() }, home, env);
      line(write, `Device identity  ${pairedConfig.instanceId || pairedConfig.instance_id}`);
    }

    const args = connectArgs(flags);
    const connectCode = await runConnectImpl(args, {
      ...options, write, env, home, interactive,
      managedTunnelStatePath: statePath,
    });
    return connectCode || 0;
  }

  if (command === 'status' || command === 'doctor') {
    const status = await remoteSnapshot({
      home, env,
      fetchImpl: options.fetchImpl,
      authorityLoader: options.authorityLoader,
      root: options.root,
      readConfig,
      probeRuntime,
      requestStudio,
      processCommandImpl: options.processCommandImpl,
      platform: options.platform,
    });
    if (flags.json) write(`${JSON.stringify(status, null, 2)}\n`);
    else {
      line(write, '');
      line(write, 'AgentSam Remote Control');
      line(write, `  Local runtime  ${status.local_runtime.ok ? 'running' : 'stopped'}`);
      line(write, `  Pairing        ${status.pairing.connected ? status.pairing.connection_id : 'not connected'}`);
      line(write, `  AgentSam host  ${status.pairing.server || '—'}`);
      line(write, `  Remote access  ${status.remote_access.status}`);
      if (status.remote_access.endpoint_url) line(write, `  Endpoint       ${status.remote_access.endpoint_url}`);
      if (status.managed_tunnel.running) line(write, `  Tunnel         ${status.managed_tunnel.provider} · pid ${status.managed_tunnel.pid}`);
      if (status.server_error) line(write, `  Server check   unavailable · ${status.server_error}`);
      line(write, '');
    }
    if (command === 'doctor') return status.local_runtime.ok && status.pairing.connected && status.remote_access.configured ? 0 : 2;
    return 0;
  }

  if (command === 'stop') {
    const tunnel = await stopManagedTunnel(statePath, { platform: options.platform, kill: options.killProcess, processCommandImpl: options.processCommandImpl });
    let stopFailed = Boolean(tunnel.error);
    if (tunnel.stopped) line(write, 'Stopped ' + tunnel.provider + ' tunnel (pid ' + tunnel.pid + ').');
    else if (tunnel.stale) line(write, 'Removed stale tunnel process state.');
    else if (tunnel.error) line(write, 'Could not stop the managed tunnel: ' + tunnel.error);
    const config = readConfig(home, env);
    if (config) {
      try {
        await report(config, { tunnel: null, fetch: options.fetchImpl || options.fetch || fetch });
        line(write, 'Cleared the registered remote endpoint.');
      } catch (error) {
        stopFailed = true;
        line(write, 'Could not clear the remote endpoint: ' + (error?.message || error));
      }
    }
    const code = await runRuntimeImpl(['stop'], { ...options, write, env, home });
    const runtimeCode = typeof code === 'number' ? code : (code?.ok === false ? 2 : 0);
    return runtimeCode || (stopFailed ? 2 : 0);
  }

  if (command === 'disconnect') {
    const stopCode = await runRemote(['stop'], options);
    if (stopCode !== 0) return stopCode;
    return runDisconnectImpl(['--yes'], { ...options, write, env, home });
  }

  return 0;
}
