import { usageError } from '../../packages/agentsam-errors/src/cli.js';
import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { planLedgerRoute } from '../sam/planning/goap.js';
import { runBrand } from './brand.js';
import {
  acceptPlanStep,
  addPlanDependency,
  addPlanStep,
  addPlanStepEvidence,
  createPlan,
  getNextPlanStep,
  getPlan,
  listPlans,
  openPlanLedger,
  setPlanStatus,
  setPlanStepStatus,
  selectPlan, revisePlan,
} from './plan-ledger.js';

function parse(argv = []) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (!value.startsWith('--')) {
      opts._.push(value);
      continue;
    }
    const key = value.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      opts[key] = next;
      i += 1;
    } else {
      opts[key] = true;
    }
  }
  return opts;
}

function taskLabel(plan, task) {
  return task.title.match(/^[A-Z][A-Z0-9]*-\d+\b/)?.[0] || String(plan.tasks.findIndex(t => t.id === task.id) + 1);
}

function taskRef(plan, ref) {
  if (!plan) throw usageError('No active plan. Run agentsam plan select.', { command: 'plan' });
  const matches = plan.tasks.filter(t => t.id === ref || taskLabel(plan,t).toLowerCase() === String(ref).toLowerCase() || t.title.toLowerCase() === String(ref).toLowerCase());
  if (matches.length !== 1) throw usageError('Task not uniquely identified. Run agentsam plan to see available task labels.', { command: 'plan' });
  return matches[0];
}

function planRef(ctx, ref = 'current') {
  if (ref === 'current' || String(ref).startsWith('plan_')) return getPlan(ctx, ref);
  const rows = listPlans(ctx, { all: true });
  const matches = rows.filter(p => p.id === ref || p.title.toLowerCase() === String(ref).toLowerCase());
  if (matches.length !== 1) throw usageError('Plan not uniquely identified. Run agentsam plan list.', { command: 'plan' });
  return getPlan(ctx, matches[0].id);
}

function taskState(plan, task) {
  if (task.status !== 'open') return task.status;
  if ((task.metadata?.depends_on || []).some(id => plan.tasks.find(t => t.id === id)?.status !== 'complete')) return 'waiting';
  if (!task.description?.trim() || !task.metadata?.acceptance?.length) return 'needs spec';
  return 'ready';
}

function renderTask(plan, task) {
  const label = taskLabel(plan, task);
  const lines = ['','  ' + task.title, '  ' + taskState(plan, task) + ' · ' + task.priority + ' priority','',
    '  Instructions', '  ' + (task.description || 'Not specified. Revise this task before implementation.'), '', '  Acceptance'];
  const criteria = task.metadata?.acceptance || [];
  if (!criteria.length) lines.push('    Not specified — acceptance criteria are required.');
  for (const [i, entry] of criteria.entries()) lines.push('    ' + (entry.status === 'accepted' ? 'Accepted' : 'Pending') + ' ' + (i+1) + '. ' + (typeof entry === 'string' ? entry : entry.criterion));
  const deps = (task.metadata?.depends_on || []).map(id => plan.tasks.find(t => t.id === id)?.title || 'Missing prerequisite');
  if (deps.length) lines.push('', '  Prerequisites', ...deps.map(x => '    ' + x));
  if (task.metadata?.blocker_reason) lines.push('', '  Blocker: ' + task.metadata.blocker_reason);
  lines.push('', '  Recorded evidence (references, not acceptance proof)');
  for (const e of task.metadata?.evidence || []) lines.push('    ' + e.type + ': ' + e.ref + (e.note ? ' — ' + e.note : ''));
  if (!task.metadata?.evidence?.length) lines.push('    None recorded.');
  if (taskState(plan,task) === 'ready') lines.push('', '  Start: agentsam plan start ' + label);
  lines.push('  Review: agentsam plan review ' + label);
  return lines.join('\n') + '\n';
}

