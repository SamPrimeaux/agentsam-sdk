import { createAgentControlClient, createAuthorizedAgentControlClient } from '../acp/client.js';
import { usageError, processError } from '../errors/index.js';
import { isExplicitModelKey } from '../acp/model-key.js';

function clean(value) { return value == null ? '' : String(value).trim(); }
function number(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function parse(argv = []) {
  const out = {
    command: clean(argv[0]) || 'help',
    id: null,
    json: false,
    localDb: false,
    url: '',
    once: false,
    after: -1,
    limit: null,
    intervalMs: 1000,
    objective: '',
    role: '',
    workItemId: '',
    stepId: '',
    modelKey: '',
    runtimeRequirements: {},
    runtimeConnection: null,
    children: null,
  };
  let i = 1;
  if (!['help', 'start', 'list'].includes(out.command) && argv[i] && !String(argv[i]).startsWith('-')) out.id = String(argv[i++]);
  for (; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === '--json') out.json = true;
    else if (arg === '--local-db' || arg === '--local') out.localDb = true;
    else if (arg === '--once') out.once = true;
    else if (arg === '--url') out.url = String(argv[++i] || '');
    else if (arg.startsWith('--url=')) out.url = arg.slice(6);
    else if (arg === '--after') out.after = number(argv[++i], -1);
    else if (arg.startsWith('--after=')) out.after = number(arg.slice(8), -1);
    else if (arg === '--limit') out.limit = number(argv[++i], null);
    else if (arg.startsWith('--limit=')) out.limit = number(arg.slice(8), null);
    else if (arg === '--interval-ms') out.intervalMs = number(argv[++i], 1000);
    else if (arg.startsWith('--interval-ms=')) out.intervalMs = number(arg.slice(14), 1000);
    else if (arg === '--children-json' || arg.startsWith('--children-json=')) {
      try { out.children = JSON.parse(arg === '--children-json' ? String(argv[++i] || '') : arg.slice('--children-json='.length)); }
      catch { throw usageError('run_children_json_invalid', { command: 'agentsam run' }); }
      if (!Array.isArray(out.children) || !out.children.length || out.children.length > 100 ||
          out.children.some(child => !child || typeof child !== 'object' || Array.isArray(child) ||
            typeof child.objective !== 'string' || !child.objective.trim() ||
            Object.keys(child).some(key => !['objective','role','model_key'].includes(key)) ||
            (child.role != null && (typeof child.role !== 'string' || !child.role.trim())) ||
            (child.model_key != null && !isExplicitModelKey(child.model_key)))) {
        throw usageError('run_children_json_invalid', { command: 'agentsam run' });
      }
    }
    else if (arg === '--objective') out.objective = String(argv[++i] || '');
    else if (arg.startsWith('--objective=')) out.objective = arg.slice(12);
    else if (arg === '--role') out.role = String(argv[++i] || '');
    else if (arg.startsWith('--role=')) out.role = arg.slice(7);
    else if (arg === '--work-item') out.workItemId = String(argv[++i] || '');
    else if (arg.startsWith('--work-item=')) out.workItemId = arg.slice(12);
    else if (arg === '--step') out.stepId = String(argv[++i] || '');
    else if (arg.startsWith('--step=')) out.stepId = arg.slice(7);
    else if (arg === '--model' || arg.startsWith('--model=')) {
      out.modelKey = arg === '--model' ? String(argv[++i] || '') : arg.slice(8);
      if (!isExplicitModelKey(out.modelKey)) throw usageError('run_model_key_invalid', { command: 'agentsam run' });
    }
    else if (arg === '--runtime-connection') out.runtimeConnection = String(argv[++i] || '');
    else if (arg.startsWith('--runtime-connection=')) out.runtimeConnection = arg.slice('--runtime-connection='.length);
    else if (arg === '--runtime-json') out.runtimeRequirements = JSON.parse(String(argv[++i] || '{}'));
    else if (arg.startsWith('--runtime-json=')) out.runtimeRequirements = JSON.parse(arg.slice(15) || '{}');
    else throw usageError(`unknown_run_option:${arg}`, { command: 'agentsam run' });
  }
  if (out.children && (out.command !== 'spawn' || out.role || out.modelKey || out.workItemId || out.stepId))
    throw usageError('run_children_json_conflicting_options', { command: 'agentsam run' });
  if (out.children && out.localDb)
    throw usageError('run_children_requires_hosted_policy', { command: 'agentsam run' });
  if (out.localDb && out.url) throw usageError('run_local_database_conflicts_with_hosted_url', { command: 'agentsam run' });
  if (out.runtimeConnection !== null) {
    if (!['start', 'spawn'].includes(out.command)) throw usageError('run_runtime_connection_requires_start_or_spawn', { command: 'agentsam run' });
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(out.runtimeConnection)) {
      throw usageError('run_runtime_connection_invalid', { command: 'agentsam run' });
    }
    if (!out.runtimeRequirements || typeof out.runtimeRequirements !== 'object' || Array.isArray(out.runtimeRequirements)) {
      throw usageError('sam_runtime_requirements_invalid', { command: 'agentsam run' });
    }
    for (const field of ['connection_id', 'connectionId']) {
      const declared = clean(out.runtimeRequirements[field]);
      if (declared && declared !== out.runtimeConnection) throw usageError('run_runtime_connection_conflict', { command: 'agentsam run' });
    }
    out.runtimeRequirements = { ...out.runtimeRequirements, connection_id: out.runtimeConnection };
    delete out.runtimeRequirements.connectionId;
  }
  return out;
}

