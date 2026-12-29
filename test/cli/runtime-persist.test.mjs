import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildWindowsScheduledTaskXml,
  buildLaunchAgentPlist,
  writeWindowsScheduledTask,
  WINDOWS_TASK_NAME,
  parseLaunchctlPrint,
  parseLaunchctlDisabled,
  darwinLaunchAgentStatus,
  bootstrapDarwinLaunchAgent,
  setDarwinLaunchAgentEnabled,
  DARWIN_LAUNCH_LABEL,
  buildSystemdUserUnit,
  writeSystemdUserService,
  systemdUserStatus,
  controlSystemdUserService,
  systemdUserAvailable,
} from '../../src/lib/setup/runtime-persist.js';

test('buildWindowsScheduledTaskXml includes binary, listen, logon trigger', () => {
  const xml = buildWindowsScheduledTaskXml({
    binary: 'C:\\Users\\sam\\.agentsam\\bin\\agentsamd.exe',
    listen: '127.0.0.1:18765',
    workingDirectory: 'C:\\Users\\sam\\.agentsam\\bin',
  });
  assert.match(xml, /agentsamd\.exe/);
  assert.match(xml, /--listen 127\.0\.0\.1:18765/);
  assert.match(xml, /LogonTrigger/);
  assert.match(xml, /InteractiveToken/);
  assert.match(xml, /RestartOnFailure/);
});

test('buildLaunchAgentPlist includes KeepAlive, listen and the selected AgentSam home', () => {
  const plist = buildLaunchAgentPlist({
    binary: '/Users/sam/.agentsam/bin/agentsamd',
    listen: '127.0.0.1:18765',
    stdoutLog: '/tmp/out.log',
    stderrLog: '/tmp/err.log',
  });
  assert.match(plist, /com\.inneranimalmedia\.agentsamd/);
  assert.match(plist, /KeepAlive/);
  assert.match(plist, /127\.0\.0\.1:18765/);
});

