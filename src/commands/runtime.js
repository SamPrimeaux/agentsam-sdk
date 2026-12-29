/**
 * agentsam runtime — local machine runtime (agentsamd) install / doctor / status.
 * Distinct from agentsam go (cloud service agentsam-go-worker).
 */
import fs from 'node:fs';
import { processError } from '@inneranimalmedia/agentsam-errors';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  discoverRuntimeFacts,
  preferredAgentsamdPath, installedAgentsamdPath, legacyAgentsamdPath,
  agentsamHomeDir,
  ensureRuntimeStateDir,
  runtimeStateDir,
  writeRuntimeInstallReceipt,
  RUNTIME_SETUP_SCHEMA,
} from '../lib/setup/runtime.js';
import {
  runtimeLaunchLabel,
  writeLaunchAgent,
  writeWindowsScheduledTask,
  startWindowsScheduledTask,
  stopWindowsScheduledTask,
  bootstrapDarwinLaunchAgent,
  unloadDarwinLaunchAgent,
  darwinLaunchAgentStatus,
  setDarwinLaunchAgentEnabled,
  writeSystemdUserService,
  systemdUserStatus,
  controlSystemdUserService,
} from '../lib/setup/runtime-persist.js';
import { signLocalBinary } from '../lib/setup/macos-signing.js';
import { runConnect, runDisconnect, CONNECT_HELP } from './runtime-connect.js';
import { linuxScopedProcessIdentity } from '../remote-control/process-identity.js';
import { agentsamdBuildLdflags } from '../go/build-metadata.js';
import { runContainer } from './container.js';
import { RUNTIME_PROTOCOL_SCHEMA } from '../../packages/runtime-protocol/src/index.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const GO_RUNTIME_ROOT = path.join(REPO_ROOT, 'apps/agentsam-go-worker/runtime');
const AGENTSAMD_MAIN = path.join(GO_RUNTIME_ROOT, 'cmd/agentsamd');

function writeLine(write, value = '') {
  write(`${value}\n`);
}

function printHelp(write) {
  writeLine(write, '');
  writeLine(write, '  Agent Sam · runtime');
  writeLine(write, '');
  writeLine(write, '  Get started');
  writeLine(write, '    agentsam runtime connect       Connect this runtime to an AgentSam host (guided)');
  writeLine(write, '    agentsam runtime disconnect    Stop being connected');
  writeLine(write, '');
  writeLine(write, '  Day to day');
  writeLine(write, '    agentsam runtime status        Is it connected and running?');
  writeLine(write, '    agentsam runtime start         Start the background service');
  writeLine(write, '    agentsam runtime stop          Stop it (still starts at next login)');
  writeLine(write, '    agentsam runtime disable       Stop it and do not start at login');
  writeLine(write, '    agentsam runtime enable        Start automatically (macOS login, Linux boot)');
  writeLine(write, '');
  writeLine(write, '  When something is wrong');
  writeLine(write, '    agentsam runtime doctor        Check everything and say what to fix');
  writeLine(write, '    agentsam runtime probe         Quick "is it answering?" test');
  writeLine(write, '');
  writeLine(write, '  Advanced');
  writeLine(write, '    agentsam runtime install       Build and install the background service (agentsamd)');
  writeLine(write, '    agentsam runtime container     Apple Container / Docker: providers, setup, list, create, shell');
  writeLine(write, '    agentsam tunnel                Configure a supported tunnel for this runtime');
  writeLine(write, '');
  writeLine(write, '  Add --json to status/doctor/probe for machine-readable output.');
  writeLine(write, '');
}

function pidPath(home = os.homedir(), env = process.env) {
  return path.join(runtimeStateDir(home, env), 'agentsamd.pid');
}

export function listenAddr(env = process.env) {
  return String(env.AGENTSAMD_LISTEN || '127.0.0.1:18765').trim();
}

function darwinPlistPath(home, env) {
  return path.join(home, 'Library', 'LaunchAgents', `${runtimeLaunchLabel(env)}.plist`);
}