function help() {
  return [
    'Agent Sam · run',
    'Provider-neutral Agent Control Plane inspection and control.',
    '',
    'Usage:',
    '  agentsam run start --objective <text> [--role <slug>] [--model <key>] [--runtime-connection <id>] [--runtime-json <json>] [--json]',
    '  agentsam run list [--limit <n>] [--json]                  # newest runs and their ids',
    '  agentsam run get <run_id> [--json] [--local-db | --url <base-url>]',
    '  agentsam run tree <run_id> [--json]',
    '  agentsam run events <run_id> [--after <seq>] [--limit <n>] [--json]',
    '  agentsam run watch <run_id> [--after <seq>] [--interval-ms <ms>] [--once] [--json]',
    '  agentsam run spawn <parent_run_id> --objective <text> [--role <slug>] [--work-item <id>] [--step <id>] [--runtime-connection <id>] [--runtime-json <json>] [--json]',
    '  agentsam run spawn <parent_run_id> --children-json <array> [--objective <summary>] [--runtime-connection <id>] [--json]',
    '  agentsam run cancel <run_id> [--json]',
    '  agentsam run receipt <run_id> [--json]',
    '',
    'Host selection:',
    '  Uses authenticated hosted ACP run state by default. Use --url or AGENTSAM_CONTROL_PLANE_URL to override the host.',
    '  AGENTSAM_CONTROL_PLANE_TOKEN overrides the bearer token; AGENTSAM_API_KEY is used otherwise.',
    '  --runtime-connection selects an execution connection without changing the run database.',
    '  --local-db opts into project SQLite for offline development/tests; --local is its legacy alias.',
  ].join('\n');
}

function formatRun(run, clientKind) {
  if (!run) return 'run not found';
  return [
    'Agent Sam · run',
    `source   ${clientKind}`,
    `id       ${run.id}`,
    `status   ${run.status}${run.cancelRequested ? ' · cancel requested' : ''}`,
    `mode     ${run.mode || 'unknown'}`,
    `parent   ${run.parentRunId || '—'}`,
    `model    ${run.modelKey || '—'}`,
    `calls    model ${run.modelCallCount || 0} · tool ${run.toolCallCount || 0}`,
    `cost     $${Number(run.costUsd || 0).toFixed(6)}`,
  ].filter(Boolean).join('\n');
}

