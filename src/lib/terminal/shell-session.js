/**
 * Start, use and reuse a persistent shell on this machine.
 *
 * The shell itself belongs to the local runtime (agentsamd): it already owns
 * persistent PTY sessions, so this module is a thin client of the canonical
 * `terminal.sessions.*` operations and keeps no session state of its own.
 * Asking for the same shell in the same directory returns the session that is
 * already running (the daemon decides, atomically), so repeated hooks, CLI
 * calls and agents share one shell instead of piling up new ones.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { invoke } from '../../../packages/runtime-protocol/src/adapters/agentsamd.js';
import { runtimeTokenPath } from '../../remote-control/machine-connection.js';
import { listenAddr } from '../../commands/runtime.js';

export class ShellSessionError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

const OPERATIONS = [
  'terminal.sessions.list', 'terminal.sessions.get', 'terminal.sessions.create', 'terminal.sessions.input',
  'terminal.sessions.output', 'terminal.sessions.close',
];

function connectionFor({ home, env = process.env }) {
  let token = '';
  try { token = fs.readFileSync(runtimeTokenPath(home, env), 'utf8').trim(); } catch { /* reported below */ }
  if (!token) throw new ShellSessionError('runtime_token_missing', 'This computer is not connected to a local runtime. Run agentsam runtime install, then agentsam setup.');
  const addr = listenAddr(env);
  return { base_url: addr.startsWith('http') ? addr : `http://${addr}`, token, capabilities: { operations: OPERATIONS } };
}

async function call(options, operation, input = {}) {
  const outcome = await invoke({ connection: connectionFor(options), operation, input, fetch: options.fetchImpl || globalThis.fetch });
  if (outcome.ok) return outcome.result;
  const code = outcome.error?.code;
  if (code === 'transport_error') throw new ShellSessionError('daemon_unreachable', 'The local runtime is not running. Start it with agentsam runtime start.');
  if (outcome.status === 401 || code === 'auth_required') throw new ShellSessionError('runtime_token_rejected', 'The local runtime rejected this computer\'s token. Run agentsam remote doctor.');
  throw new ShellSessionError(String(outcome.error?.error || code || 'shell_session_failed'), outcome.error?.message);
}

function describe(data) {
  const session = data.session || {};
  return {
    id: session.id, shell: session.shell, shell_name: path.basename(session.shell || ''), cwd: session.cwd,
    pid: session.pid ?? null, state: session.state, created_at: session.created_at,
    reused: data.reused === true,
  };
}

/** Start a shell, or return the running one that already holds this shell in this directory. */
export async function ensureShellSession({ shell = 'bash', cwd = process.cwd(), reuse = true, cols = 120, rows = 32, ...options } = {}) {
  const data = await call(options, 'terminal.sessions.create', { shell, cwd: path.resolve(cwd), reuse, cols, rows });
  const session = describe(data);
  const requested = String(shell || '').trim();
  const matches = !requested || (session.shell && (requested.includes('/') || requested.includes('\\')
    ? session.shell === requested : path.basename(session.shell) === requested));
  if (!matches) {
    // Older daemons ignored the shell field. Never execute in an unintended
    // shell; only clean up when the response explicitly confirms new creation.
    if (data.reused === false && session.id) {
      try { await call(options, 'terminal.sessions.close', { session_id: session.id }); } catch { /* mismatch is still the primary error */ }
    }
    throw new ShellSessionError('terminal_shell_mismatch', `Requested ${requested}; daemon reported ${session.shell || 'no shell'} (PTY ${session.id || 'unknown'}). Update the native runtime before retrying.`);
  }
  return session;
}

export async function listShellSessions(options = {}) {
  const data = await call(options, 'terminal.sessions.list');
  return (data.sessions || []).map((session) => describe({ session }));
}