async function buildAgentsamd(write, home, env) {
  if (!fs.existsSync(path.join(AGENTSAMD_MAIN, 'main.go'))) {
    throw processError(`agentsamd source missing at ${AGENTSAMD_MAIN}`, { command: 'agentsam runtime' });
  }
  const out = preferredAgentsamdPath(home, env);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  writeLine(write, `  Building agentsamd → ${out}`);
  await execFileAsync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags', agentsamdBuildLdflags(REPO_ROOT, GO_RUNTIME_ROOT), '-o', out, './cmd/agentsamd'], {
    cwd: GO_RUNTIME_ROOT,
    env: { ...env, CGO_ENABLED: '0' },
    timeout: 120000,
  });
  try { fs.chmodSync(out, 0o755); } catch { /* ignore */ }
  const signed = await signLocalBinary(out, { identifier: 'com.inneranimalmedia.agentsamd' });
  if (signed.signed) writeLine(write, `  Signed ${signed.identifier} (stable identity, macOS permission grants survive rebuilds)`);
  return out;
}

export async function probeAgentsamd({ env = process.env } = {}) {
  const addr = listenAddr(env);
  const url = addr.startsWith('http') ? `${addr}/health` : `http://${addr}/health`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body, url };
  } catch (err) {
    return { ok: false, error: String(err?.message || err), url };
  }
}

async function waitForAgentsamd({ attempts = 8, delayMs = 250, env = process.env } = {}) {
  let last = await probeAgentsamd({ env });
  for (let attempt = 1; attempt < attempts && !last.ok; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    last = await probeAgentsamd({ env });
  }
  return last;
}

async function waitForAgentsamdDown({ attempts = 40, delayMs = 250, env = process.env } = {}) {
  let last = await probeAgentsamd({ env });
  for (let attempt = 1; attempt < attempts && last.ok; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    last = await probeAgentsamd({ env });
  }
  return last;
}

async function startAgentsamd(home, write, env = process.env, { restart = false } = {}) {
  let bin = installedAgentsamdPath(home, env);
  if (!bin) throw processError('agentsamd_not_installed', { command: 'agentsam runtime' });

  const preferred = preferredAgentsamdPath(home, env);
  // Move the executable location only on a requested start, not during discovery.
  // Retain the original binary for rollback and never overwrite another install.
  if (bin === legacyAgentsamdPath(home, env) && bin !== preferred && !fs.existsSync(preferred)) {
    fs.mkdirSync(path.dirname(preferred), { recursive: true });
    fs.copyFileSync(bin, preferred, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(preferred, 0o755);
    bin = preferred;
    if (process.platform === 'darwin') writeLaunchAgent(home, bin, listenAddr(env), env);
  }
  if (process.platform === 'win32' && !env.AGENTSAM_RC_PROFILE) {
    try {
      await startWindowsScheduledTask();
      writeLine(write, `  Started Scheduled Task · ${listenAddr(env)}`);
      return waitForAgentsamd({ env });
    } catch (err) {
      writeLine(write, `  ○ Scheduled Task start failed (${err.message || err}); falling back to spawn`);
    }
  }

  if (process.platform === 'darwin') {
    const plist = darwinPlistPath(home, env);
    if (env.AGENTSAM_RC_PROFILE && !fs.existsSync(plist)) writeLaunchAgent(home, bin, listenAddr(env), env);
    if (fs.existsSync(plist)) {
      const boot = await bootstrapDarwinLaunchAgent(plist, runtimeLaunchLabel(env));
      if (boot.ok) {
        writeLine(write, `  Loaded LaunchAgent ${runtimeLaunchLabel(env)}`);
        return waitForAgentsamd({ env });
      }
      if (env.AGENTSAM_RC_PROFILE) throw processError('The selected AgentSam LaunchAgent could not be started; no other process was touched.', { command: 'agentsam runtime' });
    }
  }

  if (process.platform === 'linux') {
    const service = await systemdUserStatus(home, env);
    if (service.installed) {
      // A copy started before the service existed still holds the port.
      if (!service.running && (await probeAgentsamd({ env })).ok) await stopAgentsamd(home, write, env);
      const started = await controlSystemdUserService(home, restart ? 'restart' : 'start', env);
      if (started.ok) {
        writeLine(write, `  Started service ${started.unit}`);
        return waitForAgentsamd({ env });
      }
      writeLine(write, `  ○ service start failed (${started.error}); falling back to a background process`);
    }
  }

  if (env.AGENTSAM_RC_PROFILE && (await probeAgentsamd({ env })).ok) throw processError('The pairing listener is already occupied; no unrelated process was stopped.', { command: 'agentsam runtime' });
  const child = spawn(bin, ['--listen', listenAddr(env)], {
    detached: true,
    stdio: 'ignore',
    env: { ...env, AGENTSAMD_ROLE: 'machine' },
    windowsHide: true,
  });
  child.unref();
  ensureRuntimeStateDir(home, env);
  if (env.AGENTSAM_RC_PROFILE) {
    let identity = '';
    // Wait for exec to install the actual daemon identity, rather than saving
    // the transient fork identity or a truncated terminal process listing.
    for (let attempt = 0; attempt < 20 && !identity; attempt += 1) {
      identity = await scopedProcessIdentity(child.pid, listenAddr(env));
      if (!identity) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!identity) throw processError('Could not establish process identity for the selected pairing.', { command: 'agentsam runtime' });
    fs.writeFileSync(pidPath(home, env), JSON.stringify({ pid: child.pid, identity, listener: listenAddr(env) }), { mode: 0o600 });
  } else fs.writeFileSync(pidPath(home, env), String(child.pid));
  writeLine(write, `  Started agentsamd pid ${child.pid} · ${listenAddr(env)}`);
  return waitForAgentsamd({ env });
}

async function processCommandForPid(pid) {
  if (!Number.isFinite(pid) || pid <= 0 || process.platform === 'win32') return '';
  try {
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'comm='], { timeout: 5000 });
    return String(stdout || '').trim();
  } catch {
    return '';
  }
}