function treeLines(node, depth = 0, rows = []) {
  if (!node) return rows;
  const indent = '  '.repeat(depth);
  const details = [node.id, node.status, node.mode || 'agent', node.modelKey || 'model pending'];
  if (Number.isFinite(node.startedAt) && node.startedAt > 0) {
    const end = Number.isFinite(node.completedAt) ? node.completedAt : Date.now();
    details.push(Math.max(0, Math.floor((end - node.startedAt) / 1000)) + 's');
  }
  // These are the recorded per-run counters, not a recursive aggregate or a quote.
  if (node.modelCallCount > 0) {
    if (Number.isFinite(node.inputTokens) && Number.isFinite(node.outputTokens))
      details.push(`${node.inputTokens} in / ${node.outputTokens} out`);
    if (Number.isFinite(node.costUsd)) details.push(`recorded $${node.costUsd.toFixed(6)}`);
  } else details.push('no recorded model calls');
  rows.push(`${indent}${depth ? '└─ ' : ''}${details.join(' · ')}`);
  for (const child of node.children || []) treeLines(child, depth + 1, rows);
  return rows;
}

function eventLine(event) {
  const at = event.createdAt ? new Date(event.createdAt).toISOString() : '';
  return `#${event.seq} ${event.eventType}${event.phase ? ` · ${event.phase}` : ''}${event.label ? ` · ${event.label}` : ''}${at ? ` · ${at}` : ''}`;
}

function requireId(args) {
  if (!clean(args.id)) {
    throw usageError(`run_id_required:${args.command}`, { command: 'agentsam run', hint: `Usage: agentsam run ${args.command} <run_id>` });
  }
}

