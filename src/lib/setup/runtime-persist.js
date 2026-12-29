/**
 * Platform persistence for agentsamd (LaunchAgent / systemd user service / Windows Scheduled Task).
 * Pure builders are exported for tests; side-effect helpers call OS tools.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { agentsamHomeDir, runtimeStateDir, ensureRuntimeStateDir } from './runtime.js';

const execFileAsync = promisify(execFile);

export const DARWIN_LAUNCH_LABEL = 'com.inneranimalmedia.agentsamd';
export const WINDOWS_TASK_NAME = 'InnerAnimalMedia\\agentsamd';
export const WINDOWS_TASK_FOLDER = 'InnerAnimalMedia';

const xmlEscape = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;').replace(/'/g, '&apos;');

/**
 * @param {{ binary: string, listen: string, stdoutLog: string, stderrLog: string, agentsamHome?: string, label?: string }} opts
 */
export function buildLaunchAgentPlist(opts) {
  const label = xmlEscape(opts.label || DARWIN_LAUNCH_LABEL);
  const agentsamHome = opts.agentsamHome ? `    <key>AGENTSAM_HOME</key><string>${xmlEscape(opts.agentsamHome)}</string>\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(opts.binary)}</string>
    <string>--listen</string>
    <string>${xmlEscape(opts.listen)}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xmlEscape(opts.stdoutLog)}</string>
  <key>StandardErrorPath</key><string>${xmlEscape(opts.stderrLog)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AGENTSAMD_ROLE</key><string>machine</string>
${agentsamHome}  </dict>
</dict>
</plist>
`;
}

/**
 * User-level Scheduled Task XML (InteractiveToken, at logon, restart on failure).
 * @param {{ binary: string, listen: string, workingDirectory: string, author?: string }} opts
 */
