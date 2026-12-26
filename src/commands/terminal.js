/**
 * Local device identity + the account terminal-session spine.
 *
 * `terminal sessions` lists/closes/records the same terminal_sessions rows
 * desktop and web write, so a PTY started in the app is visible and
 * closable from the CLI (and vice versa). Pair and connect the AgentSam
 * daemon through `agentsam runtime connect`; the legacy terminal
 * enrollment path is retired.
 */
import { usageError } from '../errors/index.js';
import { collectMachineIdentity } from '../lib/terminal/machine-identity.js';
import { deleteJson, getJson, postJson } from '../lib/core-client.js';
import { ensureShellSession, runInShellSession, closeShellSession, listShellSessions, attachShellSession } from '../lib/terminal/shell-session.js';

const SESSIONS_PATH = '/api/agent/terminal/sessions';

function printIdentity(identity, write) {
  write(`hostname:  ${identity.hostname || 'unknown'}`);
  write(`platform:  ${identity.platform || 'unknown'}`);
  write(`arch:      ${identity.arch || 'unknown'}`);
  write(`hw_model:  ${identity.model || 'unknown'}`);
}

function terminalUsage() {
  return [
    'agentsam terminal — local PTYs and account terminal records (conversation history: agentsam session)',
    '',
    'Usage:',
    '  agentsam terminal identity [--json]',
    '  agentsam terminal list [--json]                  local attachable PTYs',
    '  agentsam terminal list --hosted [--json]         account terminal records',
    '  agentsam terminal attach <pty_id>               foreground local PTY',
    '  agentsam terminal sessions [--status active|closed] [--json]',
    '  agentsam terminal sessions close <term_id> [--json]',
    '  agentsam terminal sessions record <pty_id> [--connection conn_id] [--cwd path] [--shell sh] [--json]',
    '  agentsam terminal shell [--shell bash|zsh|fish|<path>] [--cwd dir] [--new] [--json]',
    '  agentsam terminal shell --run "<command>" [--timeout seconds]   run in the same shell, starting it if needed',
    '  agentsam terminal shell --list | --close <session_id>',
    '  agentsam terminal shell --hook   (as a hook command: start or reuse the shell, print hook metadata)',
    '  agentsam terminal --help',
    '',
    'Pair and connect the managed AgentSam daemon with:',
    '  agentsam runtime connect',
    '  agentsam runtime connect --server https://your-studio --code agsm-XXXX-XXXX-XXXX',
  ].join('\n');
}

export async function runTerminal(argv = [], options = {}) {
  const write = options.write || ((line) => console.log(line));
  if (argv.includes('--help') || argv.includes('-h') || argv.includes('help')) {
    write(terminalUsage());
    return { ok: true, help: true };
  }
  const sub = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'identity';
  const json = argv.includes('--json') || options.json === true;

  if (sub === 'enroll') {
    const result = {
      ok: false,
      error: 'terminal_enroll_retired',
      replacement: 'agentsam runtime connect',
    };
    if (json) write(JSON.stringify(result));
    else {
      write('The legacy terminal enrollment path is retired.');
      write('Use agentsam runtime connect to pair the managed agentsamd runtime.');
      write('Create the one-time pairing code in AgentSam → Settings → Machines & Runtimes → Add machine.');
    }
    return result;
  }

  if (sub === 'shell') return runShell(argv.slice(1), { ...options, write, json });
  if (sub === 'list') {
    if (argv.includes('--hosted')) return runTerminalSessions(argv.slice(1).filter((arg) => arg !== '--hosted'), options, write, json);
    return runShell(['--list', ...argv.slice(1)], { ...options, write, json });
  }
  if (sub === 'attach') {
    try {
      if (json || argv.length !== 2 || !argv[1] || argv[1].startsWith('-')) throw usageError('agentsam terminal attach <pty_id> requires an interactive terminal', { command: 'agentsam terminal attach', stage: 'validate' });
      const result = await attachShellSession({ sessionId: argv[1], home: options.home, env: options.env || process.env, fetchImpl: options.fetchImpl, input: options.stdin, output: options.stdout });
      return { ok: true, ...result };
    } catch (error) {
      const result = { ok: false, error: error?.cliContext?.command === 'agentsam terminal attach' ? error.message : error?.code || error?.message || 'terminal_attach_failed' };
      if (json) write(JSON.stringify(result)); else write(error?.message || result.error);
      return result;
    }
  }

  if (sub === 'sessions') {
    return runTerminalSessions(argv.slice(1), options, write, json);
  }
  if (sub !== 'identity') {
    write(terminalUsage());
    return { ok: false, error: 'terminal_usage' };
  }

  const identity = await (options.collectIdentity || collectMachineIdentity)();
  const payload = {
    hostname: identity.hostname || null,
    platform: identity.platform || null,
    arch: identity.arch || null,
    hw_model: identity.model || null,
  };
  if (json) write(JSON.stringify(payload));
  else printIdentity(identity, write);
  return { ok: true, ...payload };
}

function flagValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : '';
}

