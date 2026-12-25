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
  return describe(data);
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
  const status = path.basename(session.shell || '') === 'fish' ? '$status' : '"$?"';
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
