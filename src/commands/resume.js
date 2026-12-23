import path from 'node:path';
import { isCancel, select } from '@clack/prompts';
import { createLocalSession, listLocalSessions, loadLocalSession } from '../lib/local-sessions.js';
import { listRemoteSessions, mergeSessionLists } from '../lib/remote-session-sync.js';
import { runShell } from './shell.js';

function writeLine(write, value = '') { write(`${value}\n`); }
function formatWhen(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value || '') : date.toLocaleString();
}

export function renderSessionList(sessions = []) {
  if (!sessions.length) return '\n  No resumable Agent Sam sessions found.\n';
  const lines = ['', '  Agent Sam · sessions', ''];
  for (const row of sessions) {
    lines.push(`  ${row.id}  ${row.title}`);
    lines.push(`    ${formatWhen(row.updated_at)} · ${row.model_key || 'no model'} · ${row.cwd}`);
  }
  lines.push('');
  return lines.join('\n');
}

function resumeHelp() {
  return [
    'agentsam resume [session-id]',
    'agentsam resume --list [--cwd <path>] [--json]',
    'agentsam resume [session-id] --cwd <path> [--json]',
    '',
    'Resume a saved AgentSam session in the canonical shell runtime.',
    'With no session id, an interactive picker lists the 30 most recent',
    'sessions for the current project; --list only prints them.',
  ].join('\n');
}

export async function runResume(argv = [], options = {}) {
  const write = options.write || ((text) => process.stdout.write(text));
  if (argv.includes('--help') || argv.includes('-h')) {
    writeLine(write, resumeHelp());
    return null;
  }
  const json = argv.includes('--json');
  const listOnly = argv.includes('--list');
  const cwdIndex = argv.indexOf('--cwd');
  if (cwdIndex >= 0 && !argv[cwdIndex + 1]) throw new Error('--cwd requires a project path');
  const cwd = cwdIndex >= 0 ? path.resolve(argv[cwdIndex + 1]) : path.resolve(options.cwd || process.cwd());
  const args = argv.filter((_, index) => cwdIndex < 0 || (index !== cwdIndex && index !== cwdIndex + 1));
  const positional = args.filter((arg) => !arg.startsWith('-'));
  const unknown = args.filter((arg) => arg.startsWith('-') && !['--json', '--list'].includes(arg));
  if (unknown.length) throw new Error(`unknown resume option: ${unknown[0]}`);
  if (positional.length > 1) throw new Error('agentsam resume accepts at most one session id');

  if (listOnly || (json && !positional[0])) {
    const local = listLocalSessions({ home: options.home, cwd, limit: 30 });
    const remote = options.remoteSessionsImpl
      ? await options.remoteSessionsImpl().catch(() => [])
      : await listRemoteSessions().catch(() => []);
    const sessions = mergeSessionLists(local, remote);
    if (json) writeLine(write, JSON.stringify(sessions, null, 2));
    else write(renderSessionList(sessions));
    return sessions;
  }

  let sessionId = positional[0] || '';
  if (!sessionId) {
    const sessions = listLocalSessions({ home: options.home, cwd, limit: 30 });
    if (!sessions.length) { write(renderSessionList([])); return null; }
    const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!interactive) { write(renderSessionList(sessions)); return null; }
    const choice = await select({
      message: 'Resume Agent Sam session',
      options: sessions.map((row) => ({
        value: row.id,
        label: row.title,
        hint: `${path.basename(row.cwd)} · ${formatWhen(row.updated_at)}`,
      })),
    });
    if (isCancel(choice)) return null;
    sessionId = choice;
  }

  let session = loadLocalSession(sessionId, { home: options.home, cwd });
  if (!session) {
    // Remote account record exists but this machine has no mirror yet:
    // hydrate the local mirror from remote truth instead of local-only scope.
    const remote = options.remoteSessionsImpl
      ? await options.remoteSessionsImpl().catch(() => [])
      : await listRemoteSessions().catch(() => []);
    const row = remote.find((entry) => entry.id === sessionId);
    if (row) session = createLocalSession({ id: row.id, cwd, project_root: cwd, title: row.title, model_key: row.model_key }, { home: options.home, projectRoot: cwd });
  }
  if (!session) throw new Error(`session_not_found:${sessionId}`);
  if (json) { writeLine(write, JSON.stringify(session, null, 2)); return session; }

  writeLine(write, `\n  Resuming ${session.id}`);
  writeLine(write, `  ${session.title}`);
  writeLine(write, `  ${session.cwd}\n`);
  const runner = options.runShellImpl || runShell;
  await runner([], { cwd: session.cwd, intro: 'quiet', session, home: options.home });
  return session;
}
