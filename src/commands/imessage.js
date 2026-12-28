import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDaemonClient, DaemonError, toHandle } from '@inneranimalmedia/agentsam-sdk/communications';
import { processError, usageError } from '../../packages/agentsam-errors/src/cli.js';
import { runtimeTokenPath } from '../remote-control/machine-connection.js';
import { studioRequest } from '../remote-control/studio-client.js';

/** Daemon refusals that mean "not now" (row goes back to pending) rather than "this row is bad". */
const BLOCKED = new Set(['daemon_unreachable', 'automation_denied', 'needs_automation', 'needs_full_disk_access']);

const LABEL = 'com.agentsam.imessage-pump';
const PHONE_REFRESH_MS = 5 * 60_000;
const IDLE_MAX_SECONDS = 30;

export { toHandle };

/** Poll at the base interval while there is traffic; double up to 30s while idle. */
export function nextDelay(current, base, summary) {
  const active = summary.sent || summary.blocked || summary.failed || summary.inbound;
  return active ? base : Math.min(current * 2, Math.max(base, IDLE_MAX_SECONDS));
}

function clean(value) { return value == null ? '' : String(value).trim(); }

export function createLocalDaemon({ home = os.homedir(), env = process.env, fetchImpl } = {}) {
  return createDaemonClient({
    getToken: async () => {
      const token = clean(fs.readFileSync(runtimeTokenPath(home, env), 'utf8'));
      if (!token) throw new DaemonError('daemon_token_missing', 0);
      return token;
    },
    ...(fetchImpl ? { fetchImpl } : {}),
  });
}

async function readSavedPhone(request) {
  const out = await request('/api/settings/notifications');
  return clean(out?.settings?.phone);
}

/**
 * One pump pass: keep the daemon allowlist equal to the saved phone, deliver
 * claimed outbound rows, then forward inbound replies. Never throws for a
 * single bad row; the summary says what happened.
 */
export async function pumpOnce({ daemon, request = studioRequest, state = {} } = {}) {
  const summary = { sent: 0, blocked: 0, failed: 0, inbound: 0, allowlist: 'unchanged', error: null };
  let status;
  try { status = await daemon.status(); } catch (error) { summary.error = error.message; return summary; }

  try {
    if (!state.allowed || Date.now() - state.phoneAt >= PHONE_REFRESH_MS) {
      const phone = toHandle(await readSavedPhone(request));
      state.phoneAt = Date.now();
      if (phone && phone !== state.allowed) {
        await daemon.setAllowedHandles([phone]);
        state.allowed = phone;
        summary.allowlist = 'synced';
      }
    }
  } catch (error) { summary.error = `allowlist: ${error.message}`; }

  let claimed = [];
  try { claimed = (await request('/api/notify/imessage/claim', { method: 'POST', body: { limit: 10 } }))?.messages || []; }
  catch (error) { summary.error = `claim: ${error.message}`; return summary; }

  for (const row of claimed) {
    let result;
    try {
      await daemon.send({ to: toHandle(row.to), text: row.text });
      result = { id: row.id, ok: true };
      summary.sent += 1;
    } catch (error) {
      const code = error instanceof DaemonError ? error.message : 'send_failed';
      // The saved number may have changed since it was cached.
      if (code === 'handle_not_allowed') state.phoneAt = 0;
      if (BLOCKED.has(code)) { result = { id: row.id, blocked: true, error_code: code }; summary.blocked += 1; }
      else { result = { id: row.id, error_code: code }; summary.failed += 1; }
    }
    try { await request('/api/notify/imessage/result', { method: 'POST', body: result }); }
    catch (error) { summary.error = `result: ${error.message}`; }
  }

  if (status?.can_receive) {
    try {
      // Messages from anyone but the account's own handle never leave this Mac.
      const { messages, next } = await daemon.inbound({ limit: 100 });
      const mine = state.allowed ? messages.filter((m) => toHandle(m.handle) === state.allowed) : [];
      if (mine.length) {
        await request('/api/notify/imessage/inbound', {
          method: 'POST',
          body: { messages: mine.map((m) => ({ row_id: m.row_id ?? m.rowId, handle: m.handle, text: m.text })) },
        });
        summary.inbound = mine.length;
      }
      if (Number.isFinite(next)) await daemon.ack(next);
    } catch (error) { summary.error = `inbound: ${error.message}`; }
  }
  return summary;
}

