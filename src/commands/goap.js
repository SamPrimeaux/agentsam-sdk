import { usageError } from '../../packages/agentsam-errors/src/cli.js';
import { renderGoapList } from '../../packages/agentsam-repository/src/goap.js';
import { resolveAccountAuth } from '../lib/account-session.js';
import { requestSharedGoals } from './goals.js';
import { tryResolveGitContext } from '../../packages/agentsam-repository/src/git-context.js';
import { buildLocalGoapState } from './goap-world.js';

function parseArgs(args = []) {
  const flags = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') {
      flags.json = true;
    } else if (a === '--shared') {
      flags.shared = true;
    } else if (a === '--local') {
      flags.local = true;
    } else if (a.startsWith('--priority=')) {
      flags.priority = a.slice('--priority='.length);
    } else if (a === '--priority' || a === '-p') {
      flags.priority = args[++i];
    } else if (a.startsWith('--subsystem=')) {
      flags.subsystem = a.slice('--subsystem='.length);
    } else if (a === '--subsystem' || a === '-s') {
      flags.subsystem = args[++i];
    } else if (a.startsWith('--status=')) {
      flags.status = a.slice('--status='.length);
    } else if (a === '--status') {
      flags.status = args[++i];
    } else if (a.startsWith('--reason=')) {
      flags.reason = a.slice('--reason='.length);
    } else if (a === '--reason' || a === '-r') {
      flags.reason = args[++i];
    } else if (a.startsWith('--limit=')) {
      flags.limit = parseInt(a.slice('--limit='.length), 10);
    } else if (a === '--limit' || a === '-n') {
      flags.limit = parseInt(args[++i], 10);
    } else if (a.startsWith('--desc=') || a.startsWith('--description=')) {
      flags.description = a.slice(a.indexOf('=') + 1);
    } else if (a === '--desc' || a === '--description') {
      flags.description = args[++i];
    } else if (a.startsWith('--account=')) {
      flags.accountId = a.slice('--account='.length);
    } else if (a === '--account') {
      flags.accountId = args[++i];
    } else if (!a.startsWith('-')) {
      flags._.push(a);
    }
  }
  return flags;
}

const SHARED_ACTIONS = {
  new: 'create', create: 'create', switch: 'activate', select: 'activate', close: 'close',
};

async function runSharedGoap(sub, flags, options) {
  const log = options.write ? (value = "") => options.write(String(value) + "\n") : console.log;
  const git = tryResolveGitContext({ cwd: options.cwd });
  if (git?.remoteHost !== 'github.com' || !git.repoFullName) {
    throw usageError('Shared GOAP requires a registered GitHub repository.',{command:'agentsam goap'});
  }
  const repositoryId = 'github:' + git.repoFullName.toLowerCase();
  const route = '/goap?' + new URLSearchParams({ repository: repositoryId, limit: String(flags.limit || 20) });
  const action = Object.hasOwn(SHARED_ACTIONS,sub) ? SHARED_ACTIONS[sub] : null;
  const body = action ? {
    action,
    ...(action === 'create'
      ? { title: flags._.join(' ').trim(), priority: flags.priority, subsystem: flags.subsystem, description: flags.description }
      : { ticketId: flags._[0], status: flags.status, reason: flags.reason }),
  } : undefined;
  const result = await requestSharedGoals(route, { ...options, command: 'agentsam goap', method: action ? 'POST' : 'GET', body });
  if (options.json) { log(JSON.stringify(result,null,2)); return; }
  if (action) {
    log(`${action === 'close' ? 'Closed' : 'Activated'} ${result.ticketId} [${result.status}]`);
  } else if (sub === 'list' || sub === 'ls') {
    log(renderGoapList(result));
  } else {
    const current = result.tickets.find(ticket => ticket.focused);
    log(current ? `${current.title} [${current.goal_status}]  ${current.id}` : 'No current shared GOAP goal.');
  }
}

/**
 * Handle agentsam goap [status|goal|why|plan|list|new|switch|close] command.
 */
export async function runGoap(subcommand = 'status', options = {}) {
  const log = options.write ? (value = '') => options.write(String(value) + '\n') : console.log;
  const cwd = options.cwd || process.cwd();
  const sub = String(subcommand || 'status').trim().toLowerCase();
  const flags = parseArgs(options.args || []);
  const jsonMode = Boolean(options.json || flags.json);
  const authority = resolveAccountAuth({ home: options.home, env: options.env });
  const configured = Boolean(authority.value || authority.kind || authority.error || authority.session);
  const readOperations = ['status', 'goal', 'why', 'plan'];
  const sharedOperations = [...readOperations, 'list', 'ls', ...Object.keys(SHARED_ACTIONS)];
  if (flags.accountId) {
    throw usageError('Account selection must come from the verified AgentSam account session, not an account ID argument.', {
      command:'agentsam goap', hints:{next:'Run agentsam whoami to inspect the selected account.'},
    });
  }
  if (flags.shared && flags.local) throw usageError('Choose either --shared or --local.', {command:'agentsam goap'});
  if (!flags.local && (configured || flags.shared || !readOperations.includes(sub))) {
    if (!sharedOperations.includes(sub)) throw usageError('Unknown GOAP command.',{command:'agentsam goap'});
    // The existing hosted endpoint exposes account-owned goals, not durable
    // plan/task contracts. Never substitute a local ledger for that missing API.
    if (['plan','why'].includes(sub)) {
      throw usageError('Account-owned GOAP route calculation is not yet exposed by the hosted planning service. No local plan was selected.', {
        command:'agentsam goap', hints:{next:'Run agentsam goap status to inspect the shared goal. Use --local only for explicitly local planning.'},
      });
    }
    return runSharedGoap(sub, flags, { ...options, cwd, json: jsonMode });
  }
  if (!readOperations.includes(sub)) throw usageError('Local GOAP supports read-only status, goal, why and plan. Use agentsam plan for explicitly local ledger management.',{command:'agentsam goap'});
  // Standalone or explicitly selected local mode. Preserve the existing
  // machine-readable world contract for local status/goal diagnostics.
  if (sub === 'plan' || !jsonMode) {
    const { runPlan } = await import('./plan.js');
    const view = sub === 'why' ? 'next' : sub === 'goal' ? 'show' : 'goap';
    return runPlan([view,...(options.args || []).filter(arg=>arg!=='--local'),...(jsonMode && !(options.args || []).includes('--json') ? ['--json'] : [])],
      { cwd, write: options.write, interactive: options.interactive });
  }
  const state = await buildLocalGoapState({ cwd });
  if (!state?.ok) {
    log(JSON.stringify({ok:false,source:'local_world',error:'no_local_plan'}));
    return;
  }
  log(JSON.stringify(state, null, 2));
}
