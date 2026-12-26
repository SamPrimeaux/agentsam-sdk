import { processError, usageError } from '../errors/index.js';
import path from 'node:path';
import { isCancel, select } from '@clack/prompts';
import { listLocalSessions, loadLocalSession, pullHostedSessionMetadata, listCachedHostedSessions } from '../lib/local-sessions.js';
import { readAccountSession } from '../lib/account-session.js';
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
    'agentsam resume --list --hosted [--since <unix-seconds>] [--json]',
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
  if (cwdIndex >= 0 && !argv[cwdIndex + 1]) throw usageError('--cwd requires a project path', { command: 'agentsam resume', stage: 'validate' });
  const cwd = cwdIndex >= 0 ? path.resolve(argv[cwdIndex + 1]) : path.resolve(options.cwd || process.cwd());
  const signedInAccount=readAccountSession({home:options.home})?.account_id || null;
  const hosted=argv.includes('--hosted');
  const sinceIndex=argv.indexOf('--since');
  if(sinceIndex>=0&&(!hosted||!/^\d+$/.test(argv[sinceIndex+1]||''))) throw usageError('--since requires --hosted and Unix seconds', { command: 'agentsam resume', stage: 'validate' });
  const since=sinceIndex<0?0:Number(argv[sinceIndex+1]);
  const args = argv.filter((_, index) => (cwdIndex < 0 || (index !== cwdIndex && index !== cwdIndex + 1)) &&
    (sinceIndex<0 || (index!==sinceIndex && index!==sinceIndex+1)));
  const positional = args.filter((arg) => !arg.startsWith('-'));
  const unknown = args.filter((arg) => arg.startsWith('-') && !['--json', '--list', '--hosted'].includes(arg));
  if (unknown.length) throw usageError(`unknown resume option: ${unknown[0]}`, { command: 'agentsam resume', stage: 'validate' });
  if (positional.length > 1) throw usageError('agentsam resume accepts at most one session id', { command: 'agentsam resume', stage: 'validate' });

  if (hosted) {
    if (!listOnly || positional.length) throw usageError('--hosted requires --list; hosted metadata is not a resumable transcript', { command: 'agentsam resume', stage: 'validate' });
    const accountId=signedInAccount;
    if(!accountId) throw processError('Run agentsam login to list hosted sessions.', { command: 'agentsam resume', reason: 'auth_missing', hints: { next: 'Run agentsam login.' } });
    const opts={home:options.home,cwd,accountId,since};
    let pull;
    try { pull=await pullHostedSessionMetadata(opts); } catch(error) { pull={complete:false,offline:Boolean(error?.transport),reason:error?.status===401||error?.status===403?'Sign in to the owning account.':'Hosted session pull failed; cached metadata is unchanged or partially refreshed.',nextSince:since}; }
    const sessions=listCachedHostedSessions(opts);
    if(json) writeLine(write,JSON.stringify({pull,sessions},null,2));
    else {
      writeLine(write,pull.complete?'Hosted session metadata':'Hosted session cache (pull incomplete or offline)');
      for(const row of sessions) writeLine(write,`${row.conversation_id}  ${row.title} [${row.state}; ${row.locally_resumable?'local state available':'metadata only'}]`);
      if(!sessions.length) writeLine(write,'No cached hosted sessions.');
    }
    return {pull,sessions};
  }
  if (listOnly || (json && !positional[0])) {
    const sessions = listLocalSessions({ home: options.home, cwd, limit: 30, accountId:signedInAccount });
    if (json) writeLine(write, JSON.stringify(sessions, null, 2));
    else write(renderSessionList(sessions));
    return sessions;
  }

  let sessionId = positional[0] || '';
  if (!sessionId) {
    const sessions = listLocalSessions({ home: options.home, cwd, limit: 30, accountId:signedInAccount });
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

  const session = loadLocalSession(sessionId, { home: options.home, cwd, accountId:signedInAccount });
  if (!session) throw processError(`session_not_found:${sessionId}`, { command: 'agentsam resume', reason: 'target_not_found' });
  if (json) { writeLine(write, JSON.stringify(session, null, 2)); return session; }

  writeLine(write, `\n  Resuming ${session.id}`);
  writeLine(write, `  ${session.title}`);
  writeLine(write, `  ${session.cwd}\n`);
  const runner = options.runShellImpl || runShell;
  await runner([], { cwd: session.cwd, intro: 'quiet', session, home: options.home });
  return session;
}

/** Conversation session namespace; terminal sessions are a separate resource. */
export async function runSession(argv = [], options = {}) {
  const write = options.write || ((text) => process.stdout.write(text));
  const sub = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'list';
  if (argv.includes('--help') || argv.includes('-h') || sub === 'help') {
    writeLine(write, [
      'agentsam session list [--cwd <path>] [--json]',
      'agentsam session list --hosted [--since <unix-seconds>] [--json]',
      'agentsam session resume [session-id] [--cwd <path>]',
      '',
      'Conversation history (not terminal/PTy sessions or runtime executions).',
      'Hosted metadata is not a transcript; resume requires the local provider state.',
      'See agentsam terminal sessions for recorded PTYs.',
    ].join('\n'));
    return null;
  }
  const rest = sub === argv[0] ? argv.slice(1) : argv;
  if (sub === 'list') return runResume(['--list', ...rest], options);
  if (sub === 'resume') return runResume(rest, options);
  throw usageError('Unknown session command: ' + sub + '. Use agentsam session --help.', { command: 'agentsam session', stage: 'validate' });
}