function plist({ node, script, home }) {
  const logs = path.join(home, '.agentsam', 'logs');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>${node}</string><string>${script}</string><string>imessage</string><string>pump</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>${logs}/imessage-pump.log</string>
<key>StandardErrorPath</key><string>${logs}/imessage-pump.log</string>
</dict></plist>
`;
}

function install({ home = os.homedir(), node = process.execPath, script = process.argv[1], write }) {
  if (process.platform !== 'darwin') throw usageError('imessage install is macOS only', { command: 'agentsam imessage' });
  const target = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(path.join(home, '.agentsam', 'logs'), { recursive: true });
  fs.writeFileSync(target, plist({ node, script: fs.realpathSync(script), home }));
  const uid = String(process.getuid());
  spawnSync('launchctl', ['bootout', `gui/${uid}/${LABEL}`], { stdio: 'ignore' });
  const boot = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, target], { encoding: 'utf8' });
  if (boot.status !== 0) throw processError(`launchctl bootstrap failed: ${clean(boot.stderr)}`, { command: 'agentsam imessage', reason: 'execution_failed' });
  write(`  Pump installed and running (${LABEL}). Logs: ~/.agentsam/logs/imessage-pump.log\n`);
}

export async function runImessage(argv = [], deps = {}) {
  const write = deps.write || ((s) => process.stdout.write(s));
  const daemon = deps.daemon || createLocalDaemon();
  const request = deps.request || studioRequest;
  const [sub = 'status', ...rest] = argv;
  const json = rest.includes('--json');

  if (sub === 'status') {
    const status = await daemon.status();
    if (json) { write(JSON.stringify(status) + '\n'); return 0; }
    write(`  iMessage  send ${status.can_send ? 'ready' : 'blocked'} · receive ${status.can_receive ? 'ready' : 'blocked'}${status.blocker ? ` · ${status.blocker}` : ''}\n`);
    return 0;
  }
  if (sub === 'allow') {
    const handle = toHandle(rest.find((a) => !a.startsWith('-')) || await readSavedPhone(request));
    if (!handle) throw usageError('No phone given and none saved. Use: agentsam settings notifications --phone +15551234567', { command: 'agentsam imessage' });
    await daemon.setAllowedHandles([handle]);
    write(`  Allowed ${handle.slice(0, 2)}${'•'.repeat(Math.max(0, handle.length - 6))}${handle.slice(-4)}\n`);
    return 0;
  }
  if (sub === 'test') {
    const to = toHandle(rest.find((a) => !a.startsWith('-')) || await readSavedPhone(request));
    if (!to) throw usageError('No phone saved. Use: agentsam settings notifications --phone +15551234567', { command: 'agentsam imessage' });
    await daemon.setAllowedHandles([to]);
    await daemon.send({ to, text: 'AgentSam: iMessage notifications are on.' });
    write('  Test iMessage sent.\n');
    return 0;
  }
  if (sub === 'pump') {
    const state = {};
    const once = rest.includes('--once');
    const idx = rest.indexOf('--interval');
    const seconds = Math.max(2, Number(idx >= 0 ? rest[idx + 1] : 5) || 5);
    let delay = seconds;
    do {
      const summary = await pumpOnce({ daemon, request, state });
      if (once || json || summary.sent || summary.blocked || summary.failed || summary.inbound || summary.error) {
        write(JSON.stringify({ at: new Date().toISOString(), ...summary }) + '\n');
      }
      if (once) return summary.error ? 1 : 0;
      delay = nextDelay(delay, seconds, summary);
      await new Promise((resolve) => setTimeout(resolve, delay * 1000));
    } while (!deps.signal?.aborted);
    return 0;
  }
  if (sub === 'install') { install({ write }); return 0; }
  write('  Usage: agentsam imessage status | test [phone] | allow [phone] | pump [--once] [--interval s] | install\n');
  return sub === 'help' ? 0 : 1;
}
