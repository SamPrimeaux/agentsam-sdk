/**
 * Interactive Agent Sam setup — discover → plan → approve → execute → verify + receipt.
 */
import readline from 'node:readline/promises';
import fs from 'node:fs';
import os from 'node:os';
import { stdin as input, stdout as output } from 'node:process';
import { discoverEnvironment, renderEnvironment } from '../lib/setup/discover.js';
import { buildSetupPlan, renderSetupPlan } from '../lib/setup/planner.js';
import {
  collectGooglePermissionInventory,
  executeSetupPlan,
} from '../lib/setup/execute.js';
import { listCapabilityRecipes } from '../lib/setup/recipes.js';
import {
  planRuntimeSetup,
  renderRuntimePlan,
  writeRuntimePlanReceipt,
  writeRuntimeInstallReceipt,
  RUNTIME_PROFILES,
  RUNTIME_PROFILE_ALIASES,
  preferredAgentsamdPath, installedAgentsamdPath,
} from '../lib/setup/runtime.js';
import { readMachineConfig, listMachineConfigs, pairThisMachine, findMachineConnection, verifyMachineCredential } from '../remote-control/machine-connection.js';
import { withRecoveryLock } from '../remote-control/recovery-lock.js';
import { readAccountSession } from '../lib/account-session.js';
import { resolveLocalStudioHostOrigin } from '../lib/app-authority.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { runRuntime, probeAgentsamd, listenAddr } from './runtime.js';
import { getCliCommand } from '../cli/command-catalog.js';
import { usageError, processError } from '../errors/index.js';
import { assertExecutionLane } from '../lib/setup/execution-lane.js';

function writeLine(write, value = '') {
  write(`${value}\n`);
}

function catalogCommand(id, args = '') {
  const entry = getCliCommand(id);
  if (!entry) throw processError(`setup_next_command_not_catalogued: ${id}`, { command: 'agentsam setup' });
  return `agentsam ${entry.id}${args ? ` ${args}` : ''}`;
}

export function setupNextCommands(capabilityIds = []) {
  const commands = [
    catalogCommand('status'),
    catalogCommand('capabilities'),
    catalogCommand('google-cloud', 'doctor'),
  ];
  if (capabilityIds.includes('google.cloud')) {
    commands.push(catalogCommand('setup', 'google.cloud --inventory'));
  }
  if (capabilityIds.includes('image.vectorize')) {
    commands.push(catalogCommand('capabilities', 'image.vectorize'));
  }
  return [...new Set(commands)];
}

function writeSetupNext(write, capabilityIds = []) {
  writeLine(write, '  Next');
  for (const command of setupNextCommands(capabilityIds)) writeLine(write, `    ${command}`);
  writeLine(write, '');
}

function printHelp(write) {
  writeLine(write, '');
  writeLine(write, '  Agent Sam · setup');
  writeLine(write, '');
  writeLine(write, '  agentsam setup                      interactive discover + plan');
  writeLine(write, '  agentsam setup --yes                 approve plan non-interactively');
  writeLine(write, '  agentsam setup --dry-run             plan only');
  writeLine(write, '  agentsam setup runtime               Discover → profiles → GOAP → receipts');
  writeLine(write, '  agentsam setup runtime --profile native_host --yes [--lane local|remote|sandbox] [--substrate host|vm|container]');
  writeLine(write, '  agentsam setup image.vectorize       specific capability');
  writeLine(write, '  agentsam setup google.cloud');
  writeLine(write, '  agentsam setup google.cloud --inventory');
  writeLine(write, '  agentsam setup --list');
  writeLine(write, '  agentsam setup --json');
  writeLine(write, '');
  writeLine(write, '  Stages: discover → plan → explain → approve → execute → verify + receipt');
  writeLine(write, '  Native installers: Homebrew / apt / winget / npm — Agent Sam does not replace them.');
  writeLine(write, '');
}