export function buildWindowsScheduledTaskXml(opts) {
  const author = opts.author || 'Inner Animal Media';
  const bin = String(opts.binary).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const cwd = String(opts.workingDirectory).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const listen = String(opts.listen).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  // Arguments must not include the executable path — Command contains the .exe.
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>${author}</Author>
    <Description>AgentSam machine runtime daemon (agentsamd). Protocol agentsam.runtime.v1.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${bin}</Command>
      <Arguments>--listen ${listen}</Arguments>
      <WorkingDirectory>${cwd}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/**
 * @returns {{ kind: 'launch_agent', label: string, plist: string } | null}
 */
export function runtimeLaunchLabel(env = process.env) {
  const scoped = String(env?.AGENTSAM_RC_PROFILE || '');
  return /^[a-f0-9]{24}$/.test(scoped) ? `${DARWIN_LAUNCH_LABEL}.${scoped}` : DARWIN_LAUNCH_LABEL;
}

export function writeLaunchAgent(home, binary, listen, env = process.env) {
  if (process.platform !== 'darwin') return null;
  const label = runtimeLaunchLabel(env);
  const plistDir = path.join(home, 'Library', 'LaunchAgents');
  fs.mkdirSync(plistDir, { recursive: true });
  const plist = path.join(plistDir, `${label}.plist`);
  const logDir = path.join(runtimeStateDir(home, env), 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const contents = buildLaunchAgentPlist({
    binary,
    listen,
    label,
    agentsamHome: agentsamHomeDir(home, env),
    stdoutLog: path.join(logDir, 'agentsamd.stdout.log'),
    stderrLog: path.join(logDir, 'agentsamd.stderr.log'),
  });
  fs.writeFileSync(plist, contents);
  return { kind: 'launch_agent', label, plist };
}

/**
 * Write task XML under ~/.agentsam/runtime/ and register via schtasks.
 * @returns {Promise<{ kind: 'scheduled_task', taskName: string, xmlPath: string, registered: boolean, error?: string } | null>}
 */
export async function writeWindowsScheduledTask(home, binary, listen, options = {}) {
  if (process.platform !== 'win32' && options.forcePlatform !== 'win32') return null;
  ensureRuntimeStateDir(home);
  const xmlPath = path.join(runtimeStateDir(home), 'agentsamd.scheduled-task.xml');
  const workingDirectory = path.dirname(binary);
  const xml = buildWindowsScheduledTaskXml({ binary, listen, workingDirectory });
  // Node writes UTF-8; schtasks accepts UTF-8 when /XML is used on modern Windows.
  fs.writeFileSync(xmlPath, xml, 'utf8');

  const taskName = WINDOWS_TASK_NAME;
  const execImpl = options.execFileAsync || execFileAsync;
  if (options.skipRegister === true) {
    return { kind: 'scheduled_task', taskName, xmlPath, registered: false };
  }
  try {
    await execImpl('schtasks', ['/Create', '/TN', taskName, '/XML', xmlPath, '/F'], {
      timeout: 30000,
      windowsHide: true,
    });
    return { kind: 'scheduled_task', taskName, xmlPath, registered: true };
  } catch (err) {
    return {
      kind: 'scheduled_task',
      taskName,
      xmlPath,
      registered: false,
      error: String(err?.message || err),
    };
  }
}

export async function startWindowsScheduledTask(options = {}) {
  const execImpl = options.execFileAsync || execFileAsync;
  const taskName = options.taskName || WINDOWS_TASK_NAME;
  await execImpl('schtasks', ['/Run', '/TN', taskName], { timeout: 15000, windowsHide: true });
  return { ok: true, taskName };
}

export async function stopWindowsScheduledTask(options = {}) {
  const execImpl = options.execFileAsync || execFileAsync;
  const taskName = options.taskName || WINDOWS_TASK_NAME;
  try {
    await execImpl('schtasks', ['/End', '/TN', taskName], { timeout: 15000, windowsHide: true });
  } catch {
    /* task may not be running */
  }
  return { ok: true, taskName };
}

/**
 * Modern launchd control (macOS 10.10+): the per-user GUI domain.
 * `launchctl load/unload` are legacy aliases that cannot report the
 * disabled override macOS Settings > General > Login Items writes, so
 * status/start/stop go through print/bootstrap/bootout/enable/disable
 * against gui/<uid>/<label> — the same state the user sees in Settings.
 */
export function darwinLaunchTarget(uid, label = DARWIN_LAUNCH_LABEL) {
  return `gui/${uid}/${label}`;
}

function darwinUid(options = {}) {
  if (Number.isInteger(options.uid)) return options.uid;
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

function isDarwin(options = {}) {
  return (options.platform || process.platform) === 'darwin';
}

/** Parse `launchctl print gui/<uid>/<label>` output. Pure; exported for tests. */
export function parseLaunchctlPrint(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).filter(line => line.trim());
  // launchctl's outer job and its nested endpoint dictionaries both emit
  // state/pid fields. Only the shallowest job fields describe the job.
  if (lines[0]?.trimEnd().endsWith('= {')) lines.shift();
  const candidates = lines.filter(line => /^\s*[^=]+\s=/.test(line));
  const indent = line => line.length - line.trimStart().length;
  const top = Math.min(...candidates.map(indent));
  const fields = new Map();
  for (const line of candidates.filter(line => indent(line) === top)) {
    const [key, ...value] = line.trim().split(' = ');
    if (!fields.has(key) && value.length) fields.set(key, value.join(' = ').trim());
  }
  const state = fields.get('state') || null;
  const pidRaw = /^\d+$/.test(fields.get('pid') || '') ? fields.get('pid') : null;
  const lastExitRaw = /^-?\d+$/.test(fields.get('last exit code') || '') ? fields.get('last exit code') : null;
  const program = fields.get('program') || null;
  return {
    loaded: Boolean(state),
    state,
    running: state === 'running',
    pid: pidRaw ? Number(pidRaw) : null,
    last_exit_code: lastExitRaw ? Number(lastExitRaw) : null,
    program,
  };
}

/** Parse `launchctl print-disabled gui/<uid>` output. Pure; exported for tests. */
export function parseLaunchctlDisabled(stdout, label = DARWIN_LAUNCH_LABEL) {
  const match = String(stdout || '').match(new RegExp(`"${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*=>\\s*(true|false|enabled|disabled)`));
  return match ? ['true', 'disabled'].includes(match[1]) : false;
}

function plistFacts(plist) {
  try {
    const text = fs.readFileSync(plist, 'utf8');
    return {
      plist_installed: true,
      run_at_load: /<key>RunAtLoad<\/key>\s*<true\/>/.test(text),
      keep_alive: /<key>KeepAlive<\/key>\s*<true\/>/.test(text),
      program: text.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/)?.[1] || null,
    };
  } catch {
    return { plist_installed: false, run_at_load: false, keep_alive: false, program: null };
  }
}

/**
 * Truthful launchd status for agentsamd: plist on disk, loaded in the GUI
 * domain, running pid, and the Login Items disabled override. Never infers
 * "starts at login" from the plist alone.
 */
export async function darwinLaunchAgentStatus(home, options = {}) {
  const label = options.label || DARWIN_LAUNCH_LABEL;
  const plist = options.plist || path.join(home, 'Library', 'LaunchAgents', `${label}.plist`);
  const facts = plistFacts(plist);
  const base = {
    supported: isDarwin(options),
    kind: 'launch_agent',
    label,
    plist,
    ...facts,
    loaded: false,
    state: null,
    running: false,
    pid: null,
    last_exit_code: null,
    disabled: false,
    starts_at_login: false,
  };
  if (!base.supported) return base;
  const uid = darwinUid(options);
  if (uid === null) return { ...base, error: 'uid_unavailable' };
  const execImpl = options.execFileAsync || execFileAsync;
  let printed = { loaded: false, state: null, running: false, pid: null, last_exit_code: null, program: null };
  try {
    const { stdout } = await execImpl('launchctl', ['print', darwinLaunchTarget(uid, label)], { timeout: 10000 });
    printed = parseLaunchctlPrint(stdout);
  } catch {
    /* not loaded in the GUI domain */
  }
  let disabled = false;
  try {
    const { stdout } = await execImpl('launchctl', ['print-disabled', `gui/${uid}`], { timeout: 10000 });
    disabled = parseLaunchctlDisabled(stdout, label);
  } catch {
    /* override unknown; report not-disabled rather than inventing state */
  }
  return {
    ...base,
    ...printed,
    program: printed.program || facts.program,
    disabled,
    starts_at_login: facts.plist_installed && facts.run_at_load && !disabled,
  };
}

/**
 * Start via launchd: clear any Login Items disabled override (explicit user
 * start), bootstrap the plist if not loaded, then kickstart. Returns the
 * post-start status so callers report evidence, not intent.
 */
export async function bootstrapDarwinLaunchAgent(plist, label = DARWIN_LAUNCH_LABEL, options = {}) {
  if (!isDarwin(options) || !plist) return { ok: false };
  const uid = darwinUid(options);
  if (uid === null) return { ok: false, error: 'uid_unavailable', label, plist };
  const execImpl = options.execFileAsync || execFileAsync;
  const target = darwinLaunchTarget(uid, label);
  try {
    await execImpl('launchctl', ['enable', target], { timeout: 10000 }).catch(() => {});
    const status = await darwinLaunchAgentStatus(options.home || '', { ...options, plist, label });
    if (!status.loaded) {
      await execImpl('launchctl', ['bootstrap', `gui/${uid}`, plist], { timeout: 10000 });
    }
    await execImpl('launchctl', ['kickstart', target], { timeout: 10000 }).catch(() => {});
    return { ok: true, label, plist, target };
  } catch (err) {
    return { ok: false, error: String(err?.stderr || err?.message || err), label, plist, target };
  }
}

/**
 * Stop via launchd bootout. The plist stays installed, so RunAtLoad starts
 * it again at next login unless the user disables it (Login Items toggle
 * or `agentsam runtime disable`). Callers must say so.
 */
export async function unloadDarwinLaunchAgent(plist, label = DARWIN_LAUNCH_LABEL, options = {}) {
  if (!isDarwin(options) || !plist) return { ok: false };
  const uid = darwinUid(options);
  if (uid === null) return { ok: false, error: 'uid_unavailable', plist };
  const execImpl = options.execFileAsync || execFileAsync;
  const target = darwinLaunchTarget(uid, label);
  try {
    await execImpl('launchctl', ['bootout', target], { timeout: 10000 });
    return { ok: true, plist, target, starts_at_login: true };
  } catch (err) {
    // bootout of a not-loaded service errors; that is already stopped.
    const status = await darwinLaunchAgentStatus(options.home || '', { ...options, plist, label });
    if (!status.loaded) return { ok: true, plist, target, already_stopped: true, starts_at_login: status.starts_at_login };
    return { ok: false, error: String(err?.stderr || err?.message || err), plist, target };
  }
}

/**
 * Enable/disable start-at-login exactly as the macOS Login Items toggle
 * does: the launchd disabled override. Disable also boots the service out
 * so it stops now, not only at next login.
 */
export async function setDarwinLaunchAgentEnabled(home, enabled, options = {}) {
  const label = options.label || DARWIN_LAUNCH_LABEL;
  const plist = options.plist || path.join(home, 'Library', 'LaunchAgents', `${label}.plist`);
  if (!isDarwin(options)) return { ok: false, error: 'not_darwin', label, plist };
  const uid = darwinUid(options);
  if (uid === null) return { ok: false, error: 'uid_unavailable', label, plist };
  const execImpl = options.execFileAsync || execFileAsync;
  const target = darwinLaunchTarget(uid, label);
  try {
    await execImpl('launchctl', [enabled ? 'enable' : 'disable', target], { timeout: 10000 });
    if (!enabled) {
      await execImpl('launchctl', ['bootout', target], { timeout: 10000 }).catch(() => {});
    } else if (fs.existsSync(plist)) {
      const boot = await bootstrapDarwinLaunchAgent(plist, label, { ...options, home });
      if (!boot.ok) return { ...boot, enabled: true };
    }
    const status = await darwinLaunchAgentStatus(home, { ...options, plist, label });
    return { ok: true, enabled, label, plist, target, status };
  } catch (err) {
    return { ok: false, error: String(err?.stderr || err?.message || err), label, plist, target };
  }
}

/** systemd reads % as a specifier and " \ as quoting inside a quoted value. */
const systemdQuote = (value) => `"${String(value ?? '').replace(/[\r\n]/g, '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
const systemdExecQuote = (value) => systemdQuote(value).replace(/\$/g, '$$$$');

export function systemdUnitName(env = process.env) {
  const scoped = String(env?.AGENTSAM_RC_PROFILE || '');
  return /^[a-f0-9]{24}$/.test(scoped) ? `agentsamd-${scoped}.service` : 'agentsamd.service';
}

export function systemdUnitPath(home, env = process.env) {
  return path.join(home, '.config', 'systemd', 'user', systemdUnitName(env));
}

/** @param {{ binary: string, listen: string, home: string, agentsamHome: string, searchPath?: string }} opts */
export function buildSystemdUserUnit(opts) {
  const environment = ['AGENTSAMD_ROLE=machine', `AGENTSAM_HOME=${opts.agentsamHome}`,
    ...(opts.searchPath ? [`PATH=${opts.searchPath}`] : [])];
  return `[Unit]
Description=AgentSam machine runtime (agentsamd)

[Service]
${environment.map((entry) => `Environment=${systemdQuote(entry)}`).join('\n')}
WorkingDirectory=${String(opts.home).replace(/%/g, '%%')}
ExecStart=${systemdExecQuote(opts.binary)} --listen ${systemdExecQuote(opts.listen)}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
`;
}

/**
 * True only where this account's own systemd manager would read units from
 * `home`. A container without systemd, or a sandboxed home, keeps the plain
 * background process instead of touching the real account's services.
 */
export function systemdUserAvailable(home, options = {}) {
  if (typeof options.available === 'boolean') return options.available;
  if (process.platform !== 'linux' || !fs.existsSync('/run/systemd/system')) return false;
  try { return path.resolve(os.userInfo().homedir) === path.resolve(home); } catch { return false; }
}

async function systemctlUser(args, options = {}) {
  const execImpl = options.execFileAsync || execFileAsync;
  const env = { ...process.env };
  // ssh commands and cron do not always inherit the user-manager address.
  if (!env.XDG_RUNTIME_DIR && typeof process.getuid === 'function') env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
  return execImpl('systemctl', ['--user', ...args], { timeout: 20000, env });
}

const systemdError = (err) => String(err?.stderr || err?.message || err).trim().slice(0, 300);

/** Write and enable the unit. `boots_unattended` is false when only a login would start it. */
export async function writeSystemdUserService(home, binary, listen, env = process.env, options = {}) {
  if (!systemdUserAvailable(home, options)) return null;
  const unit = systemdUnitName(env);
  const unitPath = systemdUnitPath(home, env);
  fs.mkdirSync(path.dirname(unitPath), { recursive: true });
  fs.writeFileSync(unitPath, buildSystemdUserUnit({
    binary, listen, home, agentsamHome: agentsamHomeDir(home, env), searchPath: env.PATH,
  }));
  const base = { kind: 'systemd_user', unit, unitPath };
  const execImpl = options.execFileAsync || execFileAsync;
  // Lingering starts this account's services at boot, before anyone logs in.
  // Some systems let a user allow it for themselves; most cloud images allow it through sudo.
  const user = options.user || os.userInfo().username;
  let lingering = false;
  for (const [cmd, args] of [['loginctl', ['enable-linger', user]], ['sudo', ['-n', 'loginctl', 'enable-linger', user]]]) {
    try { await execImpl(cmd, args, { timeout: 10000 }); lingering = true; break; } catch { /* try the next way */ }
  }
  try {
    await systemctlUser(['daemon-reload'], options);
    await systemctlUser(['enable', unit], options);
    return { ...base, enabled: true, boots_unattended: lingering };
  } catch (err) {
    return { ...base, enabled: false, boots_unattended: false, error: systemdError(err) };
  }
}

export async function systemdUserStatus(home, env = process.env, options = {}) {
  const unit = systemdUnitName(env);
  const unitPath = systemdUnitPath(home, env);
  const base = { kind: 'systemd_user', unit, unitPath, installed: fs.existsSync(unitPath), running: false, enabled: false, pid: null };
  if (!base.installed || !systemdUserAvailable(home, options)) return base;
  try {
    const { stdout } = await systemctlUser(['show', unit, '--property=ActiveState,UnitFileState,MainPID'], options);
    const fields = Object.fromEntries(String(stdout).trim().split('\n').map((row) => row.split(/=(.*)/s).slice(0, 2)));
    return { ...base, running: fields.ActiveState === 'active', enabled: fields.UnitFileState === 'enabled', pid: Number(fields.MainPID) || null };
  } catch (err) {
    return { ...base, error: systemdError(err) };
  }
}

/** action: start | stop | restart | enable | disable. enable/disable also start/stop it now. */
export async function controlSystemdUserService(home, action, env = process.env, options = {}) {
  const unit = systemdUnitName(env);
  if (!systemdUserAvailable(home, options) || !fs.existsSync(systemdUnitPath(home, env))) return { ok: false, unit, error: 'service_not_installed' };
  try {
    await systemctlUser([action, ...(['enable', 'disable'].includes(action) ? ['--now'] : []), unit], options);
    return { ok: true, unit };
  } catch (err) {
    return { ok: false, unit, error: systemdError(err) };
  }
}