function renderPlan(plan, { route = false } = {}) {
  if (!plan) return 'No active plan. Run agentsam plan list or agentsam plan new "My goal".\n';
  const tasks = plan.tasks || [];
  const done = tasks.filter(t => t.status === 'complete').length;
  const cancelled = tasks.filter(t => t.status === 'cancelled').length;
  const ready = tasks.filter(t => taskState(plan,t) === 'ready').length;
  const waiting = tasks.filter(t => taskState(plan,t) === 'waiting').length;
  const unspecified = tasks.filter(t => taskState(plan,t) === 'needs spec').length;
  const lines = ['', '  ' + plan.title, '  ' + (plan.metadata?.selected ? 'Selected mission' : plan.status) + ' · ' + (plan.metadata?.repository_id || 'local'), '',
    '  Goal', '  ' + (plan.metadata?.goal || plan.summary_text || 'Not specified'), '',
    '  ' + done + '/' + (tasks.length-cancelled) + ' completed · ' + ready + ' ready · ' + waiting + ' waiting · ' + unspecified + ' need specification · ' + tasks.filter(t=>t.status==='running').length + ' running · ' + tasks.filter(t=>t.status==='blocked').length + ' blocked' + (cancelled ? ' · ' + cancelled + ' cancelled' : ''),
    '', '  Release acceptance'];
  for (const a of plan.metadata?.acceptance || []) lines.push('    ' + (typeof a === 'string' ? a : a.criterion));
  if (!plan.metadata?.acceptance?.length) lines.push('    Not specified.');
  lines.push('', route ? '  GOAP forecast (no actions executed)' : '  Work');
  const forecast = route ? planLedgerRoute(plan) : null;
  const ordered = forecast?.ok ? [...tasks.filter(t=>t.status==='complete'), ...forecast.action_ids.map(id=>tasks.find(t=>t.id===id)), ...tasks.filter(t=>t.status==='cancelled')] : tasks;
  for (const t of ordered) {
    const label = taskLabel(plan,t);
    const title = t.title.startsWith(label + ' ') ? t.title : label + ' ' + t.title;
    const criteria = t.metadata?.acceptance || [];
    lines.push('    ' + taskState(plan,t).padEnd(10) + ' ' + title + ' (' + criteria.filter(a=>a.status==='accepted').length + '/' + criteria.length + ' criteria accepted)');
  }
  if (forecast && !forecast.ok) lines.push('  No complete route: ' + forecast.status + '. Inspect blocked or missing prerequisites before proceeding.');
  if (forecast?.ok) lines.push('  Solver: ' + forecast.engine + ' · ' + forecast.expanded_states + ' explored states · cost ' + forecast.total_cost + ' (priority weights, not time)');
  const next = tasks.find(t=>t.status==='running') || (forecast?.ok ? ordered.find(t=>taskState(plan,t)==='ready') : tasks.find(t=>taskState(plan,t)==='ready'));
  if (next) lines.push('', '  Next: ' + next.title, '  ' + (next.description || 'Instructions missing; revise before implementation.'));
  lines.push('', '  agentsam plan next        Instructions and acceptance for next work',
    '  agentsam plan goap        Recalculate dependency route',
    '  agentsam plan select      Choose a mission',
    '  agentsam plan review      Inspect acceptance and evidence',
    '  agentsam plan --help      More commands');
  return lines.join('\n') + '\n';
}

function help(log = console.log) {
  log([
    '',
    'agentsam plan - manage your engineering mission',
    '  agentsam plan',
    '  agentsam plan goap',
    '  agentsam plan next',
    '  agentsam plan select',
    '  agentsam plan review',
    '  agentsam plan start next',
    '  agentsam plan task AR-001  (example task label)',
    '  agentsam plan revise --file revision.json  (preview; add --apply to save)',
    '',
    '  agentsam plan new "<title>" [--goal "..."] [--type feature|sprint|refactor|incident|daily|run] [--cwd PATH]',
    '  agentsam plan list [--all] [--json] [--cwd PATH]',
    '  agentsam plan show [current|PLAN_ID] [--json]',
    '  agentsam plan next [--plan PLAN_ID] [--start] [--json]',
    '  agentsam plan add "<step>" [--plan PLAN_ID] [--kind inspect|implement|verify|deploy|decision] [--acceptance "..."]',
    '  agentsam plan evidence TODO_ID --type TYPE --ref REF [--note "..."]',
    '  agentsam plan accept TODO_ID "<criterion>" [--evidence REF]',
    '  agentsam plan depends TODO_ID DEPENDENCY_ID',
    '  agentsam plan start TODO_ID',
    '  agentsam plan done TODO_ID',
    '  agentsam plan block TODO_ID [--reason "..."]',
    '  agentsam plan cancel TODO_ID',
    '  agentsam plan complete [PLAN_ID]',
    '  agentsam plan abandon [PLAN_ID]',
    '',
    'Existing domain plan:',
    '  agentsam plan brand --goap --json',
    '',
  ].join('\n'));
}