test('writeWindowsScheduledTask writes XML without calling schtasks when skipRegister', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-runtime-'));
  try {
    const result = await writeWindowsScheduledTask(
      home,
      path.join(home, '.agentsam', 'bin', 'agentsamd.exe'),
      '127.0.0.1:18765',
      { forcePlatform: 'win32', skipRegister: true },
    );
    assert.equal(result.kind, 'scheduled_task');
    assert.equal(result.taskName, WINDOWS_TASK_NAME);
    assert.equal(result.registered, false);
    assert.ok(fs.existsSync(result.xmlPath));
    const xml = fs.readFileSync(result.xmlPath, 'utf8');
    assert.match(xml, /agentsamd\.exe/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('parseLaunchctlPrint reads state, pid and last exit code', () => {
  const parsed = parseLaunchctlPrint('gui/501/com.inneranimalmedia.agentsamd = {\n\tstate = running\n\tprogram = /Users/sam/.local/bin/agentsamd\n\tpid = 8481\n\tlast exit code = 0\n}');
  assert.equal(parsed.loaded, true);
  assert.equal(parsed.running, true);
  assert.equal(parsed.pid, 8481);
  assert.equal(parsed.program, '/Users/sam/.local/bin/agentsamd');
  assert.equal(parseLaunchctlPrint('').loaded, false);
});

test('parseLaunchctlDisabled reads the Login Items override', () => {
  const out = 'disabled services = {\n\t"com.inneranimalmedia.agentsamd" => true\n\t"com.apple.siri" => false\n}';
  assert.equal(parseLaunchctlDisabled(out), true);
  assert.equal(parseLaunchctlDisabled('"com.inneranimalmedia.agentsamd" => false'), false);
  assert.equal(parseLaunchctlDisabled(''), false);
});

test('modern launchctl output preserves the outer job state and exact label override', () => {
  const parsed = parseLaunchctlPrint('gui/501/example = {\n\tstate = spawn scheduled\n\tpid = 8481\n\tendpoints = {\n\t\tstate = active\n\t\tpid = 9\n\t}\n}');
  assert.equal(parsed.state, 'spawn scheduled');
  assert.equal(parsed.running, false);
  assert.equal(parsed.pid, 8481);
  assert.equal(parseLaunchctlDisabled('"example" => disabled', 'example'), true);
  assert.equal(parseLaunchctlDisabled('"example" => enabled', 'example'), false);
  assert.equal(parseLaunchctlDisabled('"example.other" => disabled', 'example'), false);
});

test('darwinLaunchAgentStatus never claims starts-at-login when disabled in Settings', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-launchd-'));
  try {
    const plistDir = path.join(home, 'Library', 'LaunchAgents');
    fs.mkdirSync(plistDir, { recursive: true });
    fs.writeFileSync(path.join(plistDir, `${DARWIN_LAUNCH_LABEL}.plist`), buildLaunchAgentPlist({
      binary: '/Users/sam/.local/bin/agentsamd', listen: '127.0.0.1:18765',
      stdoutLog: '/tmp/out.log', stderrLog: '/tmp/err.log',
    }));
    const execFileAsync = async (cmd, args) => {
      if (args[0] === 'print') throw new Error('not loaded');
      return { stdout: `"${DARWIN_LAUNCH_LABEL}" => true` };
    };
    const status = await darwinLaunchAgentStatus(home, { platform: 'darwin', uid: 501, execFileAsync });
    assert.equal(status.plist_installed, true);
    assert.equal(status.run_at_load, true);
    assert.equal(status.disabled, true);
    assert.equal(status.starts_at_login, false);
    assert.equal(status.loaded, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('bootstrap uses modern gui-domain launchctl, disable boots out', async () => {
  const calls = [];
  let loaded = false;
  const execFileAsync = async (cmd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'print') {
      if (!loaded) throw new Error('not loaded');
      return { stdout: 'state = running\npid = 42' };
    }
    if (args[0] === 'bootstrap') loaded = true;
    if (args[0] === 'bootout') loaded = false;
    return { stdout: '' };
  };
  const opts = { platform: 'darwin', uid: 501, home: '/Users/sam', execFileAsync };
  const boot = await bootstrapDarwinLaunchAgent('/Users/sam/Library/LaunchAgents/x.plist', DARWIN_LAUNCH_LABEL, opts);
  assert.equal(boot.ok, true);
  assert.ok(calls.includes(`enable gui/501/${DARWIN_LAUNCH_LABEL}`));
  assert.ok(calls.some((c) => c.startsWith('bootstrap gui/501 ')));
  assert.ok(calls.includes(`kickstart gui/501/${DARWIN_LAUNCH_LABEL}`));
  assert.ok(!calls.some((c) => c.startsWith('load ') || c.startsWith('unload ')));

  const off = await setDarwinLaunchAgentEnabled('/Users/sam', false, opts);
  assert.equal(off.ok, true);
  assert.ok(calls.includes(`disable gui/501/${DARWIN_LAUNCH_LABEL}`));
  assert.ok(calls.includes(`bootout gui/501/${DARWIN_LAUNCH_LABEL}`));
});

test('Linux unit restarts the daemon and escapes systemd specifiers', () => {
  const unit = buildSystemdUserUnit({
    binary: '/home/a b/.local/bin/agentsamd', listen: '127.0.0.1:18765', home: '/home/a b', agentsamHome: '/home/a b/100%/.agentsam',
  });
  assert.match(unit, /^ExecStart="\/home\/a b\/\.local\/bin\/agentsamd" --listen "127\.0\.0\.1:18765"$/m);
  assert.match(unit, /100%%/);
  assert.match(unit, /^Restart=always$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
});

test('Linux service install enables the unit and boot start; a sandboxed home never touches systemd', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-systemd-'));
  try {
    assert.equal(systemdUserAvailable(home), false);
    assert.equal(await writeSystemdUserService(home, '/b/agentsamd', '127.0.0.1:18765', {}), null);
    const calls = [];
    const execFileAsync = async (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'loginctl') throw new Error('Access denied');
      return { stdout: args.includes('show') ? 'MainPID=42\nActiveState=active\nUnitFileState=enabled\n' : '' };
    };
    const options = { available: true, execFileAsync, user: 'dev' };
    const saved = await writeSystemdUserService(home, '/b/agentsamd', '127.0.0.1:18765', {}, options);
    assert.equal(saved.enabled, true);
    assert.equal(saved.boots_unattended, true);
    assert.deepEqual(calls, ['loginctl enable-linger dev', 'sudo -n loginctl enable-linger dev',
      'systemctl --user daemon-reload', 'systemctl --user enable agentsamd.service']);
    const status = await systemdUserStatus(home, {}, options);
    assert.deepEqual([status.running, status.enabled, status.pid], [true, true, 42]);
    assert.equal((await controlSystemdUserService(home, 'disable', {}, options)).ok, true);
    assert.equal(calls.at(-1), 'systemctl --user disable --now agentsamd.service');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