async function confirmProceed(write, { yes = false } = {}) {
  if (yes) return true;
  if (!input.isTTY || !output.isTTY) {
    writeLine(write, '  Non-interactive shell — pass --yes to execute, or --dry-run to plan only.');
    return false;
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = String(await rl.question('  Proceed? [y/N] ')).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

function parseRuntimeSetupArgs(argv = []) {
  const parsed = {
    profileId: null,
    list: argv.includes('--list'),
    json: argv.includes('--json'),
    yes: argv.includes('--yes') || argv.includes('-y'),
    dryRun: argv.includes('--dry-run'),
    name: '',
    lane: 'local',
    substrate: 'host',
    host: '',
    endpointUrl: '',
    instanceId: '',
    runtimeName: '',
    recoverConnectionId: '',
    pairCode: '',
    connectionId: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile' || arg === '-p') parsed.profileId = String(argv[++i] || '').trim();
    else if (arg.startsWith('--profile=')) parsed.profileId = arg.slice('--profile='.length).trim();
    else if (arg === '--name') parsed.name = String(argv[++i] || '').trim();
    else if (arg === '--lane') parsed.lane = String(argv[++i] || '').trim().toLowerCase();
    else if (arg === '--substrate') parsed.substrate = String(argv[++i] || '').trim().toLowerCase();
    else if (arg === '--host') parsed.host = String(argv[++i] || '').trim();
    else if (arg === '--instance-id') parsed.instanceId = String(argv[++i] || '').trim();
    else if (arg === '--runtime-name') parsed.runtimeName = String(argv[++i] || '').trim();
    else if (arg === '--pair-code') parsed.pairCode = String(argv[++i] || '').trim();
    else if (arg === '--connection') parsed.connectionId = String(argv[++i] || '').trim();
    else if (arg === '--recover-connection') parsed.recoverConnectionId = String(argv[++i] || '').trim();
    else if (arg === '--endpoint-url' || arg === '--endpoint') parsed.endpointUrl = String(argv[++i] || '').trim();
    else if (['--list', '--json', '--yes', '-y', '--dry-run'].includes(arg)) { /* already captured */ }
    else if (arg === 'help' || arg === '--help' || arg === '-h') parsed.help = true;
    else if (arg.startsWith('-')) throw usageError(`unexpected setup runtime argument: ${arg}`, { command: 'agentsam setup' });
  }
  if (parsed.pairCode && (!/^agsm-[A-Za-z0-9-]+$/.test(parsed.pairCode) || !parsed.connectionId || !parsed.instanceId)) throw usageError('Pairing requires a valid one-time code and exact device and connection IDs.', { command: 'agentsam setup' });
  assertExecutionLane(parsed, { command: 'agentsam setup', subject: 'runtime' });
  if (parsed.endpointUrl && !/^https:\/\//i.test(parsed.endpointUrl)) throw usageError('endpoint-url must be an externally reachable HTTPS URL', { command: 'agentsam setup' });
  if (parsed.recoverConnectionId && !/^conn_[A-Za-z0-9_-]{4,80}$/.test(parsed.recoverConnectionId)) throw usageError('--recover-connection requires a connection ID (conn_…).', { command: 'agentsam setup' });
  return parsed;
}

function sanitizeMachine(machine = {}) {
  return {
    instanceId: machine.instanceId || machine.instance_id || null,
    connectionId: machine.connectionId || machine.connection_id || null,
    name: machine.name || null,
    status: machine.status || null,
    executionLane: machine.executionLane || machine.execution_lane || null,
    substrate: machine.substrate || null,
    runtimeName: machine.runtimeName || machine.runtime_name || null,
    runtimeAdapter: machine.runtimeAdapter || machine.runtime_adapter || 'agentsamd',
    transport: machine.transport || null,
    isActive: Boolean(machine.isActive ?? machine.is_active),
    isDefault: Boolean(machine.isDefault ?? machine.is_default),
    endpointUrl: machine.endpointUrl || machine.endpoint_url || null,
    lastSeenAt: machine.lastSeenAt || machine.last_seen_at || null,
  };
}

export async function runSetupRuntime(argv = [], options = {}) {
  const write = options.write || ((value) => process.stdout.write(value));
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const parsed = parseRuntimeSetupArgs(argv);
  const planRuntimeSetupImpl = options.planRuntimeSetupImpl || planRuntimeSetup;
  const writePlanReceipt = options.writeRuntimePlanReceiptImpl || writeRuntimePlanReceipt;
  const writeInstallReceipt = options.writeRuntimeInstallReceiptImpl || writeRuntimeInstallReceipt;
  const readConfig = options.readMachineConfigImpl || readMachineConfig;
  const pairMachine = options.pairThisMachineImpl || pairThisMachine;
  const requestStudio = options.studioRequestImpl || studioRequest;
  const runRuntimeImpl = options.runRuntimeImpl || runRuntime;
  const probeRuntime = options.probeAgentsamdImpl || probeAgentsamd;
  const verifyCredential = options.verifyMachineCredentialImpl || verifyMachineCredential;
  // Real state transitions only: the caller renders what actually happened.
  const emit = (stage, detail = {}) => { try { options.onState?.({ stage, ...detail }); } catch { /* presentation never affects setup */ } };

  if (parsed.help) {
    writeLine(write, '');
    writeLine(write, '  agentsam setup runtime [--profile native_host] [--yes]');
    writeLine(write, '    [--name <label>] [--lane local|remote|sandbox] [--substrate host|vm|container|sandbox]');
    writeLine(write, '    [--host <AgentSam-origin>] [--endpoint-url <https-url>] [--dry-run] [--json]');
    writeLine(write, '    [--recover-connection <conn_id>]  re-pair an existing device whose credential is not on this computer');
    writeLine(write, '  The CLI installs the same agentsamd binary on the selected target; provider provisioning remains with connected plugins.');
    writeLine(write, '  The legacy my_computer profile name remains an alias for native_host.');
    writeLine(write, '');
    return 0;
  }

  if (parsed.list) {
    if (parsed.json) write(`${JSON.stringify(RUNTIME_PROFILES, null, 2)}\n`);
    else {
      writeLine(write, '');
      writeLine(write, '  Runtime profiles');
      for (const profile of RUNTIME_PROFILES) writeLine(write, `    ${profile.id.padEnd(18)} ${profile.label} — ${profile.description}`);
      writeLine(write, '');
    }
    return 0;
  }

  const profileId = parsed.profileId ? (RUNTIME_PROFILE_ALIASES[parsed.profileId] || parsed.profileId) : 'native_host';
  const plan = await planRuntimeSetupImpl({
    home,
    env,
    profileId,
    executionLane: parsed.lane,
    substrate: parsed.substrate,
  });
  const planPath = writePlanReceipt(plan, home, env);
  if (!options.consumerRemote) write(renderRuntimePlan(plan));
  else if (parsed.dryRun) writeLine(write, `  ${plan.recommended?.eligible ? "✓ This computer is ready for pairing." : "✕ Machine runtime prerequisites are missing."}`);

  if (parsed.json && (parsed.dryRun || !parsed.yes)) {
    write(`${JSON.stringify({ plan, plan_receipt: planPath, executed: false }, null, 2)}\n`);
    return plan.recommended?.eligible ? 0 : 2;
  }
  if (parsed.dryRun || !parsed.yes) {
    if (!options.consumerRemote) {
      writeLine(write, `  Plan receipt  ${planPath}`);
      writeLine(write, '  Pass --yes to register and pair this runtime with the selected AgentSam account.');
    }
    writeLine(write, '');
    return 0;
  }

  const recommended = plan.recommended;
  if (!recommended?.eligible || recommended.profile.id !== 'native_host') {
    writeLine(write, '  ✕ Native runtime prerequisites are not satisfied. Resolve the listed capabilities before execution.');
    return 2;
  }

  const session = readAccountSession({ env, home });
  // One computer runs several instances/accounts: select the pairing the
  // caller named, or add a new one beside the existing pairings. Never block
  // on "already paired" — that was the singleton machine.json assumption.
  const listConfigs = options.listMachineConfigsImpl
    || (options.readMachineConfigImpl
      ? async () => { const cfg = await readConfig(home, env); return cfg ? [cfg] : []; }
      : async () => listMachineConfigs(home, env));
  const allConfigs = await listConfigs(home, env);
  const byInstance = parsed.instanceId ? allConfigs.find((cfg) => cfg.instanceId === parsed.instanceId) : null;
  const hostOrigin = String(parsed.host || byInstance?.server || allConfigs[0]?.server || session?.host_origin || resolveLocalStudioHostOrigin({ root: options.root }) || '').trim().replace(/\/+$/, '');
  if (!hostOrigin) throw usageError('local_studio_host_required: use --host', { command: 'agentsam setup', hint: 'Run agentsam setup runtime --host <https://your-installation>.' });
  if (byInstance?.server && new URL(byInstance.server).origin !== new URL(hostOrigin).origin) {
    throw usageError(`Instance ${parsed.instanceId} is already paired with ${byInstance.server}, not ${hostOrigin}. Re-run without --instance-id to add a separate pairing for ${hostOrigin}, or drop --host to keep using ${byInstance.server}.`, { command: 'agentsam setup' });
  }
  const existingConfig = parsed.instanceId
    ? (byInstance || null)
    : (parsed.host
      ? (allConfigs.find((cfg) => { try { return new URL(cfg.server).origin === new URL(hostOrigin).origin; } catch { return false; } }) || null)
      : (allConfigs[0] || null));
  const request = (pathname, method = 'GET', body) => requestStudio(pathname, {
    method,
    ...(body !== undefined ? { body } : {}),
    env,
    home,
    fetchImpl: options.fetchImpl,
    authorityLoader: options.authorityLoader,
    authorityMode: 'account',
    accountId: options.accountId,
    hostOrigin,
    root: options.root,
  });

  let created = null;
  let machineConfig = existingConfig;
  let machineRecord = null;
  let paired = false;
  let stoppedExisting = false;
  let serviceResult = { status: 'not_started' };
  let localProbe = await probeRuntime({ env });
  if (env.AGENTSAM_RC_PROFILE && localProbe.ok && !machineConfig) throw processError('The selected pairing listener is already occupied; no credentials were changed.', { command: 'agentsam setup' });

  // Pairing rotates the local machine credential. Stop an already-running
  // daemon first so it cannot keep using the pre-enrollment token.
  const pairWithCode = async (code, cleanupConnectionId = null) => {
    if (localProbe.ok) {
      await runRuntimeImpl(['stop'], { home, env, write: () => {} });
      const stoppedProbe = await probeRuntime({ env });
      localProbe = stoppedProbe;
      if (stoppedProbe.ok) {
        if (cleanupConnectionId) {
          try { await request(`/api/machines/${encodeURIComponent(cleanupConnectionId)}`, 'DELETE'); } catch { /* best-effort cleanup of an unpaired record */ }
        }
        throw processError('agentsamd_stop_incomplete: the existing daemon is still listening; no credential was replaced', { command: 'agentsam setup' });
      }
      stoppedExisting = true;
    }
    const pairResult = await pairMachine({
      server: hostOrigin,
      code,
      endpointUrl: parsed.endpointUrl || (env.AGENTSAMD_LISTEN ? 'http://' + listenAddr(env).replace(/^https?:\/\//, '') : undefined),
      ...(options.accountId ? { accountId: options.accountId } : {}),
      ...(created?.instanceId || recovered?.instanceId || parsed.instanceId ? { instanceId: created?.instanceId || recovered?.instanceId || parsed.instanceId } : {}),
      ...(created?.connectionId || recovered?.connectionId || parsed.connectionId ? { connectionId: created?.connectionId || recovered?.connectionId || parsed.connectionId } : {}),
      fetch: options.fetchImpl || options.fetch || fetch,
      home,
      env,
    });
    paired = true;
    machineConfig = pairResult?.cfg
      || await readConfig(home, env, cleanupConnectionId ? { connectionId: cleanupConnectionId } : undefined);
  };
  // Credential recovery for an existing connection uses the canonical,
  // account-authorized rotation: the device keeps its instance and connection
  // identity, and the previous credential is revoked only when the new one is
  // redeemed. Never a new machine, never a deleted record.
  const recoverConnection = async (connectionId) => {
    const rotated = await request(`/api/machines/${encodeURIComponent(connectionId)}/rotate`, 'POST', { recover: true, expiresInSeconds: 900 });
    if (!rotated?.code || rotated.connectionId !== connectionId) throw processError('machine_rotation_response_incomplete', { command: 'agentsam setup' });
    if (parsed.instanceId && rotated.instanceId && rotated.instanceId !== parsed.instanceId) {
      throw processError('machine_recovery_connection_mismatch: the connection belongs to a different device', { command: 'agentsam setup' });
    }
    recovered = { connectionId, instanceId: rotated.instanceId || parsed.instanceId || null };
    await pairWithCode(rotated.code);
  };
  let recovered = null;

  try {
    // A named runtime that is not the selected pairing is an additional
    // runtime on this same computer: add it beside the existing pairing
    // instead of refusing. (Skipped when --instance-id named the pairing.)
    if (!parsed.pairCode && machineConfig?.connectionId && parsed.runtimeName && !parsed.instanceId) {
      const list = await request('/api/machines');
      const record = findMachineConnection(list?.machines || [], machineConfig.connectionId);
      if (record && record.runtimeName && record.runtimeName !== parsed.runtimeName) machineConfig = null;
    }
    if (parsed.pairCode) {
      const list = await request('/api/machines');
      const target = findMachineConnection(list?.machines || [], parsed.connectionId);
      if (!options.accountId || !target || (target.instanceId || target.instance_id) !== parsed.instanceId || (machineConfig && machineConfig.connectionId !== parsed.connectionId)) throw processError('The pairing code target is not the selected account-owned connection; no credential changed.', { command: 'agentsam setup' });
      await pairWithCode(parsed.pairCode);
    } else if (machineConfig?.connectionId || machineConfig?.connection_id) {
      const connectionId = machineConfig.connectionId || machineConfig.connection_id;
      const list = await request('/api/machines');
      machineRecord = findMachineConnection(list?.machines || [], connectionId);
      if (!machineRecord) throw processError('The saved machine connection is not owned by the selected account.', { command: 'agentsam setup' });
      if ((parsed.instanceId && parsed.instanceId !== (machineRecord.instanceId || machineRecord.instance_id)) || (parsed.connectionId && parsed.connectionId !== connectionId)) throw processError('This runtime belongs to another device or connection. No pairing state was changed.', { command: 'agentsam setup' });
      if (parsed.runtimeName && machineRecord && machineRecord.runtimeName !== parsed.runtimeName) throw usageError('This state directory already belongs to a different runtime. Use a separate AGENTSAM_HOME.', { command: 'agentsam setup' });
      if (!machineRecord) throw processError(`existing_machine_connection_not_owned:${connectionId}`, { command: 'agentsam setup' });
      // Drift is established by the account authority, never inferred from a
      // missing or unreadable local file: the saved credential is asked about
      // (read-only), and the server's own runtime health is consulted.
      const verification = await verifyCredential(machineConfig, { fetch: options.fetchImpl || options.fetch || fetch, home, env });
      if (parsed.instanceId && parsed.instanceId !== machineConfig.instanceId && !(verification.state === 'valid' && verification.instanceId === parsed.instanceId)) throw processError('The saved device ID disagrees with the account registry and could not be verified. No credentials were changed.', { command: 'agentsam setup' });
      const runtimeRejected = machineRecord.healthError === 'runtime_token_rejected';
      emit('credential.checked', { state: verification.state, runtimeRejected, connectionId });
      if (verification.state === 'superseded') {
        throw processError('machine_connection_superseded: another runtime replaced this connection. Run `agentsam remote --logout`, then reconnect to enroll this computer again.', { command: 'agentsam setup' });
      }
      if (verification.state === 'rejected' || runtimeRejected) {
        if (options.consumerRemote && runtimeRejected) writeLine(write, '  ◇ Runtime credential out of sync — renewing it for this device');
        const stale = machineConfig.credential;
        await withRecoveryLock(home, env, async () => {
          const current = await readConfig(home, env, { connectionId });
          if (current?.credential && current.credential !== stale
            && (await verifyCredential(current, { fetch: options.fetchImpl || options.fetch || fetch, home, env })).state === 'valid') {
            machineConfig = current;
            emit('credential.recovered_by_peer', { connectionId });
            return;
          }
          await recoverConnection(connectionId);
          emit('credential.recovered', { connectionId });
        }, { connectionId });
      }
      if (parsed.endpointUrl) {
        await request(`/api/machines/${encodeURIComponent(connectionId)}/tunnel`, 'PUT', {
          provider: 'manual',
          publicUrl: parsed.endpointUrl,
        });
      }
    } else if (parsed.recoverConnectionId) {
      // No saved credential on this computer: the account authority holds a
      // live one for this device, so recovery is the only way to reconnect.
      emit('credential.absent_locally', { connectionId: parsed.recoverConnectionId });
      await withRecoveryLock(home, env, async () => {
        const current = await readConfig(home, env, { connectionId: parsed.recoverConnectionId });
        if (current?.connectionId === parsed.recoverConnectionId
          && (await verifyCredential(current, { fetch: options.fetchImpl || options.fetch || fetch, home, env })).state === 'valid') {
          machineConfig = current;
          emit('credential.recovered_by_peer', { connectionId: parsed.recoverConnectionId });
          return;
        }
        await recoverConnection(parsed.recoverConnectionId);
        emit('credential.recovered', { connectionId: parsed.recoverConnectionId });
      }, { connectionId: parsed.recoverConnectionId });
    } else {
      // Create the durable account-owned instance + connection in one API
      // transaction. This replaces the old GOAP-only planned records.
      try {
        created = await request('/api/machines', 'POST', {
          name: parsed.name || os.hostname(),
          executionLane: parsed.lane,
          substrate: parsed.substrate,
          expiresInSeconds: 900,
          ...(parsed.instanceId ? { instanceId: parsed.instanceId } : {}),
          ...(parsed.runtimeName ? { runtimeName: parsed.runtimeName } : {}),
        });
      } catch (error) {
        if (error?.code !== 'machine_runtime_already_paired') throw error;
        const existing = error.payload?.connectionId;
        throw processError(`machine_runtime_already_paired: this device is already paired, but its credential is not on this computer. Run \`agentsam remote\` to reconnect it${existing ? `, or agentsam setup runtime --yes --instance-id ${parsed.instanceId} --recover-connection ${existing}` : ''}.`, { command: 'agentsam setup' });
      }
      if (!created?.instanceId || !created?.connectionId || !created?.code) {
        throw processError('machine_registration_response_incomplete', { command: 'agentsam setup' });
      }
      if (parsed.runtimeName && created.runtimeName !== parsed.runtimeName) throw processError('The selected AgentSam host does not support named runtime enrollment.', { command: 'agentsam setup' });

      await pairWithCode(created.code, created.connectionId);
    }

    const binaryPath = preferredAgentsamdPath(home, env);
    if (!localProbe.ok) {
      if (installedAgentsamdPath(home, env) || plan.facts.agentsamd.installed) {
        let code = await runRuntimeImpl(['start'], { home, env, write: () => {} });
        if (code !== 0) code = await runRuntimeImpl(['install', '--yes'], { home, env, write });
        serviceResult = { status: code === 0 ? 'started_or_repaired' : 'failed', code };
        if (code !== 0) throw processError(`agentsamd_start_failed:${code}`, { command: 'agentsam setup', nativeExitCode: code });
      } else {
        const code = await runRuntimeImpl(['install', '--yes'], { home, env, write });
        serviceResult = { status: code === 0 ? 'installed_and_started' : 'failed', code };
        if (code !== 0) throw processError(`agentsamd_install_failed:${code}`, { command: 'agentsam setup', nativeExitCode: code });
      }
    } else {
      serviceResult = { status: 'reused_running' };
    }

    localProbe = await probeRuntime({ env });
    const connectionId = machineConfig?.connectionId || machineConfig?.connection_id || created?.connectionId || recovered?.connectionId;
    const list = await request('/api/machines');
    machineRecord = findMachineConnection(list?.machines || [], connectionId) || machineRecord;
    if (!machineRecord) throw processError('machine_connection_not_visible_after_pairing', { command: 'agentsam setup' });

    const machine = sanitizeMachine(machineRecord);
    const remoteAccessReady = Boolean(machine.isActive && machine.endpointUrl);
    const binaryReady = installedAgentsamdPath(home, env) || plan.facts.agentsamd.installed || ['installed_and_started', 'started_or_repaired', 'reused_running'].includes(serviceResult.status);
    const actionSteps = [
      { action_id: 'ensure_agentsamd_binary', status: binaryReady ? 'completed' : 'failed', evidence: binaryPath },
      { action_id: 'create_instance_record', status: created ? 'created' : 'reused', evidence: machine.instanceId },
      { action_id: 'create_connection_record', status: created ? 'created' : 'reused', evidence: machine.connectionId },
      ...(recovered ? [{ action_id: 'recover_runtime_credential', status: 'completed', evidence: recovered.connectionId }] : []),
      { action_id: 'configure_transport', status: 'completed', evidence: machine.transport || 'pairing' },
      { action_id: 'install_runtime_service', status: localProbe.ok ? 'completed' : 'failed', evidence: serviceResult.status },
      { action_id: 'enroll_runtime', status: paired || Boolean(machineConfig) ? 'completed' : 'reused', evidence: machine.connectionId },
      { action_id: 'health_probe', status: localProbe.ok ? 'completed' : 'failed', evidence: localProbe.url || localProbe.error },
    ];
    const executedActionIds = actionSteps.filter((step) => ['completed', 'created', 'reused'].includes(step.status)).map((step) => step.action_id);
    const pendingActionIds = actionSteps.filter((step) => step.status === 'failed').map((step) => step.action_id);
    const goapExecution = {
      status: pendingActionIds.length ? 'partial' : 'completed',
      executed_action_ids: executedActionIds,
      pending_action_ids: pendingActionIds,
      steps: actionSteps,
    };
    const remoteAccess = {
      status: remoteAccessReady ? 'configured' : 'paired_only',
      endpoint_url: machine.endpointUrl,
      note: remoteAccessReady
        ? 'An HTTPS endpoint is registered. The corresponding tunnel/provider process must remain running on the target.'
        : 'The account-owned machine and runtime are paired, but no externally reachable endpoint is registered. Remote execution needs a connected tunnel/relay provider.',
    };

    const receiptPath = writeInstallReceipt({
      product: 'agentsam-setup-runtime',
      profile_id: 'native_host',
      target: recommended.target,
      goap: recommended.goap,
      goap_execution: goapExecution,
      adapter_apply: serviceResult,
      machine,
      remote_access: remoteAccess,
      local_health_probe: { ok: Boolean(localProbe.ok), url: localProbe.url || null, error: localProbe.error || null },
      plan_receipt: planPath,
    }, home, env);

    if (options.consumerRemote) {
      writeLine(write, `  ✓ ${paired || recovered ? 'Device paired' : 'Device already paired'}: ${machine.name || os.hostname()}`);
      writeLine(write, localProbe.ok ? '  ✓ Machine runtime ready' : '  ✕ Machine runtime is not responding');
    } else {
    writeLine(write, `  ✓ Account machine  ${machine.instanceId}`);
    writeLine(write, `  ✓ Connection       ${machine.connectionId}`);
    writeLine(write, `  ✓ Runtime          ${localProbe.ok ? 'healthy' : 'not healthy'}`);
    writeLine(write, `  Remote access      ${remoteAccess.status}`);
    if (!remoteAccessReady) {
      writeLine(write, `  Configure later    agentsam rc machines tunnel --connection ${machine.connectionId} --provider <provider> --url <https-url>`);
    }
    if (parsed.substrate !== 'host') {
      writeLine(write, `  Substrate          ${parsed.substrate} (provisioned by its connected provider; this command installs/pairs the runtime inside it)`);
    }
    writeLine(write, `  ✓ Setup receipt    ${receiptPath}`);
    writeLine(write, '');

    }

    if (parsed.json) write(`${JSON.stringify({ plan, plan_receipt: planPath, install_receipt: receiptPath, machine, remote_access: remoteAccess, goap_execution: goapExecution, local_health_probe: localProbe }, null, 2)}\n`);
    return pendingActionIds.length ? 2 : 0;
  } catch (error) {
    if (stoppedExisting) {
      try { await runRuntimeImpl(['start'], { home, env, write: () => {} }); } catch { /* retain original setup error */ }
    }
    if (created?.connectionId) {
      const receiptPath = writeInstallReceipt({
        product: 'agentsam-setup-runtime',
        profile_id: 'native_host',
        target: recommended.target,
        goap: recommended.goap,
        goap_execution: {
          status: 'partial',
          executed_action_ids: ['create_instance_record', 'create_connection_record'],
          pending_action_ids: ['configure_transport', 'enroll_runtime', 'install_runtime_service', 'health_probe'],
          error: String(error?.message || error),
        },
        machine: { instanceId: created.instanceId, connectionId: created.connectionId, status: 'pending_pairing' },
        plan_receipt: planPath,
      }, home, env);
      writeLine(write, `  ✕ ${options.consumerRemote ? "Device connection incomplete" : "Runtime setup incomplete"}: ${error?.message || error}`);
      if (!options.consumerRemote) {
        writeLine(write, `  Pairing record     ${created.connectionId}`);
        writeLine(write, `  Retry pairing      agentsam rc machines rotate --connection ${created.connectionId}`);
        writeLine(write, `  Partial receipt    ${receiptPath}`);
      } else writeLine(write, "  Run AgentSam Remote again to retry the connection.");
      writeLine(write, '');
      if (parsed.json) write(`${JSON.stringify({ ok: false, error: String(error?.message || error), plan_receipt: planPath, install_receipt: receiptPath, connection_id: created.connectionId }, null, 2)}\n`);
      return 2;
    }
    throw error;
  }
}

export async function runSetup(argv = [], options = {}) {
  const write = options.write || ((s) => process.stdout.write(s));
  const env = options.env || process.env;
  const json = argv.includes('--json');
  const yes = argv.includes('--yes') || argv.includes('-y');
  const dryRun = argv.includes('--dry-run');
  const inventory = argv.includes('--inventory');
  const args = argv.filter(
    (a) => !['--json', '--yes', '-y', '--dry-run', '--inventory', '--list', 'help', '--help', '-h', '--profile', '-p'].includes(a)
      && !String(a).startsWith('--profile='),
  );

  if (argv.includes('help') || argv.includes('--help') || argv.includes('-h')) {
    printHelp(write);
    return 0;
  }

  if (args[0] === 'runtime') {
    return runSetupRuntime(argv.filter((a) => a !== 'runtime'), options);
  }

  if (argv.includes('--list')) {
    const recipes = listCapabilityRecipes();
    if (json) {
      write(JSON.stringify(recipes.map((r) => ({
        id: r.id,
        displayName: r.displayName,
        description: r.description,
        risk: r.risk,
      })), null, 2) + '\n');
    } else {
      writeLine(write, '');
      writeLine(write, '  Installable capabilities');
      for (const r of recipes) {
        writeLine(write, `    ${r.id.padEnd(22)} ${r.displayName}`);
      }
      writeLine(write, '');
    }
    return 0;
  }

  if (args[0] === 'google.cloud' && inventory) {
    const inv = await collectGooglePermissionInventory({ env });
    if (json) write(JSON.stringify(inv, null, 2) + '\n');
    else {
      writeLine(write, '');
      writeLine(write, '  Agent Sam · Google Cloud permission inventory');
      writeLine(write, '');
      const active = inv.config?.core?.account || '(unset)';
      const project = inv.config?.core?.project || '(unset)';
      writeLine(write, `  active account   ${active}`);
      writeLine(write, `  project          ${project}`);
      writeLine(write, `  auth accounts    ${(inv.auth_list || []).length}`);
      const scopes = String(inv.user_token_scopes?.scope || '').split(/\s+/).filter(Boolean);
      writeLine(write, `  token scopes     ${scopes.length ? scopes.length : 'unknown'}`);
      for (const s of scopes.slice(0, 12)) writeLine(write, `    • ${s}`);
      const roles = inv.iam_roles_for_active_user?.roles || [];
      writeLine(write, `  IAM roles        ${roles.length ? roles.join(', ') : '—'}`);
      writeLine(write, `  projects visible ${(inv.projects || []).length}`);
      writeLine(write, `  billing accts    ${(inv.billing_accounts || []).length}`);
      if (inv.errors?.length) {
        writeLine(write, '');
        writeLine(write, '  Errors');
        for (const e of inv.errors) writeLine(write, `    ✕ ${e}`);
      }
      writeLine(write, '');
      writeLine(write, '  Next');
      writeLine(write, `    ${catalogCommand('google-cloud', 'auth login')}`);
      writeLine(write, `    ${catalogCommand('google-cloud', 'connection set --identity EMAIL --project PROJECT')}`);
      writeLine(write, `    ${catalogCommand('google-cloud', 'doctor')}`);
      writeLine(write, '');
    }
    return inv.errors?.length ? 2 : 0;
  }

  const capabilityIds = args.length ? args : listCapabilityRecipes().map((r) => r.id);
  const environment = await discoverEnvironment({ env });
  const plan = await buildSetupPlan({ environment, capabilityIds });

  if (json && dryRun) {
    write(JSON.stringify({ environment, plan }, null, 2) + '\n');
    return 0;
  }

  write(renderEnvironment(environment));
  write(renderSetupPlan(plan));

  if (dryRun || !plan.would_install.length) {
    if (!plan.would_install.length) {
      writeLine(write, '  ✓ setup complete — requested capabilities already satisfied');
      writeSetupNext(write, capabilityIds);
    }
    if (json) write(JSON.stringify({ environment, plan, executed: false }, null, 2) + '\n');
    return 0;
  }

  const approved = await confirmProceed(write, { yes });
  if (!approved) {
    writeLine(write, '  Cancelled. Re-run with --yes to install, or --dry-run to plan only.');
    writeLine(write, '');
    return 1;
  }

  const receipt = await executeSetupPlan(plan, { env, write, home: options.home });
  writeLine(write, '');
  writeLine(write, receipt.ok ? '  ✓ Agent Sam setup complete' : '  ✕ Setup finished with failures');
  writeLine(write, `  Receipt  ${receipt.path}`);
  writeLine(write, '');
  writeSetupNext(write, capabilityIds);

  if (json) write(JSON.stringify({ environment, plan, receipt }, null, 2) + '\n');
  return receipt.ok ? 0 : 2;
}