// A scoped pid record must still refer to the same OS process (including
// creation identity) and listener; never kill another agentsamd by name.
async function scopedProcessIdentity(pid, listener) {
  if (!Number.isInteger(pid) || pid <= 0 || !listener) return '';
  try {
    if (process.platform === 'linux') return linuxScopedProcessIdentity(pid, listener);
    if (process.platform === 'win32') {
      const command = '$p=Get-CimInstance Win32_Process -Filter "ProcessId=' + pid + '"; if($p){$p.CreationDate.ToFileTimeUtc(); $p.CommandLine}';
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 5000, windowsHide: true });
      const identity = String(stdout || '').trim();
      return identity.includes('--listen ' + listener) || identity.includes('--listen "' + listener + '"') ? identity : '';
    }
    const { stdout } = await execFileAsync('ps', ['-ww', '-p', String(pid), '-o', 'lstart=', '-o', 'args='], { timeout: 5000 });
    const identity = String(stdout || '').trim();
    return identity.includes('--listen ' + listener) ? identity : '';
  } catch { return ''; }
}

export async function stopAgentsamd(home, write = () => {}, env = process.env) {
  let serviceStopped = false;
  if (process.platform === 'win32' && !env.AGENTSAM_RC_PROFILE) {
    try {
      await stopWindowsScheduledTask();
      serviceStopped = true;
      writeLine(write, '  Ended Windows Scheduled Task');
    } catch (err) {
      writeLine(write, `  ○ Scheduled Task end: ${err.message || err}`);
    }
  }

  if (process.platform === 'darwin') {
    const plist = darwinPlistPath(home, env);
    if (fs.existsSync(plist)) {
      const result = await unloadDarwinLaunchAgent(plist, runtimeLaunchLabel(env));
      if (result.ok) {
        serviceStopped = true;
        writeLine(write, `  Stopped LaunchAgent ${runtimeLaunchLabel(env)} (plist remains; starts again at next login — use agentsam runtime disable to prevent that)`);
      } else if (result.error) {
        writeLine(write, `  ○ LaunchAgent unload failed: ${result.error}`);
      }
    }
  }

  if (process.platform === 'linux' && (await systemdUserStatus(home, env)).running) {
    const result = await controlSystemdUserService(home, 'stop', env);
    if (result.ok) {
      serviceStopped = true;
      writeLine(write, `  Stopped service ${result.unit} (starts again at next boot; use agentsam runtime disable to prevent that)`);
    } else writeLine(write, `  ○ service stop failed: ${result.error}`);
  }

  const file = pidPath(home, env);
  if (!fs.existsSync(file)) {
    if (!serviceStopped) writeLine(write, '  No managed runtime process found');
    const probe = await probeAgentsamd({ env });
    return { ok: !probe.ok, stopped: serviceStopped, still_running: probe.ok };
  }

  const raw = fs.readFileSync(file, 'utf8').trim();
  let scopedRecord = null;
  if (env.AGENTSAM_RC_PROFILE) { try { scopedRecord = JSON.parse(raw); } catch { /* not a scoped record */ } }
  const pid = env.AGENTSAM_RC_PROFILE ? Number(scopedRecord?.pid) : Number(raw);
  const command = await processCommandForPid(pid);
  const processName = path.basename(command);
  const sameScopedProcess = Boolean(env.AGENTSAM_RC_PROFILE && scopedRecord?.identity && scopedRecord.listener === listenAddr(env)
    && scopedRecord.identity === await scopedProcessIdentity(pid, listenAddr(env)));
  const mayStop = env.AGENTSAM_RC_PROFILE ? sameScopedProcess : ['agentsamd', 'agentsamd.exe'].includes(processName);
  let pidStopped = false;
  if (mayStop) {
    try {
      process.kill(pid, 'SIGTERM');
      pidStopped = true;
      writeLine(write, `  Stopped agentsamd pid ${pid}`);
    } catch {
      /* already dead */
    }
  } else {
    writeLine(write, `  Ignored stale or unverified pid file (${pid || 'invalid'}); process is not agentsamd`);
  }
  const probe = await waitForAgentsamdDown({ env });
  // Preserve the record on failed stop for safe repeat diagnostics; do not
  // destroy evidence of a still-listening daemon.
  if (!probe.ok) { try { fs.unlinkSync(file); } catch { /* ignore */ } }
  return { ok: !probe.ok, stopped: serviceStopped || pidStopped, still_running: probe.ok, pid: pidStopped ? pid : undefined };
}

