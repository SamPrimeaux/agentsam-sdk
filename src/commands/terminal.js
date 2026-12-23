/**
 * Local device identity + the account terminal-session spine.
 *
 * `terminal sessions` lists/closes/records the same terminal_sessions rows
 * desktop and web write, so a PTY started in the app is visible and
 * closable from the CLI (and vice versa). Pair and connect the AgentSam
 * daemon through `agentsam runtime connect`; the legacy terminal
 * enrollment path is retired.
 */
import { collectMachineIdentity } from '../lib/terminal/machine-identity.js';
import { deleteJson, getJson, postJson } from '../lib/core-client.js';

const SESSIONS_PATH = '/api/agent/terminal/sessions';

function printIdentity(identity, write) {
  write(`hostname:  ${identity.hostname || 'unknown'}`);
  write(`platform:  ${identity.platform || 'unknown'}`);
  write(`arch:      ${identity.arch || 'unknown'}`);
  write(`hw_model:  ${identity.model || 'unknown'}`);
}

function terminalUsage() {
  return [
    'agentsam terminal — inspect local device identity',
    '',
    'Usage:',
    '  agentsam terminal identity [--json]',
    '  agentsam terminal sessions [--status active|closed] [--json]',
    '  agentsam terminal sessions close <term_id> [--json]',
    '  agentsam terminal sessions record <pty_id> [--connection conn_id] [--cwd path] [--shell sh] [--json]',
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