export async function closeShellSession({ sessionId, ...options }) {
  await call(options, 'terminal.sessions.close', { session_id: sessionId });
  return { closed: true, id: sessionId };
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

/**
 * The terminal echoes what was typed. Remove that echo (the command line and our
 * end-of-command line, whichever prompt precedes it) and terminal control
 * sequences, leaving what the command itself printed.
 */
function commandOutput(raw, command, marker) {
  const lines = raw.replace(ANSI, '').replace(/\r/g, '').split('\n');
  const firstLine = String(command).split('\n')[0];
  // Only the first echo is dropped: a command that prints its own text keeps that output.
  const echo = lines.findIndex((line) => line.includes(firstLine));
  const kept = lines.filter((line, index) => index !== echo && !line.includes(`%s${marker}`));
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  return kept.join('\n');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run one command in an existing session and wait for it to finish.
 * A unique marker carrying the exit status marks the end of the command's output,
 * so the call returns as soon as the command does, not after a fixed delay.
 */
export async function runInShellSession({ sessionId, command, timeoutMs = 60_000, pollMs = 40, ...options }) {
  if (!sessionId) throw new ShellSessionError('session_id_required');
  if (!String(command || '').trim()) throw new ShellSessionError('command_required');
  const marker = `__AGSAM_${randomBytes(6).toString('hex')}__`;
  const session = (await call(options, 'terminal.sessions.get', { session_id: sessionId })).session || {};
  const shellName = path.basename(session.shell || '');
  if (!['bash', 'zsh', 'sh', 'dash', 'ksh', 'fish'].includes(shellName)) {
    throw new ShellSessionError('terminal_command_status_unsupported', `Interactive ${shellName || 'unknown'} sessions are supported, but --run requires a POSIX-compatible shell or Fish. Use Bash for automated command execution.`);
  }
  const status = shellName === 'fish' ? '$status' : '"$?"';
  const start = await call(options, 'terminal.sessions.output', { session_id: sessionId, limit: 1 });
  let offset = start.total ?? start.next_offset ?? 0;
  const finish = `printf '\\n${marker}%s${marker}\\n' ${status}`;
  await call(options, 'terminal.sessions.input', { session_id: sessionId, data: `${command}\n${finish}\n` });

  const done = new RegExp(`${marker}(-?\\d+)${marker}`);
  let text = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chunk = await call(options, 'terminal.sessions.output', { session_id: sessionId, offset, limit: 65_536 });
    if (chunk.data) text += chunk.data;
    offset = chunk.next_offset ?? offset;
    const match = done.exec(text);
    if (match) {
      return { session_id: sessionId, exit_code: Number(match[1]), output: commandOutput(text.slice(0, match.index), command, marker), timed_out: false };
    }
    await sleep(pollMs);
  }
  return { session_id: sessionId, exit_code: null, output: commandOutput(text, command, marker), timed_out: true };
}

/** Foreground attach to an existing local daemon PTY, independent of conversation
 * state. Ctrl+] detaches without closing the PTY; Ctrl+C is sent to the child. */
export async function attachShellSession({ sessionId, input = process.stdin, output = process.stdout, pollMs = 60, ...options }) {
  if (!sessionId) throw new ShellSessionError('session_id_required');
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
    throw new ShellSessionError('terminal_attach_requires_tty', 'Attach requires an interactive terminal. Use terminal shell --run for automation.');
  }
  const initial = (await call(options, 'terminal.sessions.get', { session_id: sessionId })).session;
  if (!initial || initial.state !== 'running') throw new ShellSessionError('terminal_session_not_running');
  const decoder = new StringDecoder('utf8');
  const originalRaw = Boolean(input.isRaw);
  const originalFlowing = input.readableFlowing === true;
  let detached = false;
  let inputError = null;
  let pending = Promise.resolve();
  let offset = 0;
  const detach = () => { detached = true; };
  const onData = (chunk) => {
    if (detached) return;
    const text = decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    const end = text.indexOf('\x1d');
    const data = end === -1 ? text : text.slice(0, end);
    if (data) {
      input.pause?.();
      pending = pending.then(() => call(options, 'terminal.sessions.input', { session_id: sessionId, data }))
        .catch((err) => { inputError = err; detached = true; })
        .finally(() => { if (!detached) input.resume?.(); });
    }
    if (end !== -1) detach();
  };
  output.write('Attaching to ' + sessionId + ' · Ctrl+] detaches without closing.\r\n');
  try {
    input.setRawMode(true);
    input.on('data', onData);
    input.on('end', detach);
    input.resume?.();
    while (!detached) {
      const snapshot = await call(options, 'terminal.sessions.output', { session_id: sessionId, offset, limit: 65536 });
      if (snapshot.truncated && offset !== snapshot.offset) output.write('\r\n[Earlier terminal output unavailable]\r\n');
      if (snapshot.data) output.write(snapshot.data);
      const next = snapshot.next_offset ?? offset;
      if (snapshot.state === 'exited' && next >= (snapshot.total ?? next)) {
        return { session_id: sessionId, state: 'exited', exit_code: snapshot.exit_code ?? null };
      }
      offset = next;
      if (!detached) await sleep(pollMs);
    }
    await pending;
    if (inputError) throw inputError;
    return { session_id: sessionId, state: 'detached' };
  } finally {
    detached = true;
    input.off('data', onData);
    input.off('end', detach);
    input.setRawMode(originalRaw);
    if (originalFlowing) input.resume?.();
    else input.pause?.();
    await pending;
  }
}