export async function runRun(argv = [], options = {}) {
  const args = parse(argv);
  const write = options.write || ((value) => process.stdout.write(String(value)));
  if (args.command === 'help' || args.command === '--help' || args.command === '-h') {
    write(help() + '\n');
    return { ok: true, command: 'help' };
  }
  if (!['list', 'start', 'get', 'tree', 'events', 'watch', 'spawn', 'cancel', 'receipt'].includes(args.command)) {
    throw usageError(`unknown_run_command:${args.command}`, { command: 'agentsam run' });
  }
  if (!['start', 'list'].includes(args.command)) requireId(args);

  const client = options.client || (args.localDb
    ? createAgentControlClient({ cwd: options.cwd || process.cwd(), local: true })
    : await createAuthorizedAgentControlClient({
      cwd: options.cwd || process.cwd(),
      url: args.url || options.url,
      token: options.token,
      fetchImpl: options.fetchImpl,
    }));

  if (args.command === 'list') {
    const listing = await client.recentRuns({ limit: args.limit ?? 20 });
    if (args.json) write(JSON.stringify(listing, null, 2) + '\n');
    else write((listing.runs.map((run) => `${run.id}  ${run.status}  ${run.mode || 'agent'}  ${run.modelKey || '—'}`).join('\n') || 'no runs yet · start one: agentsam run start --objective "<text>"') + '\n');
    return listing;
  }

  if (args.command === 'start') {
    if (!clean(args.objective)) {
      throw usageError('run_objective_required', { command: 'agentsam run', hint: 'Usage: agentsam run start --objective <text>' });
    }
    const started = await client.start({
      objective: args.objective,
      role: clean(args.role) || 'lead',
      model_key: clean(args.modelKey) || null,
      ...(args.modelKey ? { selected_by: 'manual' } : {}),
      runtime_requirements: args.runtimeRequirements,
    });
    if (args.json) write(JSON.stringify(started, null, 2) + '\n');
    else {
      write([
        'Agent Sam · run started',
        `run      ${started.run_id}`,
        `queue    ${started.queue || 'host-managed'}`,
        `status   ${started.status || 'queued'}`,
        ...(started.dispatch?.approval_id ? [`approval ${started.dispatch.approval_id} (account session required)`] : []),
        ...(started.dispatch?.error ? [`dispatch ${started.dispatch.error}`] : []),
      ].join('\n') + '\n');
    }
    return started;
  }

  if (args.command === 'get') {
    const run = await client.getRun(args.id);
    if (!run) throw processError(`run_not_found:${args.id}`, { command: 'agentsam run' });
    write(args.json ? JSON.stringify(run, null, 2) + '\n' : formatRun(run, client.kind) + '\n');
    return run;
  }

  if (args.command === 'tree') {
    const tree = await client.tree(args.id);
    if (!tree) throw processError(`run_not_found:${args.id}`, { command: 'agentsam run' });
    write(args.json ? JSON.stringify(tree, null, 2) + '\n' : treeLines(tree).join('\n') + '\n');
    return tree;
  }

  if (args.command === 'events') {
    const events = await client.events(args.id, { after: args.after, limit: args.limit ?? 200 });
    write(args.json ? JSON.stringify(events, null, 2) + '\n' : (events.map(eventLine).join('\n') || 'no events') + '\n');
    return events;
  }

  if (args.command === 'spawn') {
    if (!clean(args.objective) && !args.children) {
      throw usageError('child_run_objective_required', { command: 'agentsam run', hint: 'Usage: agentsam run spawn <parent_run_id> --objective <text>' });
    }
    const spawned = await client.spawn(args.id, {
      objective: args.objective,
      ...(args.children ? {children: args.children} : {}),
      role: clean(args.role) || null,
      work_item_id: clean(args.workItemId) || null,
      step_id: clean(args.stepId) || null,
      model_key: clean(args.modelKey) || null,
      runtime_requirements: args.runtimeRequirements,
    });
    if (args.json) write(JSON.stringify(spawned, null, 2) + '\n');
    else {
      write([
        'Agent Sam · child run',
        `parent   ${spawned.parent_run_id || args.id}`,
        `children ${(spawned.child_run_ids || [spawned.child_run_id].filter(Boolean)).join(', ') || '—'}`,
        `queue    ${spawned.queue || 'host-managed'}`,
        `status   ${spawned.status || spawned.dependency_status || 'pending'}`,
        ...(spawned.approval_id ? [`approval ${spawned.approval_id}`] : []),
        ...(spawned.dispatches || (spawned.dispatch ? [spawned.dispatch] : [])).map(row =>
          `dispatch ${row.run_id || spawned.child_run_id || '—'} · ${row.approval_id || row.error || row.status || 'prepared'}`),
      ].join('\n') + '\n');
    }
    return spawned;
  }

  if (args.command === 'cancel') {
    const run = await client.cancel(args.id);
    if (!run) throw processError(`run_not_found:${args.id}`, { command: 'agentsam run' });
    write(args.json ? JSON.stringify(run, null, 2) + '\n' : formatRun(run, client.kind) + '\n');
    return run;
  }

  if (args.command === 'receipt') {
    const receipt = await client.receipt(args.id);
    if (!receipt) throw processError(`run_not_found:${args.id}`, { command: 'agentsam run' });
    if (args.json) write(JSON.stringify(receipt, null, 2) + '\n');
    else {
      write([
        'Agent Sam · run receipt',
        `id       ${receipt.runId}`,
        `status   ${receipt.status}`,
        `terminal ${receipt.terminal ? 'yes' : 'no'}`,
        `events   ${receipt.eventCount}`,
        `children ${receipt.childRunCount}`,
        `cost     $${Number(receipt.usage?.costUsd || 0).toFixed(6)}`,
      ].join('\n') + '\n');
    }
    return receipt;
  }

  let after = args.after;
  const seen = [];
  const wait = options.sleep || sleep;
  do {
    const events = await client.events(args.id, { after, limit: args.limit ?? 200 });
    for (const event of events) {
      seen.push(event);
      after = Math.max(after, Number(event.seq));
      write(args.json ? JSON.stringify(event) + '\n' : eventLine(event) + '\n');
    }
    const run = await client.getRun(args.id);
    if (!run) throw processError(`run_not_found:${args.id}`, { command: 'agentsam run' });
    if (args.once || ['completed', 'failed', 'cancelled', 'timed_out'].includes(run.status)) {
      return { run, events: seen, after };
    }
    await wait(Math.max(100, args.intervalMs));
  } while (true);
}