export async function runPlan(argv = [], options = {}) {
  const log = options.write ? (value = "") => options.write(String(value) + "\n") : console.log;
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY);
  const opts = parse(argv);
  const [sub = 'show', ...rest] = opts._;
  if (sub === 'help' || opts.help) return help(log);
  if (sub === 'brand') {
    return runBrand(['plan', ...rest, ...(opts.json ? ['--json'] : []), ...(opts.goap ? ['--goap'] : []), ...(opts.write ? ['--write'] : [])]);
  }

  const readOnly = ['list','show','next','goap','task','review'].includes(sub) && !opts.start || (sub === 'revise' && !opts.apply) || (sub === 'select' && !rest.length && !interactive);
  const ctx = openPlanLedger(opts.cwd || options.cwd || process.cwd(), { readOnly });
  try {
    let result;
    const taskIdFor = ref => {
      if (typeof ref === 'string' && ref.startsWith('todo_')) return ref;
      const plan = planRef(ctx,opts.plan || 'current');
      if (ref === 'next') {
        if (!plan) throw usageError('No matching active plan. Run agentsam plan select.', { command: 'plan' });
        const next = getNextPlanStep(ctx,{planId:plan.id});
        if (!next.step) throw usageError('No executable task. Run agentsam plan goap.', { command: 'plan' });
        return next.step.id;
      }
      return taskRef(plan,ref).id;
    };
    if (sub === 'select') {
      let ref = rest.join(' ');
      if (!ref) {
        const rows = listPlans(ctx);
        log('\n  Select a mission\n');
        for (const [i,row] of rows.entries()) log('  ' + (i+1) + '. ' + row.title);
        if (!interactive || !rows.length) return rows;
        const rl = createInterface({input:process.stdin,output:process.stdout});
        try { const choice = await rl.question('\n  Mission number (Enter cancels): '); ref = rows[Number(choice)-1]?.id || ''; }
        finally { rl.close(); }
        if (!ref) return;
      }
      const plan = planRef(ctx,ref);
      if (!plan) throw usageError('No matching plan. Run agentsam plan list.', { command: 'plan' });
      result = selectPlan(ctx,plan.id);
    } else if (sub === 'revise') {
      if (!opts.file || opts.file === true) throw usageError('Specify --file with a revision JSON document.', { command: 'plan' });
      const input = JSON.parse(fs.readFileSync(opts.file,'utf8'));
      const plan = planRef(ctx,rest.join(' ') || opts.plan || input.plan_id || 'current');
      if (!plan) throw usageError('No matching plan.', { command: 'plan' });
      result = revisePlan(ctx,plan.id,input,{apply:Boolean(opts.apply)});
      if (opts.json) log(JSON.stringify(result,null,2));
      else {
        log((result.applied ? 'Saved revision: ' : 'Revision preview: ') + result.title + '\n  ' + result.goal);
        for (const task of result.tasks) { log('\n  ' + task.title + '\n  ' + task.description); for (const a of task.acceptance) log('    Pending: ' + a.criterion); }
        log('\n  ' + result.tasks.length + ' existing tasks; no completion or acceptance state changed.');
      }
      return result;
    } else if (sub === 'goap') {
      const plan = planRef(ctx,rest.join(' ') || opts.plan || 'current');
      if (!plan) { log('No active plan. Run agentsam plan select.'); return null; }
      result = planLedgerRoute(plan);
      if (opts.json) log(JSON.stringify(result,null,2));
      else log(renderPlan(plan,{route:true}));
      return result;
    } else if (sub === 'task' || sub === 'review') {
      const plan = planRef(ctx,opts.plan || 'current');
      if (!plan) { log('No active plan.'); return null; }
      const tasks = rest.length ? [taskRef(plan,rest.join(' '))] : plan.tasks.filter(t=>t.status!=='cancelled');
      if (opts.json) log(JSON.stringify(tasks,null,2));
      else for (const task of tasks) log(renderTask(plan,task));
      return tasks;
    } else if (sub === 'new') {
      result = createPlan(ctx, {
        title: rest.join(' '),
        goal: opts.goal,
        planType: opts.type || 'feature',
        tokenBudget: opts.budget ? Number(opts.budget) : null,
      });
    } else if (sub === 'list') {
      result = listPlans(ctx, { all: Boolean(opts.all) });
    } else if (sub === 'show') {
      result = planRef(ctx, rest.join(' ') || opts.plan || 'current');
    } else if (sub === 'next') {
      const plan = planRef(ctx,opts.plan || 'current');
      result = getNextPlanStep(ctx, { planId: plan?.id || opts.plan || 'current', start: Boolean(opts.start) });
    } else if (sub === 'add') {
      result = addPlanStep(ctx, {
        planId: planRef(ctx,opts.plan || 'current')?.id || opts.plan || 'current',
        title: rest.join(' '),
        description: opts.description || null,
        priority: opts.priority || 'medium',
        kind: opts.kind || 'work',
        tokenBudget: opts.budget ? Number(opts.budget) : null,
        requiresApproval: Boolean(opts.approval),
        acceptance: opts.acceptance ? [{ criterion: String(opts.acceptance), required: true, status: 'pending' }] : [],
      });
    } else if (sub === 'evidence') {
      if (!rest[0]) throw usageError('TODO_ID is required', { command: 'plan' });
      result = addPlanStepEvidence(ctx, taskIdFor(rest[0]), { type: opts.type, ref: opts.ref, note: opts.note, hash: opts.hash });
    } else if (sub === 'accept') {
      if (!rest[0]) throw usageError('TODO_ID is required', { command: 'plan' });
      const taskId = taskIdFor(rest[0]);
      let criterion = rest.slice(1).join(' ');
      if (/^\d+$/.test(criterion)) {
        const plan = listPlans(ctx,{all:true}).map(p=>getPlan(ctx,p.id)).find(p=>p.tasks.some(t=>t.id===taskId));
        const entry = plan?.tasks.find(t=>t.id===taskId)?.metadata?.acceptance?.[Number(criterion)-1];
        criterion = typeof entry==='string'?entry:entry?.criterion;
      }
      result = acceptPlanStep(ctx, taskId, criterion, { evidenceRef: opts.evidence || null });
    } else if (sub === 'depends') {
      if (!rest[0] || !rest[1]) throw usageError('TODO_ID and DEPENDENCY_ID are required', { command: 'plan' });
      result = addPlanDependency(ctx, taskIdFor(rest[0]), taskIdFor(rest[1]));
    } else if (['start', 'done', 'block', 'cancel', 'reopen'].includes(sub)) {
      const taskId = taskIdFor(rest[0]);
      if (!taskId) throw usageError('TODO_ID is required', { command: 'plan' });
      const status = { start: 'running', done: 'complete', block: 'blocked', cancel: 'cancelled', reopen: 'open' }[sub];
      result = setPlanStepStatus(ctx, taskId, status, { reason: opts.reason || null });
    } else if (sub === 'complete' || sub === 'abandon') {
      const plan = planRef(ctx,rest.join(' ') || 'current');
      if (!plan) throw usageError('No matching plan.', { command: 'plan' });
      result = setPlanStatus(ctx, plan.id, sub === 'complete' ? 'complete' : 'abandoned');
    } else {
      return help(log);
    }

    if (opts.json) log(JSON.stringify(result, null, 2));
    else if (sub === 'list') {
      if (!result.length) log('\nNo local plans for this repository.\n');
      else {
        log('\nAgentSam plans\n');
        for (const plan of result) log('  ' + (plan.metadata?.selected ? '* ' : '  ') + plan.title + ' · ' + plan.status + ' · ' + plan.tasks_done + '/' + plan.tasks_total);
        log('  agentsam plan select — choose by name or menu');
        log('');
      }
    } else if (sub === 'next') {
      if (!result.step) log('\nNo executable open step. Run agentsam plan goap to inspect prerequisites.\n');
      else {
        const plan = getPlan(ctx,result.plan.id);
        log('\n  Next work · ' + plan.title + '\n' + renderTask(plan,result.step));
      }
    } else if (['add','evidence','accept','depends'].includes(sub) || ['start', 'done', 'block', 'cancel', 'reopen'].includes(sub)) {
      log('\n  ' + result.id + '  [' + result.status + '] ' + result.title + '\n');
    } else {
      log(renderPlan(result));
    }
    return result;
  } finally {
    ctx.close();
  }
}