async function runTerminalSessions(argv, options, write, json) {
  const api = options.api || { getJson, postJson, deleteJson };
  const requestOptions = {
    env: options.env || process.env,
    home: options.home,
    explicit: options.token || '',
    fetchImpl: options.fetchImpl,
  };
  const action = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'list';
  try {
    if (action === 'list') {
      const status = flagValue(argv, '--status');
      const query = status ? `?status=${encodeURIComponent(status)}` : '';
      const payload = await api.getJson(`${SESSIONS_PATH}${query}`, requestOptions);
      const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
      if (json) write(JSON.stringify({ ok: true, sessions }));
      else if (!sessions.length) write('No recorded terminal sessions.');
      else {
        for (const session of sessions) {
          write(`${session.id}  ${session.status}  ${session.surface || 'unknown'}  ${session.daemon_session_id || '-'}  ${session.connection_id}  ${session.cwd || ''}`.trimEnd());
        }
      }
      return { ok: true, sessions };
    }
    if (action === 'close') {
      const id = argv[1] && !argv[1].startsWith('--') ? argv[1] : '';
      if (!id) { write(terminalUsage()); return { ok: false, error: 'terminal_session_id_required' }; }
      const payload = await api.deleteJson(`${SESSIONS_PATH}/${encodeURIComponent(id)}`, { reason: 'user_closed' }, requestOptions);
      if (json) write(JSON.stringify(payload));
      else write(`Closed ${payload.session_id || id} (${payload.close_reason || 'user_closed'}).`);
      return { ok: true, ...payload };
    }
    if (action === 'record') {
      const daemonSessionId = argv[1] && !argv[1].startsWith('--') ? argv[1] : '';
      if (!daemonSessionId) { write(terminalUsage()); return { ok: false, error: 'daemon_session_id_required' }; }
      const body = {
        surface: 'cli',
        daemon_session_id: daemonSessionId,
        client_id: flagValue(argv, '--client') || 'cli',
      };
      const connectionId = flagValue(argv, '--connection');
      if (connectionId) body.connection_id = connectionId;
      const cwd = flagValue(argv, '--cwd');
      if (cwd) body.cwd = cwd;
      const shell = flagValue(argv, '--shell');
      if (shell) body.shell = shell;
      const payload = await api.postJson(`${SESSIONS_PATH}/record`, body, requestOptions);
      if (json) write(JSON.stringify(payload));
      else write(`Recorded ${payload.terminal_session_id} for ${daemonSessionId} (${payload.state}).`);
      return { ok: true, ...payload };
    }
    write(terminalUsage());
    return { ok: false, error: 'terminal_sessions_usage' };
  } catch (error) {
    const result = { ok: false, error: String(error?.message || 'terminal_sessions_failed') };
    if (json) write(JSON.stringify(result));
    else write(`Terminal sessions failed: ${result.error}`);
    return result;
  }
}

function flag(args, name) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : null;
}

// The hook runtime writes one JSON envelope to stdin and closes it. Never wait on a
// stdin that stays open (a hook run by hand, a test): give it a moment, then move on.
async function hookCwd(stdin = process.stdin, waitMs = 1000) {
  if (stdin.isTTY) return null;
  const read = (async () => {
    const chunks = [];
    for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
    const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return typeof envelope.cwd === 'string' && envelope.cwd ? envelope.cwd : null;
  })().catch(() => null);
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  try { return await Promise.race([read, timeout]); } finally { clearTimeout(timer); }
}

/**
 * agentsam terminal shell: start, use and reuse one persistent shell.
 * As a hook (--hook) it never blocks the session: a missing runtime is reported
 * in the hook metadata and the exit code stays 0.
 */
export async function runShell(args, options = {}) {
  const write = options.write || ((line) => console.log(line));
  const hook = args.includes('--hook');
  const json = options.json || args.includes('--json');
  const common = { home: options.home, env: options.env || process.env, fetchImpl: options.fetchImpl };
  const emit = (value, text) => { if (hook) write(JSON.stringify({ metadata: value })); else if (json) write(JSON.stringify(value)); else write(text); };
  try {
    if (args.includes('--list')) {
      const sessions = await listShellSessions(common);
      emit({ sessions }, sessions.length ? sessions.map((s) => `${s.id}  ${s.shell_name}  ${s.state}  ${s.cwd}`).join('\n') : 'No shell sessions are running.');
      return { ok: true, sessions };
    }
    const closeId = flag(args, '--close');
    if (closeId) {
      const result = await closeShellSession({ sessionId: closeId, ...common });
      emit(result, `Closed ${closeId}.`);
      return { ok: true, ...result };
    }
    const session = await ensureShellSession({
      shell: flag(args, '--shell') || 'bash',
      cwd: flag(args, '--cwd') || (hook ? await hookCwd(options.stdin) : null) || process.cwd(),
      reuse: !args.includes('--new'),
      ...common,
    });
    const command = flag(args, '--run');
    if (!command) {
      emit({ shell_session: session }, `${session.reused ? 'Reusing' : 'Started'} ${session.shell_name} session ${session.id} in ${session.cwd}`);
      return { ok: true, session };
    }
    const seconds = Number(flag(args, '--timeout')) || 60;
    const result = await runInShellSession({ sessionId: session.id, command, timeoutMs: seconds * 1000, ...common });
    const payload = { shell_session: session, ...result };
    if (json || hook) emit(payload); else { if (result.output) write(result.output); }
    return { ok: !result.timed_out && result.exit_code === 0, ...payload };
  } catch (error) {
    const code = String(error?.code || error?.message || 'shell_session_failed');
    // A hook must never take a session down because a shell could not be had.
    if (hook) { write(JSON.stringify({ metadata: { shell_session: null, error: code } })); return { ok: true, hook: true, error: code }; }
    if (json) write(JSON.stringify({ ok: false, error: code })); else write(error?.message || code);
    return { ok: false, error: code };
  }
}