export async function runRuntime(argv = [], options = {}) {
  const write = options.write || ((s) => process.stdout.write(s));
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const json = argv.includes('--json');
  const progress = json ? () => {} : write;
  const yes = argv.includes('--yes') || argv.includes('-y');
  const args = argv.filter((a) => !['--json', '--yes', '-y', 'help', '--help', '-h'].includes(a));
  const sub = args[0] || 'status';

  if (argv.includes('help') || argv.includes('--help') || argv.includes('-h')) {
    if (sub === 'connect' || sub === 'disconnect') write(CONNECT_HELP);
    else printHelp(write);
    return 0;
  }

  if (sub === 'status' || sub === 'doctor') {
    const facts = await discoverRuntimeFacts({ env, home });
    const probe = await probeAgentsamd({ env });
    const service = process.platform === 'darwin' ? await darwinLaunchAgentStatus(home, { label: runtimeLaunchLabel(env) })
      : process.platform === 'linux' ? await systemdUserStatus(home, env) : null;
    const out = {
      schema: RUNTIME_SETUP_SCHEMA,
      protocol: RUNTIME_PROTOCOL_SCHEMA,
      role: 'machine_daemon',
      product: 'agentsamd',
      distinct_from: 'agentsam-go-worker',
      facts,
      listen: listenAddr(env),
      probe,
      service,
    };
    if (json) {
      write(`${JSON.stringify(out, null, 2)}\n`);
    } else {
      writeLine(write, '');
      writeLine(write, '  Agent Sam · runtime');
      writeLine(write, `  Protocol   ${RUNTIME_PROTOCOL_SCHEMA}`);
      writeLine(write, `  Binary     ${facts.agentsamd.installed ? facts.agentsamd.binary : '(not installed)'}`);
      writeLine(write, `  Listen     ${listenAddr(env)}`);
      writeLine(write, `  Health     ${probe.ok ? '✓' : '○'} ${probe.ok ? probe.url : (probe.error || 'unreachable')}`);
      if (probe.ok && probe.body?.implementation) {
        writeLine(write, `  Impl       ${probe.body.implementation}`);
      }
      if (service?.kind === 'systemd_user') {
        writeLine(write, `  Service    ${service.installed ? `${service.unit} · ${service.running ? `running · pid ${service.pid}` : 'stopped'}` : 'not installed (agentsam runtime install --yes)'}`);
        if (service.installed) writeLine(write, `  At boot    ${service.enabled ? 'starts automatically' : 'does not start automatically'}`);
      } else if (service) {
        writeLine(write, `  Service    ${service.plist_installed ? `LaunchAgent ${service.label}` : 'no LaunchAgent installed'}`);
        writeLine(write, `  At login   ${service.disabled ? 'disabled (macOS Login Items override)' : service.starts_at_login ? 'starts automatically' : 'does not start automatically'}`);
        writeLine(write, `  launchd    ${service.loaded ? `${service.state || 'loaded'}${service.pid ? ` · pid ${service.pid}` : ''}` : 'not loaded'}${probe.ok && !service.running ? ' · daemon answering outside launchd' : ''}`);
      }
      writeLine(write, '');
      if (probe.ok) {
        writeLine(write, sub === 'doctor' ? '  Doctor     ✓ healthy; no repair needed' : '  State      ✓ ready');
        writeLine(write, '  Next       agentsam rc machines list');
      } else if (facts.agentsamd.installed) {
        writeLine(write, '  Repair');
        writeLine(write, '    agentsam runtime start');
        writeLine(write, '    agentsam runtime install --yes   # rebuild only if start still fails');
      } else {
        writeLine(write, '  Next');
        writeLine(write, '    agentsam setup runtime');
        writeLine(write, '    agentsam runtime install --yes');
      }
      writeLine(write, '');
    }
    return sub === 'doctor' ? (probe.ok ? 0 : 2) : 0;
  }

  if (sub === 'container' || sub === 'containers') return runContainer(argv.filter((a) => a !== sub), { ...options, write });

  if (sub === 'connect' || sub === 'disconnect') {
    const rest = argv.filter((a) => a !== 'help' && a !== '--help' && a !== '-h').slice(argv.indexOf(sub) + 1);
    if (argv.includes('--help') || argv.includes('-h') || argv.includes('help')) { write(CONNECT_HELP); return 0; }
    const sharedOptions = { ...options, write, env, home: options.home };
    return sub === 'connect' ? runConnect(rest, sharedOptions) : runDisconnect(rest, sharedOptions);
  }

  if (sub === 'probe') {
    const probe = await probeAgentsamd({ env });
    if (json) write(`${JSON.stringify(probe, null, 2)}\n`);
    else writeLine(write, probe.ok ? `  ✓ ${probe.url}` : `  ✕ ${probe.error || probe.url}`);
    return probe.ok ? 0 : 2;
  }

  if (sub === 'enable' || sub === 'disable') {
    if (process.platform === 'linux') {
      const result = await controlSystemdUserService(home, sub, env);
      if (json) write(`${JSON.stringify(result, null, 2)}\n`);
      else if (result.ok) writeLine(write, sub === 'enable' ? `  ✓ ${result.unit} is running and starts automatically` : `  ✓ ${result.unit} stopped; it will not start automatically`);
      else writeLine(write, result.error === 'service_not_installed' ? '  ✕ No service is installed. Run: agentsam runtime install --yes' : `  ✕ ${result.error}`);
      return result.ok ? 0 : 2;
    }
    if (process.platform !== 'darwin') {
      if (json) write(JSON.stringify({ ok: false, error: 'unsupported_platform' }) + '\n');
      else writeLine(write, '  Start-at-login control is for macOS and Linux in this command; Windows uses the Scheduled Task from agentsam runtime install.');
      return 1;
    }
    const result = await setDarwinLaunchAgentEnabled(home, sub === 'enable', { label: runtimeLaunchLabel(env) });
    if (json) write(`${JSON.stringify(result, null, 2)}\n`);
    else if (result.ok && sub === 'enable') writeLine(write, `  ✓ ${runtimeLaunchLabel(env)} enabled; starts at login${result.status?.running ? ` · running pid ${result.status.pid}` : ''}`);
    else if (result.ok) writeLine(write, `  ✓ ${runtimeLaunchLabel(env)} disabled and stopped; will not start at login (same override as macOS Settings > General > Login Items)`);
    else writeLine(write, `  ✕ launchctl: ${result.error || 'failed'}`);
    return result.ok ? 0 : 2;
  }

  if (sub === 'stop') {
    const result = await stopAgentsamd(home, progress, env);
    if (json) write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 2;
  }

  if (sub === 'start') {
    const probe = await startAgentsamd(home, progress, env);
    if (json) write(`${JSON.stringify(probe, null, 2)}\n`);
    else writeLine(write, probe.ok ? '  ✓ agentsamd healthy' : `  ✕ probe failed: ${probe.error || probe.status}`);
    return probe.ok ? 0 : 2;
  }

  if (sub === 'install') {
    if (!yes) {
      if (json) write(JSON.stringify({ok:false, error:'confirmation_required', action:'agentsam runtime install --yes'}) + '\n');
      else writeLine(write, '  Pass --yes to build and install agentsamd into the user executable directory.');
      return 1;
    }
    let binary;
    try {
      binary = await buildAgentsamd(progress, home, env);
    } catch (err) {
      if (json) write(JSON.stringify({ok:false, error:'build_failed'}) + '\n');
      else writeLine(write, `  ✕ build failed: ${err.message || err}`);
      return 2;
    }

    const listen = listenAddr(env);
    let persistence = writeLaunchAgent(home, binary, listen, env);
    if (persistence) {
      writeLine(progress, `  LaunchAgent  ${persistence.plist}`);
      const boot = await bootstrapDarwinLaunchAgent(persistence.plist, persistence.label);
      if (!boot.ok && boot.error) writeLine(progress, `  ○ launchctl: ${boot.error}`);
    } else if (process.platform === 'win32' && !env.AGENTSAM_RC_PROFILE) {
      persistence = await writeWindowsScheduledTask(home, binary, listen);
      if (persistence?.xmlPath) writeLine(progress, `  Task XML    ${persistence.xmlPath}`);
      if (persistence?.registered) writeLine(progress, `  Scheduled   ${persistence.taskName}`);
      else if (persistence?.error) writeLine(progress, `  ○ schtasks: ${persistence.error}`);
    } else if ((persistence = await writeSystemdUserService(home, binary, listen, env))) {
      writeLine(progress, `  Service     ${persistence.unitPath}`);
      if (persistence.error) writeLine(progress, `  ○ systemd: ${persistence.error}`);
      else if (!persistence.boots_unattended) writeLine(progress, '  ○ Starts when you log in. To start at boot instead: sudo loginctl enable-linger "$USER"');
    } else {
      writeLine(progress, '  Persistence  background process only; it will not restart after a reboot');
    }

    const probe = await startAgentsamd(home, progress, env, { restart: true });
    const receiptPath = writeRuntimeInstallReceipt({
      profile_id: 'native_host',
      product: 'agentsamd',
      protocol: RUNTIME_PROTOCOL_SCHEMA,
      runtime_adapter: 'agentsamd',
      binary,
      listen,
      persistence,
      launch_agent: persistence?.kind === 'launch_agent' ? persistence : null,
      scheduled_task: persistence?.kind === 'scheduled_task' ? persistence : null,
      systemd_user: persistence?.kind === 'systemd_user' ? persistence : null,
      probe,
      host: {
        platform: process.platform,
        arch: process.arch,
        hostname: os.hostname(),
      },
    }, home, env);
    writeLine(progress, `  Receipt     ${receiptPath}`);
    writeLine(progress, probe.ok ? '  ✓ agentsamd installed and healthy' : '  ○ installed; start/probe manually');
    if (json) {
      write(`${JSON.stringify({ binary, persistence, probe, receiptPath }, null, 2)}\n`);
    }
    return probe.ok ? 0 : 2;
  }

  printHelp(write);
  writeLine(write, `  Unknown subcommand: ${sub}`);
  return 1;
}
