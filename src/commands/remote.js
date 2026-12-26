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
import { confirm, isCancel, select, text } from '@clack/prompts';
import { runSetupRuntime } from './setup.js';
import { runRuntime, probeAgentsamd } from './runtime.js';
import { runConnect, runDisconnect } from './runtime-connect.js';
import { readMachineConfig, listMachineConfigs, removeMachineConfig, connectionConfigPath, machineConfigPath, reportMachine, normalizeServer, findMachineConnection } from '../remote-control/machine-connection.js';
import { readAccountSession, saveAccountSession } from '../lib/account-session.js';
import { readDeviceIdentity, writeDeviceIdentity, deviceIdentityPath, isDeviceInstanceId } from '../remote-control/device-identity.js';
import { createPairingProfile, findPairingProfile, pairingAuthHome, hasPairingProfiles, findUnambiguousLocalStatusProfile } from '../remote-control/pairing-profile.js';
import { renderRemoteBanner } from '../ui/cli/remote-banner.js';
import { colorEnabled } from '../ui/cli/terminal.js';
import { renderRemoteIdentity, createRemoteStyle, createDedupedWriter } from '../remote-control/presentation.js';
import { createRemoteShutdown } from '../remote-control/shutdown.js';
import { writeRemoteReport } from '../remote-control/report.js';
import { verifyExecutionReadiness, verifyInboundExecution, readinessDiagnostic, verifyPresence } from '../remote-control/readiness.js';
import { authenticateViaLocalStudio, resolveAccountAuthority } from '../lib/auth.js';
import { resolveLocalStudioHostOrigin } from '../lib/app-authority.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { enrollDevice } from '../remote-control/device-enrollment.js';
import { refreshConnectionCredential, refreshCredentialForInstance, startCredentialRefresh, localCredentialRefreshStatus, knownLocalPairings } from '../remote-control/credential-refresh.js';
import { TUNNEL_PROVIDERS } from '../tunnel/providers.js';
import { usageError, processError } from '../errors/index.js';
import { assertExecutionLane } from '../lib/setup/execution-lane.js';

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
  // Bare `remote` (and flags-only, e.g. `remote --debug`) starts/connects.
  // --logout/--report are command-level spellings, not start flags.
  let command = helpRequested ? 'help' : (args[0] || 'start');
  if (!helpRequested && command.startsWith('-') && command !== '--logout' && command !== '--report') command = 'start';
  else if (!helpRequested) args.shift();
  const resolvedCommand = command === '--logout' ? 'logout' : command === '--report' ? 'report' : command;
  const flags = {
    yes: false, json: false, dryRun: false, localOnly: false,
    server: '', name: '', instanceId: '', runtimeName: '', pairCode: '', lane: 'local', substrate: 'host',
    via: '', target: '', address: '', port: '', remotePort: '',
    // Shared global-flag contract (Agent 3 owns the canonical parser; RC
    // accepts and honors the same spellings, never invents new ones).
    quiet: false, verbose: false, debug: false, noColor: false,
    nonInteractive: false, profile: '', account: '', connection: '', cwd: '', timeout: '',
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--yes' || arg === '-y') flags.yes = true;
    else if (arg === '--json') flags.json = true;
    else if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--local-only') flags.localOnly = true;
    else if (arg === '--forget-device') flags.forgetDevice = true;
    else if (arg === '--report') flags.report = true;
    else if (arg === '--no-upload') flags.noUpload = true;
    else if (arg === '--no-persist-session') flags.noPersistSession = true;
    else if (arg === '--disable-no-sleep') flags.disableNoSleep = true;
    else if (arg === '--allow-file-key') flags.allowFileKey = true;
    else if (arg === '--code') flags.code = String(args[++i] || '').trim();
    else if (arg === '--mode') flags.mode = String(args[++i] || '').trim().toLowerCase();
    else if (arg === '--server' || arg === '--host') flags.server = String(args[++i] || '').trim();
    else if (arg === '--pair-code') flags.pairCode = String(args[++i] || '').trim();
    else if (arg === '--instance-id' || arg === '--runtime-name') {
      const value = String(args[++i] || '').trim();
      if (!value || value.startsWith('-')) throw usageError(`${arg} requires a value`, { command: 'agentsam remote' });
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
    else if (arg === '--quiet' || arg === '-q') flags.quiet = true;
    else if (arg === '--verbose') flags.verbose = true;
    else if (arg === '--debug') { flags.debug = true; flags.verbose = true; }
    else if (arg === '--no-color') flags.noColor = true;
    else if (arg === '--non-interactive') flags.nonInteractive = true;
    else if (arg === '--profile') flags.profile = String(args[++i] || '').trim();
    else if (arg === '--account') flags.account = String(args[++i] || '').trim();
    else if (arg === '--connection') flags.connection = String(args[++i] || '').trim();
    else if (arg === '--cwd') flags.cwd = String(args[++i] || '').trim();
    else if (arg === '--timeout') flags.timeout = String(args[++i] || '').trim();
    else throw usageError(`unknown remote option: ${arg}`, { command: 'agentsam remote' });
  }
  if (!['start', 'setup', 'status', 'whoami', 'stop', 'doctor', 'disconnect', 'logout', 'report', 'upgrade-runtime', 'enroll-device', 'refresh-credential', 'help'].includes(resolvedCommand)) {
    throw usageError(`unknown remote command: ${command}`, { command: 'agentsam remote' });
  }
  if (flags.instanceId && !isDeviceInstanceId(flags.instanceId)) throw usageError('Invalid machine instance ID.', { command: 'agentsam remote' });
  if (flags.runtimeName && (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(flags.runtimeName) || flags.runtimeName.length > 64)) throw usageError('Invalid runtime name.', { command: 'agentsam remote' });
  if (flags.pairCode && (!['start', 'setup'].includes(resolvedCommand) || !/^agsm-[A-Za-z0-9-]+$/.test(flags.pairCode) || !flags.account || !flags.instanceId || !flags.connection || !flags.server)) throw usageError('--pair-code requires the in-app one-time code, --server, --account, --instance-id, and --connection.', { command: 'agentsam remote' });
  if ((flags.instanceId || flags.runtimeName) && !['start','setup','enroll-device','refresh-credential','status','whoami','doctor','logout','disconnect','stop'].includes(resolvedCommand)) throw usageError('--instance-id and --runtime-name are only available when starting, setting up, enrolling, or refreshing a credential.', { command: 'agentsam remote' });
  assertExecutionLane(flags, { command: 'agentsam remote', subject: 'remote' });
  if (flags.localOnly && flags.via) throw usageError('--local-only cannot be combined with --via', { command: 'agentsam remote' });
  if (flags.via && flags.via !== 'local' && flags.via !== 'url' && !TUNNEL_PROVIDERS.some((provider) => provider.id === flags.via)) {
    throw usageError(`unknown remote transport "${flags.via}"; choose local, url, ${TUNNEL_PROVIDERS.map((provider) => provider.id).join(', ')}`, { command: 'agentsam remote' });
  }
  if (flags.via === 'url' && !/^https:\/\//i.test(flags.address)) throw usageError('--via url requires --address https://…', { command: 'agentsam remote' });
  if (flags.via === 'ssh' && !flags.target) throw usageError('--via ssh requires --target user@server', { command: 'agentsam remote' });
  if (flags.timeout && !/^\d+$/.test(flags.timeout)) throw usageError('--timeout requires milliseconds', { command: 'agentsam remote' });
  if (flags.connection && !/^conn_[A-Za-z0-9_-]{1,80}$/.test(flags.connection)) throw usageError('--connection requires an exact connection ID.', { command: 'agentsam remote' });
  if (flags.connection && ['start','setup'].includes(resolvedCommand) && !flags.instanceId) throw usageError('--connection requires --instance-id when enrolling.', { command: 'agentsam remote' });
  if (flags.forgetDevice && resolvedCommand !== 'logout') {
    throw usageError('--forget-device is only available with remote --logout', { command: 'agentsam remote' });
  }
  if (flags.connection && !['start', 'setup', 'whoami', 'status', 'doctor', 'logout', 'disconnect', 'refresh-credential', 'enroll-device'].includes(resolvedCommand)) {
    throw usageError('--connection selects a connection for whoami/status/doctor/logout/disconnect/refresh-credential/enroll-device', { command: 'agentsam remote' });
  }
  return { command: resolvedCommand, flags };
}

function setupArgs(flags, yes, instanceId = flags.instanceId, recoverConnectionId = '') {
  const args = [];
  if (yes) args.push('--yes');
  if (flags.server) args.push('--host', flags.server);
  if (flags.name) args.push('--name', flags.name);
  if (instanceId) args.push('--instance-id', instanceId);
  if (recoverConnectionId) args.push('--recover-connection', recoverConnectionId);
  if (flags.runtimeName) args.push('--runtime-name', flags.runtimeName);
  if (flags.connection) args.push('--connection', flags.connection);
  if (flags.pairCode) args.push('--pair-code', flags.pairCode);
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

async function remoteSnapshot({ home, env, fetchImpl, authorityLoader, root, readConfig, probeRuntime, requestStudio, processCommandImpl, platform, selector = null }) {
  const config = readConfig(home, env, selector || undefined);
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
          health: row.health || 'unknown',
          health_checked_at: row.healthCheckedAt ?? row.health_checked_at ?? null,
          health_error: row.healthError || row.health_error || null,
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
    // Stored pairing proves a credential exists on disk, nothing more.
    // "connected"/online is claimed only after a fresh execution probe
    // (doctor / confirmReady), so status reports Unknown until then.
    pairing: config ? {
      paired: true,
      connected: false,
      state: 'unknown',
      server: config.server,
      connection_id: config.connectionId,
      instance_id: config.instanceId,
    } : { paired: false, connected: false, state: 'not_paired' },
    machine,
    remote_access: {
      configured: Boolean(machine?.is_active && machine?.endpoint_url),
      endpoint_url: machine?.endpoint_url || null,
      transport: machine?.transport || null,
      status: machine?.is_active && machine?.endpoint_url ? 'endpoint_registered' : config ? 'paired_only' : 'not_paired',
    },
    managed_tunnel: tunnel,
    // Every local pairing + enrollment, and credential_refresh non-null
    // whenever an enrollment exists — even for a non-default instance
    // with no pairing config yet (enrolled_not_refreshed).
    ...localCredentialRefreshStatus(home, env, config),
    server_error: serverError,
  };
}

async function ensureRemoteAccountAuthority({ options, env, home, hostOrigin, interactive, write, requestedAccount = '' }) {
  if (!hostOrigin) throw usageError('local_studio_host_required: use --server to select your AgentSam installation', { command: 'agentsam remote', hint: 'Run agentsam remote --server <https://your-installation>.' });
  const load = options.authorityLoader || resolveAccountAuthority;
  const sessionOnly = Boolean(options.consumerRemote || options.requireSession);
  const args = { env, home, fetchImpl: options.fetchImpl, browserSessionOnly: sessionOnly };
  const valid = (auth) => auth?.value && (!sessionOnly || auth.kind === 'agentsam_local_studio_session') && (!auth.session?.host_origin || new URL(auth.session.host_origin).origin === new URL(hostOrigin).origin);
  async function verify(auth) {
    if (!valid(auth)) return null;
    if (!options.consumerRemote && !options.requireSession && !requestedAccount) return auth;
    try {
      const request = options.studioRequestImpl || studioRequest;
      const result = await request('/api/sdk/context', { env, home, hostOrigin, authorityMode: 'account', authorityLoader: async () => auth, fetchImpl: options.fetchImpl, accountId: requestedAccount || undefined });
      if (!result?.account_id || result.authenticated !== true) throw processError('AgentSam did not confirm your account.', { command: 'agentsam remote' });
      if (requestedAccount && result.account_id !== requestedAccount) return null;
      return { ...auth, account: result.account, accountId: result.account_id };
    } catch (error) {
      if (error.status === 401 || error.status === 403) return null;
      throw error;
    }
  }
  const authHome = requestedAccount ? pairingAuthHome({ home, env, hostOrigin, accountId: requestedAccount }) : home;
  // Reuse a verified scoped sign-in if available; otherwise the existing base
  // login may already authorize this account. No session is copied or erased.
  let authority = requestedAccount ? await verify(await load({ ...args, home: authHome })) : null;
  if (!authority) authority = await verify(await load(args));
  if (authority) return { ...authority, restored: true };
  if (!interactive) throw usageError('Sign in to AgentSam on this computer first.', { command: 'agentsam remote', hint: 'Run agentsam auth login, then retry.' });
  let loginProvider = 'google';
  if (options.consumerRemote) {
    loginProvider = await (options.selectFn || select)({ message: 'Sign in to AgentSam', options: [{ value: 'google', label: 'Continue with Google' }, { value: 'github', label: 'Continue with GitHub' }] });
    if (isCancel(loginProvider)) return null;
  }
  line(write, 'Opening your browser to sign in…');
  const authenticate = options.authenticateViaLocalStudioImpl || authenticateViaLocalStudio;
  const session = await authenticate({ env, home: authHome, studioHost: hostOrigin, loginProvider, input: options.input, output: options.output, openImpl: options.openImpl, promptToOpenUrlImpl: options.promptToOpenUrlImpl, fetchImpl: options.fetchImpl, ...(requestedAccount ? { saveSession: false } : {}) });
  if (requestedAccount && session?.session_id) {
    authority = await verify({ value: session.session_id, kind: 'agentsam_local_studio_session', session });
    if (authority) saveAccountSession(session, { env, home: authHome });
  } else authority = await verify(await load({ ...args, home: authHome }));
  if (!authority) throw processError('AgentSam could not verify your sign-in.', { command: 'agentsam remote' });
  return { ...authority, restored: false };
}

function normalizedMachineName(value) {
  return String(value || '').trim().toLowerCase().replace(/\.local$/, '');
}

// Use the account-owned machine registry; never infer device ownership from a workspace.
// Prefer the existing reported hostname over an unverified provisioning record.
export function matchingRemoteMachines(machines, hostname, substrate = 'host') {
  const target = normalizedMachineName(hostname);
  if (!target) return [];
  const candidates = (machines || []).filter(machine => machine.substrate === substrate && isDeviceInstanceId(machine.instanceId || machine.instance_id));
  const exact = candidates.filter(machine => normalizedMachineName(machine.hostname) === target);
  return exact.length ? exact : candidates.filter(machine => !machine.hostname && normalizedMachineName(machine.name) === target);
}

/**
 * The existing agentsamd connection on a device that already holds an active
 * credential. With no local pairing state, that credential is not on this
 * computer: reconnecting is credential recovery for that connection, not a
 * new enrollment.
 */
export function pairedRuntimeConnection(machines, instanceId, runtimeName = '') {
  for (const machine of machines || []) {
    if ((machine.instanceId || machine.instance_id) !== instanceId) continue;
    for (const connection of machine.connections || [machine]) {
      if ((connection.runtimeAdapter || connection.runtime_adapter) !== 'agentsamd') continue;
      if ((connection.runtimeName || connection.runtime_name || '') !== (runtimeName || '')) continue;
      if (Number(connection.activeCredentials ?? connection.active_credentials ?? 0) > 0) return connection;
    }
  }
  return null;
}

/**
 * After connecting: prove the computer is present and can execute, then say
 * who/what is connected. Failure is reported as failure, never as success.
 */
function authorityLabel(authority, env = process.env) {
  if (authority?.kind === 'agentsam_api_key' || authority?.source === 'account_api_key' || env.AGENTSAM_API_KEY) {
    return 'AgentSam API Key';
  }
  // Authority names the credential kind; the auth_sessions id itself is
  // shown once, on the Session row, not embedded here.
  return 'AgentSam session';
}

function accountLabelOf(authority) {
  return String(authority?.account?.email || authority?.account?.display_name || authority?.session?.email || authority?.accountId || '')
    .replace(/[\x00-\x1f\x7f]/g, '');
}

async function confirmReady({ options, write, env, home, readConfig, authority, deviceName, flags = {} }) {
  const cfg = readConfig(home, env, flags.instanceId ? { instanceId: flags.instanceId } : flags.connection ? { connectionId: flags.connection } : undefined);
  if (!cfg) { line(write, '  ◇ Pairing state was not found after connecting; run remote status.'); return 0; }
  const presence = await (options.verifyPresenceImpl || verifyPresence)(cfg, { fetchImpl: options.fetchImpl, home, env });
  line(write, presence.present ? '  ✓ Presence confirmed — AgentSam accepted this computer\'s report' : `  ✕ AgentSam did not accept this computer\'s presence (${presence.reason})`);
  const ready = await (options.verifyExecutionReadinessImpl || verifyExecutionReadiness)({ home, env, fetchImpl: options.runtimeFetchImpl });
  const chain = await reportChain({ ready, presence, options, env, home, cfg, requestStudio: options.studioRequestImpl || studioRequest, authorityLoader: authority?.kind === 'agentsam_local_studio_session' || authority?.kind === 'agentsam_browser_oauth'
    ? async () => authority : (options.authorityLoader || resolveAccountAuthority), write });
  const verified = Boolean(presence.present && chain.verified);
  line(write, '');
  write(renderRemoteIdentity({
    account: accountLabelOf(authority),
    authority: authorityLabel(authority, env),
    credential: deviceName,
    deviceName,
    deviceId: cfg.instanceId || '',
    authSessionId: authority?.session?.session_id || '',
    verified,
    status: verified ? 'Online' : 'Unknown',
    columns: options.columns || process.stdout.columns || 80,
    color: colorEnabled({ env, json: flags.json, tty: true }) && !flags.noColor,
    companionEmoji: env.AGENTSAM_COMPANION_EMOJI || '',
  }));
  line(write, `  Version  agentsam-rc ${options.version || 'unknown'}`);
  line(write, '');
  return verified ? 0 : 2;
}

/**
 * Print each layer separately and say "ready" only for what was shown.
 *   local execution      a real process ran through the local runtime
 *   credential accepted  AgentSam accepted this device's credential (outbound)
 *   remote execution     AgentSam itself ran an operation on this device through
 *                        the hosted execution path (inbound)
 * The third is the one that matters to a remote user, and the only one that
 * proves AgentSam can reach this computer.
 */
async function reportChain({ ready, presence, options, env, home, cfg, requestStudio, authorityLoader, write }) {
  const execution = ready.stages?.execution;
  if (execution?.ok) line(write, `  ✓ Local execution verified — a real command ran on this computer (${typeof (execution.duration_ms ?? ready.durationMs) === 'number' ? (execution.duration_ms ?? ready.durationMs) + ' ms' : execution.unavailable?.duration_ms || ready.durationUnavailableReason || 'measurement_contract_unavailable'})`);
  else line(write, `  ✕ Local execution not verified: ${READINESS_HINT[ready.reason] || ready.reason}`);
  if (execution?.ok) {
    line(write, ready.ready ? '  ✓ AgentSam accepts this computer\'s credential' : `  ✕ AgentSam credential not confirmed: ${READINESS_HINT[ready.reason] || ready.reason}`);
  }
  let inbound = { verified: false, reason: 'not_attempted' };
  if (ready.ready && presence.present) {
    inbound = await checkInbound({ options, env, home, cfg, requestStudio, authorityLoader });
    line(write, inbound.verified
      ? `  ✓ Remote execution verified — AgentSam ran a command on this computer through the hosted path (${inbound.durationMs} ms)`
      : `  ✕ Remote execution NOT verified: ${READINESS_HINT[inbound.reason] || inbound.reason}`);
  } else {
    line(write, '  ◇ Remote execution not checked: fix the items above first');
  }
  return { ...ready, inbound, verified: Boolean(ready.ready && presence.present && inbound.verified) };
}

async function checkInbound({ options, env, home, cfg, requestStudio, authorityLoader }) {
  // The hosted IDE runtime route requires an interactive Studio session.
  // Account-mode resolution prefers an API key, even when a valid session
  // is present. Never let that key shadow the actual session for a probe.
  const common = { env, home, hostOrigin: cfg.server, authorityMode: 'session', authorityLoader,
    accountId: cfg.accountId || options.accountId || undefined, fetchImpl: options.fetchImpl };
  let lane = 'local';
  try {
    const list = await requestStudio('/api/machines', common);
    const machine = findMachineConnection(list?.machines || [], cfg.connectionId);
    if (machine) {
      lane = machine.executionLane || machine.execution_lane || lane;
      if (!(machine.endpointUrl || machine.endpoint_url)) return { verified: false, reason: 'no_endpoint_registered' };
    }
  } catch { /* the hosted call below reports the failure */ }
  return (options.verifyInboundExecutionImpl || verifyInboundExecution)({
    requestStudio, studioOptions: common, connectionId: cfg.connectionId, lane,
  });
}

const READINESS_HINT = {
  runtime_token_missing: 'the local runtime token is missing; run remote setup',
  daemon_unreachable: 'the local runtime (agentsamd) is not running; run remote setup',
  daemon_outdated: 'the installed runtime (agentsamd) predates self-verification; run remote upgrade-runtime',
  runtime_token_rejected: 'the running runtime holds a different token; run remote stop, then remote start',
  exec_failed: 'the runtime could not start a process on this computer',
  exec_timeout: 'the runtime did not finish a test process in time',
  exec_output_mismatch: 'the runtime returned unexpected output from a test process',
  credential_rejected: 'AgentSam no longer accepts this device\'s credential; run remote start (it renews it) or remote --logout',
  credential_superseded: 'this device was re-paired elsewhere; run remote start to renew it here',
  control_plane_unreachable: 'AgentSam could not be reached; check your connection and run remote again',
  machine_not_paired: 'this computer is not paired; run remote setup',
  no_endpoint_registered: 'AgentSam has no address for this computer, so it cannot reach it; run remote to start the tunnel',
  hosted_unreachable: 'AgentSam could not be reached to run the check; check your connection and run remote doctor',
  account_session_rejected: 'AgentSam did not accept the Studio session; run agentsam login, then remote doctor',
  connection_not_registered: 'AgentSam does not list this computer as a connection; run remote setup',
  inbound_operation_unsupported: 'AgentSam does not offer the verification operation for this computer; update the runtime (remote upgrade-runtime)',
  inbound_credential_missing: 'AgentSam holds no credential for reaching this computer; run remote setup',
  inbound_unreachable: 'AgentSam could not reach this computer at its registered address; check that the tunnel or address is up, then run remote doctor',
  inbound_wrong_connection: 'AgentSam answered for a different connection than this computer',
  inbound_execution_failed: 'AgentSam reached the runtime but the test command failed',
};

export async function runRemote(argv = [], options = {}) {
  const { command, flags } = parseRemoteArgs(argv);
  if (!flags.json || command === 'help') return runRemoteCommand(argv, options);
  // Machine mode is noninteractive and yields exactly one JSON document.
  // Lifecycle narrations and nested setup/transport messages are not data.
  // Preserve existing structured read/plan documents instead of wrapping them.
  const ownsDocument = ['status', 'whoami', 'doctor', 'refresh-credential'].includes(command) || flags.dryRun;
  let document = null;
  const code = await runRemoteCommand(argv, {
    ...options, interactive: false,
    write(value) {
      if (!ownsDocument) return;
      try {
        const parsed = JSON.parse(String(value));
        if (parsed && typeof parsed === 'object') document = parsed;
      } catch { /* progress, not a structured receipt */ }
    },
  });
  const report = document || { schema: 'agentsam.remote.lifecycle.v1', command, ok: code === 0, exit_code: code,
    verification: 'See remote doctor for live execution evidence.' };
  (options.write || ((value) => process.stdout.write(value)))(JSON.stringify(report, null, 2) + '\n');
  return code;
}

async function runRemoteCommand(argv = [], options = {}) {
  const write = createDedupedWriter(options.write || ((value) => process.stdout.write(value)));
  let env = options.env || process.env;
  const baseEnv = env;
  const home = options.home || os.homedir();
  const parsed = parseRemoteArgs(argv);
  const interactive = (options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)) && !parsed.flags.nonInteractive;
  const { command, flags } = parsed;
  // Session/power preferences travel as config for every downstream lane
  // (setup, connect, daemon supervisor). The CLI holds no power assertion
  // itself yet; --disable-no-sleep is recorded so the runtime lane that
  // lands the assertion honors it from day one.
  if (flags.noPersistSession) env.AGENTSAM_NO_PERSIST_SESSION = '1';
  if (flags.disableNoSleep) env.AGENTSAM_DISABLE_NO_SLEEP = '1';
  const debug = (...parts) => { if (flags.debug) line(write, `  [debug] ${parts.join(' ')}`); };
  debug('command', command, 'consumerRemote', Boolean(options.consumerRemote),
    'noPersistSession', Boolean(flags.noPersistSession), 'disableNoSleep', Boolean(flags.disableNoSleep));
  const runSetup = options.runSetupRuntimeImpl || runSetupRuntime;
  const runConnectImpl = options.runConnectImpl || runConnect;
  const runRuntimeImpl = options.runRuntimeImpl || runRuntime;
  const runDisconnectImpl = options.runDisconnectImpl || runDisconnect;
  const readConfig = options.readMachineConfigImpl || readMachineConfig;
  const probeRuntime = options.probeAgentsamdImpl || probeAgentsamd;
  let requestStudio = options.studioRequestImpl || studioRequest;
  const report = options.reportMachineImpl || reportMachine;
  let statePath = options.managedTunnelStatePath || managedTunnelStatePath(home, env);

  if (command === 'help') {
    const cmd = options.consumerRemote ? 'npx @inneranimalmedia/agentsam-rc@latest remote' : 'agentsam remote';
    const rows = [
      ['', 'Connect this computer (pair if needed, then start remote access)'],
      ['start', 'Same as bare remote: pair if needed, then start remote access'],
      ['status', 'What is paired and running (state unknown until probed)'],
      ['whoami', 'Account, device and session identity'],
      ['doctor', 'Verify this computer can actually execute commands'],
      ['setup', 'Pair or repair without connecting'],
      ['enroll-device', 'Enroll this computer\'s device key (Secure Enclave/Keychain via helper)'],
      ['refresh-credential', 'Mint a fresh scoped credential from the enrolled device key'],
      ['stop', 'Stop remote access cleanly'],
      ['disconnect', 'Stop presence for the selected connection; pairing stays saved'],
      ['upgrade-runtime', 'Rebuild the local runtime from this package (needs Go)'],
      ['--logout', 'Revoke and remove saved credentials for the selected connection'],
      ['--report', 'Save a redacted diagnostics bundle for support and exit'],
      ['help', 'Show this help'],
    ];
    line(write, 'AgentSam Remote Control');
    line(write, '');
    line(write, 'Usage:');
    for (const [name, desc] of rows) line(write, `  ${(cmd + (name ? ' ' + name : '')).padEnd(58)} ${desc}`);
    line(write, '  Select an exact device: --server <origin> --account <account-id> --instance-id <device-id> [--connection <connection-id>]');
    line(write, '  Use --pair-code with the one-time enrollment command from Machines & Runtimes.');
    line(write, '');
    line(write, 'Options:');
    const optionsRows = [
      ['--server <url>', 'Your AgentSam installation address'],
      ['--connection <id>', 'Select one pairing on this computer (whoami/status/doctor/logout/disconnect/refresh-credential)'],
      ['--instance-id <id>', 'Select or add a specific instance (start/setup/enroll-device/refresh-credential)'],
      ['--logout', 'Revoke the selected connection server-side, then remove its saved credentials'],
      ['--forget-device', 'With --logout: also remove the device identity (next login is a new device)'],
      ['--report', 'Save diagnostics bundle and exit without starting or signing in'],
      ['--no-upload', 'With --report: save only, never upload'],
      ['--no-persist-session', 'Do not reuse or save auth for this run'],
      ['--disable-no-sleep', 'Do not hold a power assertion to keep this computer awake'],
      ['--allow-file-key', 'With enroll-device: explicitly opt in to a 0600 file-backed key (headless lanes)'],
      ['--code <code>', 'With enroll-device: authorize with a one-time enrollment code instead of session'],
      ['--mode <mode>', 'With enroll-device: enroll | rotate | recover'],
      ['--debug', 'Verbose logging'],
      ['-h, --help', 'Show this help'],
    ];
    for (const [name, desc] of optionsRows) line(write, `  ${name.padEnd(24)} ${desc}`);
    line(write, '');
    line(write, 'Examples:');
    line(write, `  ${cmd}`);
    line(write, `  ${cmd} --debug`);
    line(write, `  ${cmd} --logout`);
    line(write, `  ${cmd} --report`);
    line(write, '');
    line(write, 'Notes:');
    line(write, '  One computer can hold several pairings (instances/accounts) at once;');
    line(write, '  --connection selects which one an operation acts on.');
    line(write, '  Disconnect stops presence only. Logout revokes and removes credentials;');
    line(write, '  if the server does not confirm revocation, credentials are kept for retry.');
    line(write, '  Device identity survives logout by design, so logging in again reuses');
    line(write, '  the same device with a new credential.');
    line(write, '  Run it again any time: a returning computer is recognized, not re-enrolled.');
    return 0;
  }

  if (command === 'enroll-device') {
    const config = await Promise.resolve().then(() => readConfig(home, env,
      flags.connection ? { connectionId: flags.connection }
        : flags.instanceId ? { instanceId: flags.instanceId } : undefined)).catch(() => null);
    const identity = readDeviceIdentity(home, env);
    const instanceId = flags.instanceId || config?.instanceId || identity?.instanceId || null;
    if (!instanceId && !flags.code) {
      line(write, 'This computer is not paired yet. Run remote setup first, or pass --code <enrollment-code>.');
      return 1;
    }
    const matchingConfig = config?.instanceId === instanceId ? config : null;
    const record = await (options.enrollDeviceImpl || enrollDevice)({
      home, env, instanceId, code: flags.code || null,
      mode: flags.mode || 'enroll', allowFileKey: Boolean(flags.allowFileKey),
      // Record where this enrollment lives so refresh-by-instance works
      // even if this instance has no local pairing config.
      server: flags.server || matchingConfig?.server
        || readAccountSession({ env, home })?.host_origin || null,
      connectionId: matchingConfig?.connectionId || null,
      requestImpl: options.studioRequestImpl || studioRequest,
      write: (message) => line(write, message),
    });
    line(write, record.alreadyEnrolled
      ? `Device key already enrolled (${record.storageClass}, ${record.thumbprint}).`
      : `Device key enrolled (${record.storageClass}, ${record.thumbprint}).`);
    line(write, `  installation: ${record.installationId}`);
    line(write, `  instance: ${record.instanceId || instanceId}`);
    line(write, '  Existing pairing and credentials were preserved.');
    return 0;
  }


  if (command === 'refresh-credential') {
    const refreshArgs = {
      home, env, fetchImpl: options.fetchImpl,
      signerImpl: options.credentialSignerImpl, helperRequestImpl: options.helperRequestImpl,
    };
    let result;
    if (flags.connection) {
      // Explicit connection: direct, exactly as before.
      const cfg = readConfig(home, env, { connectionId: flags.connection });
      if (!cfg) {
        const known = knownLocalPairings(home, env);
        result = {
          ok: false, state: 'unknown_connection', error: 'machine_connection_not_found_locally',
          connectionId: flags.connection, knownPairings: known.pairings, knownEnrollments: known.enrollments,
          message: `No local pairing for connection ${flags.connection}. Known pairings: `
            + (known.pairings.map((pairing) => `${pairing.connectionId} (${pairing.instanceId || 'no instance'})`).join(', ') || 'none') + '.',
        };
      } else {
        result = await (options.refreshConnectionCredentialImpl || refreshConnectionCredential)({ cfg, ...refreshArgs });
      }
    } else if (flags.instanceId) {
      // Explicit instance: enrollment record first — an enrolled instance
      // with no local pairing config mints by instance and materializes
      // its pairing; it is never reported as "not paired".
      result = await (options.refreshCredentialForInstanceImpl || refreshCredentialForInstance)({
        instanceId: flags.instanceId, server: flags.server || null, ...refreshArgs,
        refreshConnectionCredentialImpl: options.refreshConnectionCredentialImpl || refreshConnectionCredential,
      });
    } else {
      // Neither selector: the default pairing, and only the default.
      const cfg = readConfig(home, env);
      if (!cfg) {
        const known = knownLocalPairings(home, env);
        const enrolled = known.enrollments.map((enrollment) => enrollment.instanceId).filter(Boolean);
        result = {
          ok: false, state: 'not_paired', error: 'machine_not_paired_locally',
          knownPairings: known.pairings, knownEnrollments: known.enrollments,
          message: enrolled.length
            ? `This computer has no default pairing, but device enrollment exists for: ${enrolled.join(', ')}. `
              + 'Select one with remote refresh-credential --instance-id <id>.'
            : 'This computer is not paired and no device key is enrolled. Run remote setup first.',
        };
      } else {
        result = await (options.refreshConnectionCredentialImpl || refreshConnectionCredential)({ cfg, ...refreshArgs });
      }
    }
    if (flags.json) { write(`${JSON.stringify(result, null, 2)}\n`); return result.ok ? 0 : 2; }
    if (result.state === 'not_enrolled') {
      line(write, `No device key is enrolled for instance ${result.instanceId || 'unknown'}`
        + `${result.connectionId ? ` (connection ${result.connectionId})` : ''}. `
        + 'Run remote enroll-device first; the existing pairing credential is unchanged.');
      return 2;
    }
    if (!result.ok) {
      line(write, result.message
        || `Device credential refresh failed (${result.error}). The current credential was kept unchanged.`);
      if (result.state === 'failed') line(write, 'The current credential was kept unchanged.');
      return 2;
    }
    line(write, result.materializedPairing
      ? 'Device credential minted; created the local pairing for this instance.'
      : 'Device credential minted and saved for this connection.');
    line(write, `  connection: ${result.connectionId}`);
    line(write, `  instance: ${result.instanceId}`);
    if (result.server) line(write, `  server: ${result.server}`);
    line(write, `  scopes: ${result.scopes.join(', ')}`);
    line(write, `  expires: ${new Date(result.expiresAt * 1000).toISOString()}`);
    line(write, `  issued by device key: ${result.issuedByDeviceKeyId || 'unknown'} (thumbprint ${result.thumbprintPrefix}…)`);
    return 0;
  }

  if (command === 'report' || flags.report) {
    const { file } = writeRemoteReport({ home, env, version: options.version || '' });
    line(write, `Diagnostics report saved: ${file}`);
    line(write, 'Secrets, credentials and tokens are redacted from the bundle.');
    line(write, flags.noUpload
      ? 'Not uploaded (--no-upload). Share the file with support when ready.'
      : 'Upload is not configured for this installation; the report was saved locally only. Share the file with support when ready.');
    return 0;
  }

  if (!options.selectedPairing && options.consumerRemote && !['start', 'setup'].includes(command)
      && !flags.account && !flags.instanceId && !flags.connection && !flags.runtimeName
      && readConfig(home, baseEnv) && hasPairingProfiles(home, baseEnv)) {
    throw processError('Multiple local pairings exist. Select the exact account and device with --account and --instance-id.', { command: 'agentsam remote' });
  }
  if (!options.selectedPairing && !['start', 'setup'].includes(command) && (flags.account || flags.instanceId || flags.runtimeName || (options.consumerRemote && (flags.connection || !readConfig(home, env))))) {
    const baseConfig = readConfig(home, baseEnv);
    const hostOrigin = normalizeServer(flags.server || baseConfig?.server || readAccountSession({ env: baseEnv, home })?.host_origin || resolveLocalStudioHostOrigin({ root: options.root }));
    let authority;
    try {
      authority = await ensureRemoteAccountAuthority({ options: { ...options, requireSession: command === 'doctor' }, env: baseEnv, home, hostOrigin, interactive, write, requestedAccount: flags.account });
    } catch (error) {
      const localOnly = command === 'status' && !flags.account && !flags.instanceId && !flags.connection && !flags.runtimeName
        && (!error.status || error.status >= 500) && findUnambiguousLocalStatusProfile({ home, env: baseEnv, hostOrigin });
      if (!localOnly) throw error;
      env = localOnly.env;
      statePath = managedTunnelStatePath(home, env);
      // Do not use an unverified local identity to authorize hosted requests.
      requestStudio = async () => { throw error; };
    }
    if (authority) {
      const accountId = authority.accountId;
      if (!accountId) throw processError('AgentSam did not confirm the selected account.', { command: 'agentsam remote' });
      const baseRequest = requestStudio;
      requestStudio = (pathname, args = {}) => baseRequest(pathname, { ...args, accountId, authorityLoader: async () => authority });
      options = { ...options, studioRequestImpl: requestStudio, authorityLoader: async () => authority, accountId };
      const query = { home, env: baseEnv, hostOrigin, accountId, instanceId: flags.instanceId, runtimeName: flags.runtimeName, connectionId: flags.connection };
      const profile = findPairingProfile(query);
      if (profile?.config) { env = profile.env; statePath = managedTunnelStatePath(home, env); }
      else {
        const list = await requestStudio('/api/machines', { env: baseEnv, home, hostOrigin, authorityMode: 'account', fetchImpl: options.fetchImpl });
        const record = baseConfig?.server === hostOrigin ? findMachineConnection(list?.machines || [], baseConfig.connectionId) : null;
        if (!record || (flags.instanceId && flags.instanceId !== (record.instanceId || record.instance_id)) || (flags.connection && flags.connection !== baseConfig.connectionId) || (flags.runtimeName && (record.runtimeName || record.runtime_name || '') !== flags.runtimeName)) throw processError('No local pairing matches the selected account/device/connection.', { command: 'agentsam remote' });
      }
    } else if (env === baseEnv) return 0;
  }

  if (command === 'logout') {
    const config = await readConfig(home, env, flags.connection ? { connectionId: flags.connection } : undefined);
    if (!config?.connectionId) { line(write, 'This machine is not paired.'); return 0; }
    const hostOrigin = config.server;
    const authority = await ensureRemoteAccountAuthority({ options, env: baseEnv, home, hostOrigin, interactive, write, requestedAccount: flags.account || options.accountId });
    if (!authority) return 0;
    if (config.accountId && authority.accountId && config.accountId !== authority.accountId) throw processError('The saved device belongs to another account. Select the exact account first.', { command: 'agentsam remote' });
    try {
      await requestStudio(`/api/machines/${encodeURIComponent(config.connectionId)}/revoke`, {
        method: 'POST', body: {}, env, home, hostOrigin, authorityMode: 'account', accountId: authority.accountId,
        authorityLoader: options.consumerRemote ? async () => authority : options.authorityLoader, fetchImpl: options.fetchImpl, root: options.root,
      });
    } catch (error) { line(write, `Could not revoke this machine: ${error.message}. Local credentials were kept so you can retry: run remote --logout again.`); return 2; }
    if (config.instanceId) writeDeviceIdentity({ instanceId: config.instanceId, hostOrigin }, home, env);
    (options.removeMachineConfigImpl || removeMachineConfig)(home, env, { connectionId: config.connectionId });
    // Other pairings on this computer keep the runtime and tunnel alive;
    // only the last logout stops them.
    const remaining = options.readMachineConfigImpl ? [] : listMachineConfigs(home, env);
    const tunnel = remaining.length ? {} : await stopManagedTunnel(statePath, { platform: options.platform, kill: options.killProcess, processCommandImpl: options.processCommandImpl });
    const stopped = remaining.length ? 0 : await runRuntimeImpl(['stop'], { ...options, write, env, home });
    const removedPath = connectionConfigPath(config.connectionId, home, env);
    line(write, `Logged out. Saved credentials for ${config.connectionId} (${hostOrigin}) were removed. The connection was revoked.`);
    line(write, `  Removed: ${removedPath}`);
    if (!remaining.length) line(write, `  Removed: ${machineConfigPath(home, env)} (legacy mirror; no pairings remain)`);
    else line(write, `  ${remaining.length} other pairing(s) on this computer were left untouched.`);
    if (flags.forgetDevice) {
      const devicePath = deviceIdentityPath(home, env);
      try { fs.unlinkSync(devicePath); line(write, `  Removed: ${devicePath} (device identity forgotten; next login enrolls as a new device)`); }
      catch { line(write, `  Device identity file was already absent: ${devicePath}`); }
    } else {
      line(write, '  Device identity kept by design: generate a new pairing code in Machines & Runtimes to reconnect this device.');
      line(write, '  To forget the device identity too: agentsam remote --logout --forget-device');
    }
    line(write, '  Your account session remains signed in. Use the new pairing command to reconnect.');
    if (tunnel.error || (typeof stopped === 'number' && stopped !== 0) || stopped?.ok === false) { line(write, 'Tunnel/runtime cleanup needs attention.'); return 2; }
    return 0;
  }

  if (command === 'start' || command === 'setup') {
    const setupOnly = command === 'setup';
    if (!interactive && !flags.yes && !flags.dryRun) {
      line(write, 'Non-interactive start requires --yes. Use --dry-run to inspect the setup plan.');
      return 1;
    }
    if (!setupOnly && !interactive && !flags.via && !flags.localOnly && !flags.dryRun) {
      line(write, 'Non-interactive start must choose a transport: --via <provider> or --local-only.');
      return 1;
    }
    if (!setupOnly && flags.yes && !flags.via && !flags.localOnly && !flags.dryRun) {
      line(write, 'Choose remote access explicitly with --via <provider>, or use --local-only.');
      return 1;
    }

    if (flags.dryRun) return runSetup(setupArgs(flags, false), { ...options, write, env, home });
    const showBoot = interactive && !flags.json && !flags.quiet && !options.remoteBannerRendered;
    const narrate = !flags.json && !flags.quiet;
    if (showBoot) write(renderRemoteBanner({ columns: options.columns || process.stdout.columns || 80,
      rows: options.rows || process.stdout.rows || 24,
      color: colorEnabled({ env, tty: true }) && !flags.noColor, version: options.version ? `v${options.version}` : '' }));

    if (!flags.yes && !options.consumerRemote) {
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

    const defaultConfig = await readConfig(home, env);
    let config = flags.instanceId
      ? await readConfig(home, env, { instanceId: flags.instanceId })
      : flags.server
        ? await readConfig(home, env, { server: flags.server })
        : defaultConfig;
    let selectedHost = flags.server || config?.server || defaultConfig?.server || readAccountSession({ env, home })?.host_origin || env.AGENTSAM_SERVER || resolveLocalStudioHostOrigin({ root: options.root });
    if (!selectedHost && interactive) {
      selectedHost = await (options.hostPromptImpl || text)({ message: 'AgentSam installation URL', placeholder: 'https://your-agentsam.example.com', validate: (value) => { try { normalizeServer(value); } catch (error) { return error.message; } } });
      if (isCancel(selectedHost)) return 0;
    }
    if (!selectedHost) throw usageError('local_studio_host_required: use --server', { command: 'agentsam remote', hint: 'Run agentsam remote --server <https://your-installation>.' });
    const hostOrigin = normalizeServer(selectedHost);
    if (!options.consumerRemote && !flags.account && config?.server && new URL(config.server).origin !== new URL(hostOrigin).origin) throw processError('machine_already_paired_to_different_installation', { command: 'agentsam remote' });
    if (narrate) line(write, `  ◇ AgentSam  ${hostOrigin}`);
    const authority = await ensureRemoteAccountAuthority({ options, env: baseEnv, home, hostOrigin, interactive, write, requestedAccount: flags.account });
    if (!authority) return 0;
    const accountLabel = String(authority.account?.display_name || authority.accountId || '').replace(/[\x00-\x1f\x7f]/g, '');
    if (narrate) line(write, `  ✓ Signed in${accountLabel ? ' — ' + accountLabel : ''} · ${authority.restored ? 'session restored' : 'new sign-in'}`);
    const saved = readDeviceIdentity(home, env);
    let instanceId = flags.instanceId || '';
    const accountId = authority.accountId;
    const scopedAuthority = Boolean(accountId && (options.consumerRemote || flags.account));
    if (scopedAuthority) {
      const baseRequest = requestStudio;
      requestStudio = (pathname, args = {}) => baseRequest(pathname, { ...args, accountId,
        authorityLoader: args.authorityMode === 'session' ? args.authorityLoader : async () => authority });
      options = { ...options, studioRequestImpl: requestStudio, accountId };
    }
    const sessionOptions = scopedAuthority || options.consumerRemote ? { ...options, authorityLoader: async () => authority } : options;
    let machineList = null;
    const listMachines = async () => machineList || (machineList = await requestStudio('/api/machines', { env: baseEnv, home, hostOrigin, authorityMode: 'account', authorityLoader: async () => authority, fetchImpl: options.fetchImpl }));
    let profile = null;
    let legacyMatches = false;
    if (scopedAuthority) {
      const rows = (await listMachines())?.machines || [];
      if (flags.connection) {
        const target = findMachineConnection(rows, flags.connection);
        if (!target || (target.instanceId || target.instance_id) !== instanceId || (target.runtimeName || target.runtime_name || '') !== flags.runtimeName) throw processError('The requested device/connection is not owned by the selected account.', { command: 'agentsam remote' });
      } else if (instanceId && !rows.some(m => (m.instanceId || m.instance_id) === instanceId)) throw processError('The requested device is not owned by the selected account.', { command: 'agentsam remote' });
      profile = findPairingProfile({ home, env: baseEnv, hostOrigin, accountId, instanceId, runtimeName: flags.runtimeName, connectionId: flags.connection });
      const legacyRecord = config?.server === hostOrigin && (!config.accountId || config.accountId === accountId) ? findMachineConnection(rows, config.connectionId) : null;
      const legacyInstance = legacyRecord?.instanceId || legacyRecord?.instance_id;
      legacyMatches = Boolean(legacyRecord && (!instanceId || instanceId === legacyInstance) && (!flags.connection || flags.connection === config.connectionId) && (legacyRecord.runtimeName || legacyRecord.runtime_name || '') === flags.runtimeName);
      if (profile) { instanceId = profile.instanceId || instanceId; config = profile.config; }
      else if (legacyMatches) instanceId = legacyInstance;
      else config = null;
    } else {
      instanceId ||= (config?.server === hostOrigin ? config.instanceId : saved?.hostOrigin === hostOrigin ? saved.instanceId : '');
    }
    if (options.consumerRemote && !instanceId) {
      const list = await listMachines();
      // Hostname is a display hint, never proof of device identity. A user
      // can explicitly select an account-owned device or create a new one.
      const candidates = matchingRemoteMachines(list?.machines, options.hostname || os.hostname(), flags.substrate);
      if (candidates.length && interactive) {
        const selected = await (options.selectFn || select)({ message: 'Connect this computer', options: [...candidates.map(machine => ({ value: machine.instanceId || machine.instance_id, label: String(machine.name || machine.hostname).replace(/[\x00-\x1f\x7f]/g, ''), hint: 'Existing device' })), { value: 'new', label: 'Add as a new device' }] });
        if (isCancel(selected)) return 0;
        if (selected !== 'new') instanceId = selected;
      } else if (candidates.length) throw processError('A hostname match is not a device identity. Run interactively or specify --instance-id.', { command: 'agentsam remote' });
    }
    if (profile) { env = profile.env; statePath = managedTunnelStatePath(home, env); }
    // Never check or stop a tunnel from the unrelated legacy pairing.
    if (options.consumerRemote && (legacyMatches || profile || !scopedAuthority) && (await inspectManagedTunnel(statePath, options)).running) {
      line(write, '  A managed tunnel is already running. Use remote status to inspect it or remote stop before switching.');
      return flags.via || flags.localOnly ? 1 : 0;
    }
    const deviceName = String(flags.name || options.hostname || os.hostname()).replace(/[\x00-\x1f\x7f]/g, '');
    if (narrate) line(write, instanceId ? `  ✓ Device recognized — ${deviceName} · ${instanceId}` : `  ◇ New device — ${deviceName}`);
    // An existing device with a live credential but no local pairing state:
    // recover that connection's credential instead of enrolling a new runtime.
    let recoverConnectionId = '';
    if (options.consumerRemote && instanceId && !config?.connectionId && !flags.pairCode) {
      const rows = (await listMachines())?.machines;
      const exact = flags.connection ? findMachineConnection(rows || [], flags.connection) : null;
      if (flags.connection && Number(exact?.activeCredentials ?? exact?.active_credentials ?? 0) <= 0) throw processError('The selected connection needs a new pairing code from Machines & Runtimes.', { command: 'agentsam remote', domain: 'device', reason: 'device_credential_missing', stage: 'authorize', hints: { next: 'Generate a new pairing code in Machines & Runtimes.' } });
      const existing = exact || pairedRuntimeConnection(rows, instanceId, flags.runtimeName);
      const registered = (rows || []).filter(m => (m.instanceId || m.instance_id) === instanceId).flatMap(m => m.connections || [m]).find(c => (c.runtimeAdapter || c.runtime_adapter) === 'agentsamd' && (c.runtimeName || c.runtime_name || '') === flags.runtimeName);
      if (!existing && registered) throw processError('This registered connection has no live credential. Generate a new pairing code in Machines & Runtimes, then run the supplied command.', { command: 'agentsam remote', domain: 'device', reason: 'device_credential_missing', stage: 'authorize', hints: { next: 'Generate a new pairing code in Machines & Runtimes.' } });
      recoverConnectionId = existing ? (existing.connectionId || existing.connection_id || '') : '';
      if (recoverConnectionId && (!interactive || flags.yes)) throw processError('A replacement credential requires explicit interactive confirmation or the one-time pairing code from Machines & Runtimes.', { command: 'agentsam remote' });
    }
    if (options.consumerRemote && !flags.yes && (!config?.connectionId || flags.pairCode)) {
      const host = options.hostname || os.hostname();
      if (recoverConnectionId || flags.pairCode) {
        line(write, '  ◇ This device is registered, but its saved credential is not on this computer.');
        line(write, '    Reconnecting issues it a new credential and retires the old one. A runtime still using');
        line(write, '    the old credential elsewhere will be disconnected. The device keeps its identity.');
      }
      const approved = await (options.confirmFn || confirm)({ message: recoverConnectionId || flags.pairCode ? `Reconnect ${host} with a new credential?` : `Allow AgentSam to connect to ${host}?`, initialValue: false });
      if (isCancel(approved) || approved !== true) { line(write, 'Cancelled. This computer was not paired.'); return 0; }
    }
    if (scopedAuthority && !legacyMatches && !profile) {
      profile = await createPairingProfile({ home, env: baseEnv, hostOrigin, accountId, instanceId, runtimeName: flags.runtimeName, connectionId: flags.connection });
      env = profile.env; statePath = managedTunnelStatePath(home, env);
    }
    if (narrate) line(write, recoverConnectionId ? '  ◇ Renewing this device\'s credential…' : '  ◇ Preparing this computer…');
    // Report only what really happened: setup emits each credential transition.
    const onState = (event) => {
      options.onState?.(event);
      if (!narrate) return;
      const { stage, state } = event || {};
      if (stage === 'credential.checked') {
        if (event.runtimeRejected) return; // setup reports the out-of-sync runtime itself
        if (state === 'valid') line(write, '  ✓ Runtime credential verified');
        else if (state === 'rejected') line(write, '  ◇ The saved credential was replaced elsewhere — renewing it for this same device');
        else if (state === 'unverified') line(write, '  ◇ AgentSam could not be reached to verify the credential; keeping it unchanged');
      } else if (stage === 'credential.recovered') line(write, '  ✓ Credential renewed — same device, same connection');
      else if (stage === 'credential.recovered_by_peer') line(write, '  ✓ Credential already renewed by another AgentSam process');
    };
    const setupCode = await runSetup(setupArgs({ ...flags, server: hostOrigin }, true, instanceId, recoverConnectionId), { ...sessionOptions, onState, write, env, home });
    if (setupCode !== 0) return setupCode;
    // Enrolled device key -> mint a scoped short-lived credential now and
    // refresh it at 80% TTL for as long as this process runs the tunnel.
    // No enrollment = pairing flow unchanged. Failure keeps the current
    // credential and says so; it never blocks connecting.
    const cfgForRefresh = readConfig(home, env, instanceId ? { instanceId } : { server: hostOrigin });
    const refreshLane = cfgForRefresh
      ? await (options.startCredentialRefreshImpl || startCredentialRefresh)({
        configs: [cfgForRefresh], home, env, fetchImpl: options.fetchImpl,
        signerImpl: options.credentialSignerImpl, helperRequestImpl: options.helperRequestImpl,
        write: narrate ? write : () => {},
      }).catch(() => ({ results: [], stop: () => {} }))
      : { results: [], stop: () => {} };
    if (setupOnly) {
      refreshLane.stop();
      if (narrate) { line(write, '  ✓ This computer is paired. Run remote to connect it.'); }
      return 0;
    }
    if (narrate) line(write, '  ◇ Connecting your device…');

    const args = connectArgs(flags);
    if (env.AGENTSAM_RC_PROFILE && flags.port && flags.port !== String(profile?.profile.port)) throw processError('The selected tunnel port does not match this pairing listener.', { command: 'agentsam remote' });
    // Foreground tunnel: verify + show identity once the tunnel registers,
    // and shut down gracefully (offline marked exactly once) on Ctrl+C.
    let confirmOnce = null;
    let selectedVia = flags.localOnly ? 'local' : flags.via;
    const onTunnelRegistered = () => {
      if (confirmOnce) return confirmOnce;
      confirmOnce = confirmReady({ options, write, env, home, readConfig, authority, deviceName, flags })
        .catch(() => { line(write, '  ○ Remote verification unavailable · run remote doctor.'); return 2; });
      return confirmOnce;
    };
    const cfgAfterSetup = readConfig(home, env, instanceId ? { instanceId } : { server: hostOrigin });
    const shutdown = createRemoteShutdown({
      cfg: cfgAfterSetup, home, env, fetchImpl: options.fetchImpl, reportImpl: report, write,
    });
    let connectCode;
    try {
      connectCode = await runConnectImpl(args, {
        ...sessionOptions, write, env, home, interactive,
        managedTunnelStatePath: statePath, onTunnelRegistered, onRemoteShutdown: shutdown,
        onTransportSelected: (via) => { selectedVia = via; },
      });
    } finally {
      refreshLane.stop();
    }
    if (connectCode) return connectCode;
    // The transport may have been selected interactively or restored from a
    // previous run. Never probe a foreground tunnel that just shut down.
    const foregroundTunnel = Boolean(selectedVia && selectedVia !== 'local' && selectedVia !== 'url') || Boolean(confirmOnce);
    if (foregroundTunnel) return confirmOnce ? await confirmOnce : 0;
    if (selectedVia === 'local') {
      if (narrate) line(write, '  ○ Local-only access selected; remote execution was not checked.');
      return 0;
    }
    return confirmReady({ options, write, env, home, readConfig, authority, deviceName, flags });
  }

  if (command === 'whoami') {
    const cfg = readConfig(home, env, flags.connection ? { connectionId: flags.connection } : undefined);
    let authority = null;
    try {
      authority = await (options.authorityLoader || resolveAccountAuthority)({ env, home, fetchImpl: options.fetchImpl });
    } catch { authority = null; }
    const deviceName = String(flags.name || options.hostname || os.hostname()).replace(/[\x00-\x1f\x7f]/g, '');
    // Whoami reports identity; it does not probe execution, so status stays
    // Unknown here. `remote doctor` is the verified-online check.
    const identity = {
      schema: 'agentsam.remote-controller.whoami.v1',
      account: accountLabelOf(authority) || null,
      account_id: authority?.account?.id || authority?.accountId || null,
      account_email: authority?.account?.email || null,
      user_email: authority?.session?.email || null,
      authority: authority?.value ? authorityLabel(authority, env) : null,
      credential: cfg ? deviceName : null,
      device_name: deviceName,
      device_id: cfg?.instanceId || readDeviceIdentity(home, env)?.instanceId || null,
      connection_id: cfg?.connectionId || null,
      // The only session identity is the auth_sessions row id (SSOT).
      // There is no RC session UUID and no RC session table.
      session_id: authority?.session?.session_id || null,
      auth_session_id: authority?.session?.session_id || null,
      server: cfg?.server || null,
      paired: Boolean(cfg),
      ...localCredentialRefreshStatus(home, env, cfg),
      verified: false,
      status: 'unknown',
    };
    if (flags.json) { write(`${JSON.stringify(identity, null, 2)}\n`); return cfg ? 0 : 2; }
    write(renderRemoteIdentity({
      account: identity.account || '', authority: identity.authority || 'not signed in',
      credential: identity.credential || '', deviceName, deviceId: identity.device_id || '',
      authSessionId: identity.auth_session_id || '',
      verified: false, status: 'Unknown',
      columns: options.columns || process.stdout.columns || 80,
      color: colorEnabled({ env, json: flags.json, tty: true }) && !flags.noColor,
      companionEmoji: env.AGENTSAM_COMPANION_EMOJI || '',
    }));
    line(write, '  Run remote doctor to verify remote execution.');
    return cfg ? 0 : 2;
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
      selector: flags.connection ? { connectionId: flags.connection } : null,
    });
    if (flags.json) { if (command === 'status') write(`${JSON.stringify(status, null, 2)}\n`); }
    else {
      line(write, '');
      line(write, 'AgentSam Remote Control');
      line(write, `  Local runtime  ${status.local_runtime.ok ? 'running' : 'stopped'}`);
      line(write, `  Pairing        ${status.pairing.paired ? `${status.pairing.connection_id} · state unknown until doctor probes it` : 'not paired'}`);
      line(write, `  AgentSam host  ${status.pairing.server || '—'}`);
      line(write, `  Remote access  ${status.remote_access.status}`);
      if (status.remote_access.endpoint_url) line(write, `  Endpoint       ${status.remote_access.endpoint_url}`);
      if (status.managed_tunnel.running) line(write, `  Tunnel         ${status.managed_tunnel.provider} · pid ${status.managed_tunnel.pid}`);
      for (const pairing of status.pairings || []) {
        line(write, `  Pairing        ${pairing.connection_id} · ${pairing.instance_id || 'no instance'} · ${pairing.server}${pairing.is_default ? ' · default' : ''}`);
      }
      for (const cr of status.credential_refreshes || []) {
        line(write, cr.state === 'refreshed'
          ? `  Device credential  ${cr.instanceId || cr.connectionId} · minted · scopes ${cr.scopes.join(', ')} · expires ${new Date(cr.expiresAt * 1000).toISOString()}`
          : cr.state === 'enrolled_not_refreshed'
            ? `  Device credential  ${cr.instanceId || cr.connectionId} · enrolled, not refreshed yet`
            : `  Device credential  ${cr.instanceId || cr.connectionId} · refresh failed (${cr.lastError}); current credential kept`);
      }
      if (status.server_error) line(write, `  Server check   unavailable · ${status.server_error}`);
      line(write, '');
    }
    if (command === 'doctor') {
      let verified = false;
      let jsonDoc = { ...status, verified: false };
      const cfg = status.local_runtime.ok && status.pairing.paired ? readConfig(home, env, flags.connection ? { connectionId: flags.connection } : undefined) : null;
      if (cfg) {
        const ready = await (options.verifyExecutionReadinessImpl || verifyExecutionReadiness)({ home, env, fetchImpl: options.runtimeFetchImpl });
        const checks = [];
        const out = flags.json ? (value) => checks.push(String(value).trim()) : write;
        const chain = await reportChain({
          ready, presence: { present: true }, options, env, home, cfg, requestStudio,
          authorityLoader: options.authorityLoader || resolveAccountAuthority, write: out,
        });
        verified = chain.verified;
        jsonDoc = { ...status, chain: { local: Boolean(ready.stages?.execution?.ok), credential: Boolean(ready.ready), inbound: chain.inbound, stages: ready.stages || null, ...(ready.stages ? {} : { stagesUnavailableReason: ready.reason || "measurement_contract_unavailable" }), ...(verified ? {} : { diagnostic: readinessDiagnostic(ready.reason || chain.inbound.reason) }) }, verified };
      }
      if (flags.json) write(`${JSON.stringify(jsonDoc, null, 2)}\n`);
      return verified && status.local_runtime.ok && status.pairing.paired && status.remote_access.configured ? 0 : 2;
    }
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
      // Shutdown's offline report (tunnel: null) is the one canonical
      // endpoint-clearing report; a second report here would duplicate it
      // and bypass the injected report implementation.
      const shutdown = createRemoteShutdown({
        cfg: config, home, env, fetchImpl: options.fetchImpl || options.fetch, reportImpl: report, write,
      });
      const { markedOffline } = await shutdown('stop');
      if (markedOffline) line(write, 'Cleared the registered remote endpoint.');
      else stopFailed = true;
    }
    const code = await runRuntimeImpl(['stop'], { ...options, write, env, home });
    const runtimeCode = typeof code === 'number' ? code : (code?.ok === false ? 2 : 0);
    return runtimeCode || (stopFailed ? 2 : 0);
  }

  if (command === 'upgrade-runtime') {
    // The runtime (agentsamd) is built from the source this package ships, so it only changes
    // when asked to. Pairing, credential and remote-access settings are left exactly as they are:
    // rerunning `remote` afterwards reconnects the same device.
    const stopCode = await runRemote(['stop'], { ...options, env, home, selectedPairing: true });
    if (stopCode !== 0) return stopCode;
    line(write, 'Rebuilding the local runtime from this package…');
    const code = await runRuntimeImpl(['install', '--yes'], { ...options, write, env, home });
    if (code !== 0) {
      line(write, 'The runtime could not be rebuilt. Building it needs the Go toolchain (https://go.dev/dl). The existing runtime was left in place.');
      return 2;
    }
    line(write, 'Runtime updated. Run remote to reconnect this computer.');
    return 0;
  }

  if (command === 'disconnect') {
    const stopCode = await runRemote(['stop'], { ...options, env, home, selectedPairing: true });
    if (stopCode !== 0) return stopCode;
    return runDisconnectImpl(flags.connection ? ['--yes', '--connection', flags.connection] : ['--yes'], { ...options, write, env, home, presenceAlreadyStopped: true });
  }

  return 0;
}
