import { processError } from '../../packages/agentsam-errors/src/cli.js';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const requireSqlite = createRequire(import.meta.url);
import { randomBytes } from 'node:crypto';
import { createLocalSqliteDatabaseSync } from '../local/sqlite.js';
import { applyRuntimeMigrationsSync } from '../local/migrations.js';
import { getLocalDatabasePath, tryReadProjectConfig } from '../lib/project-config.js';
import { tryResolveGitContext } from '../../packages/agentsam-repository/src/git-context.js';

function id(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + randomBytes(4).toString('hex');
}

function parseJson(value, fallback) {
  try { return JSON.parse(String(value || '')); }
  catch { return fallback; }
}

function repositoryIdFor(root, git, config) {
  return config?.repository?.id
    || (git?.repoFullName ? 'github:' + git.repoFullName.toLowerCase() : null)
    || 'local:' + root;
}

export function openPlanLedger(cwd = process.cwd(), { readOnly = false } = {}) {
  const git = tryResolveGitContext({ cwd });
  const root = git?.root || path.resolve(cwd);
  // A repository is not required to adopt AgentSam configuration to use plans.
  const config = tryReadProjectConfig(root);
  const dbPath = path.resolve(root, getLocalDatabasePath(config));
  // Reads must not create a database or apply migrations as a side effect.
  let db = null;
  if (readOnly) {
    if (fs.existsSync(dbPath)) {
      const { DatabaseSync } = requireSqlite('node:sqlite');
      db = new DatabaseSync(dbPath, { readOnly: true });
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agentsam_plans','agentsam_todo')").all();
      if (tables.length !== 2) { db.close(); db = null; }
    }
  } else {
    db = createLocalSqliteDatabaseSync(dbPath);
    applyRuntimeMigrationsSync(db);
    db.exec('PRAGMA foreign_keys = ON;');
  }
  return {
    db, dbPath, root, git, readOnly,
    repositoryId: repositoryIdFor(root, git, config),
    close() { db?.close(); },
  };
}

function planMetadata(ctx, input = {}) {
  return {
    schema: 'agentsam.plan.v1',
    repository_id: ctx.repositoryId,
    repository_root: ctx.root,
    branch: ctx.git?.branch || null,
    revision: ctx.git?.revisionSha || null,
    dirty: Boolean(ctx.git?.dirty),
    goal: input.goal || input.title || '',
    acceptance: input.acceptance || [],
    evidence: input.evidence || [],
    scope: input.scope || {},
    created_by: input.createdBy || 'cli',
  };
}

function taskMetadata(ctx, input = {}) {
  return {
    schema: 'agentsam.todo.v1',
    repository_id: ctx.repositoryId,
    kind: input.kind || 'work',
    depends_on: input.dependsOn || [],
    acceptance: input.acceptance || [],
    evidence: input.evidence || [],
    blocker_reason: input.blockerReason || null,
  };
}

function hydratePlan(row) {
  return row ? { ...row, metadata: parseJson(row.metadata_json, {}) } : null;
}

function hydrateTask(row) {
  return row ? { ...row, metadata: parseJson(row.metadata_json, {}) } : null;
}

function refreshPlanCounts(ctx, planId) {
  const counts = ctx.db.prepare(
    "SELECT COUNT(*) AS total, " +
    "SUM(CASE WHEN status = 'complete' THEN 1 ELSE 0 END) AS done, " +
    "SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked " +
    "FROM agentsam_todo WHERE plan_id = ?"
  ).get(planId);
  ctx.db.prepare(
    'UPDATE agentsam_plans SET tasks_total = ?, tasks_done = ?, tasks_blocked = ?, updated_at_unix = unixepoch() WHERE id = ?'
  ).run(Number(counts?.total || 0), Number(counts?.done || 0), Number(counts?.blocked || 0), planId);
}

export function createPlan(ctx, input) {
  const title = String(input?.title || '').trim();
  if (!title) throw new Error('plan_title_required');
  const goal = String(input?.goal || title).trim();
  const planId = id('plan');
  const metadata = planMetadata(ctx, { ...input, title, goal });
  ctx.db.prepare(
    "INSERT INTO agentsam_plans (" +
    "id, account_id, session_id, agent_run_id, plan_type, title, status, summary_text, token_budget, metadata_json" +
    ") VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)"
  ).run(
    planId,
    input?.accountId || null,
    input?.sessionId || null,
    input?.agentRunId || null,
    input?.planType || 'feature',
    title,
    goal,
    input?.tokenBudget ?? null,
    JSON.stringify(metadata),
  );
  return getPlan(ctx, planId);
}

export function listPlans(ctx, { all = false } = {}) {
  if (!ctx.db) return [];
  const sql =
    "SELECT * FROM agentsam_plans " +
    "WHERE json_extract(metadata_json, '$.repository_id') = ? " +
    (all ? '' : "AND status IN ('draft','active') ") +
    "ORDER BY updated_at_unix DESC, created_at_unix DESC";
  return ctx.db.prepare(sql).all(ctx.repositoryId).map(hydratePlan);
}

export function getCurrentPlan(ctx) {
  if (!ctx.db) return null;
  const row = ctx.db.prepare(
    "SELECT p.* FROM agentsam_plans p " +
    "WHERE json_extract(p.metadata_json, '$.repository_id') = ? " +
    "AND p.status IN ('active','draft') " +
    "ORDER BY " +
    "CASE WHEN json_extract(p.metadata_json, '$.selected') = 1 THEN 0 ELSE 1 END, " +
    "EXISTS(SELECT 1 FROM agentsam_todo t WHERE t.plan_id = p.id AND t.status = 'running') DESC, " +
    "CASE p.status WHEN 'active' THEN 0 ELSE 1 END, p.updated_at_unix DESC, p.created_at_unix DESC LIMIT 1"
  ).get(ctx.repositoryId);
  return hydratePlan(row);
}

export function getPlan(ctx, planId = 'current') {
  if (!ctx.db) return null;
  const plan = planId === 'current'
    ? getCurrentPlan(ctx)
    : hydratePlan(ctx.db.prepare('SELECT * FROM agentsam_plans WHERE id = ? LIMIT 1').get(planId));
  if (!plan || plan.metadata?.repository_id !== ctx.repositoryId) return null;
  const tasks = ctx.db.prepare(
    'SELECT * FROM agentsam_todo WHERE plan_id = ? ORDER BY sort_order ASC, created_at_unix ASC'
  ).all(plan.id).map(hydrateTask);
  return { ...plan, tasks };
}

export function addPlanStep(ctx, input) {
  const plan = getPlan(ctx, input?.planId || 'current');
  if (!plan) throw new Error('active_plan_required');
  const title = String(input?.title || '').trim();
  if (!title) throw new Error('step_title_required');
  const taskId = id('todo');
  const order = ctx.db.prepare(
    'SELECT COALESCE(MAX(sort_order), 0) + 10 AS next_order FROM agentsam_todo WHERE plan_id = ?'
  ).get(plan.id)?.next_order || 10;
  ctx.db.prepare(
    "INSERT INTO agentsam_todo (" +
    "id, account_id, plan_id, agent_run_id, title, description, status, priority, sort_order, token_budget, requires_approval, metadata_json" +
    ") VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)"
  ).run(
    taskId,
    input?.accountId || plan.account_id || null,
    plan.id,
    input?.agentRunId || null,
    title,
    input?.description || null,
    input?.priority || 'medium',
    Number(order),
    input?.tokenBudget ?? null,
    input?.requiresApproval ? 1 : 0,
    JSON.stringify(taskMetadata(ctx, input)),
  );
  refreshPlanCounts(ctx, plan.id);
  return hydrateTask(ctx.db.prepare('SELECT * FROM agentsam_todo WHERE id = ?').get(taskId));
}

const PRIORITY_ORDER = Object.freeze({ critical: 0, high: 1, medium: 2, low: 3 });

function getTask(ctx, taskId) {
  if (!ctx.db) return null;
  const task = hydrateTask(ctx.db.prepare('SELECT * FROM agentsam_todo WHERE id = ? LIMIT 1').get(taskId));
  if (!task) return null;
  // IDs alone do not grant access when a custom shared SQLite store is used.
  return getPlan(ctx, task.plan_id) ? task : null;
}

function dependencyBlockers(ctx, task) {
  const ids = Array.isArray(task?.metadata?.depends_on) ? task.metadata.depends_on : [];
  if (!ids.length) return [];
  const blockers = [];
  for (const dependencyId of ids) {
    const dependency = getTask(ctx, dependencyId);
    if (!dependency || dependency.status !== 'complete') {
      blockers.push({
        id: dependencyId,
        status: dependency?.status || 'missing',
        title: dependency?.title || null,
      });
    }
  }
  return blockers;
}

function pendingAcceptance(task) {
  const entries = Array.isArray(task?.metadata?.acceptance) ? task.metadata.acceptance : [];
  return entries.filter((entry) => {
    if (typeof entry === 'string') return true;
    if (!entry || typeof entry !== 'object') return false;
    return entry.required !== false && entry.status !== 'accepted';
  });
}

export function getNextPlanStep(ctx, { planId = 'current', start = false } = {}) {
  const plan = getPlan(ctx, planId);
  if (!plan && !ctx.db) return {plan:null,step:null,selection:'uninitialized',blocked:[],evidence:[],acceptance:[],depends_on:[],recommended_action:null};
  if (!plan) return {plan:null,step:null,selection:'no_active_plan',blocked:[],evidence:[],acceptance:[],depends_on:[],recommended_action:null};
  const rank = (a, b) => {
    const priority = (PRIORITY_ORDER[a.priority] ?? 99) - (PRIORITY_ORDER[b.priority] ?? 99);
    if (priority !== 0) return priority;
    if (Number(a.sort_order) !== Number(b.sort_order)) return Number(a.sort_order) - Number(b.sort_order);
    return Number(a.created_at_unix) - Number(b.created_at_unix);
  };
  const running = (plan.tasks || []).filter((task) => task.status === 'running').sort(rank);
  if (running.length) {
    const selected = running[0];
    return {
      plan: { id: plan.id, title: plan.title, status: plan.status },
      step: selected,
      selection: 'running',
      blocked: [],
      evidence: selected?.metadata?.evidence || [],
      acceptance: selected?.metadata?.acceptance || [],
      depends_on: selected?.metadata?.depends_on || [],
      recommended_action: 'agentsam plan show ' + plan.id,
    };
  }

  const candidates = (plan.tasks || [])
    .filter((task) => task.status === 'open')
    .sort(rank);

  const blocked = [];
  let selected = null;
  for (const task of candidates) {
    const blockers = dependencyBlockers(ctx, task);
    if (!blockers.length) {
      selected = task;
      break;
    }
    blocked.push({ task_id: task.id, blockers });
  }

  if (selected && start) selected = setPlanStepStatus(ctx, selected.id, 'running');
  return {
    plan: { id: plan.id, title: plan.title, status: plan.status },
    step: selected,
    selection: selected ? (start ? 'started' : 'open') : 'none',
    blocked,
    evidence: selected?.metadata?.evidence || [],
    acceptance: selected?.metadata?.acceptance || [],
    depends_on: selected?.metadata?.depends_on || [],
    recommended_action: selected
      ? (start ? 'agentsam plan show ' + plan.id : 'agentsam plan start ' + selected.id)
      : null,
  };
}

export function addPlanStepEvidence(ctx, taskId, input = {}) {
  const task = getTask(ctx, taskId);
  if (!task) throw new Error('step_not_found:' + taskId);
  const type = String(input.type || 'evidence').trim();
  const ref = String(input.ref || '').trim();
  if (!ref) throw new Error('evidence_ref_required');
  const metadata = { ...task.metadata };
  const evidence = Array.isArray(metadata.evidence) ? [...metadata.evidence] : [];
  const duplicate = evidence.some((entry) => entry && typeof entry === 'object' && entry.type === type && entry.ref === ref);
  if (!duplicate) {
    evidence.push({
      type,
      ref,
      hash: input.hash ? String(input.hash) : null,
      note: input.note ? String(input.note) : null,
      added_at_unix: Math.floor(Date.now() / 1000),
    });
  }
  metadata.evidence = evidence;
  ctx.db.prepare('UPDATE agentsam_todo SET metadata_json = ?, updated_at_unix = unixepoch() WHERE id = ?')
    .run(JSON.stringify(metadata), taskId);
  return getTask(ctx, taskId);
}

export function acceptPlanStep(ctx, taskId, criterion, { evidenceRef = null } = {}) {
  const task = getTask(ctx, taskId);
  if (!task) throw new Error('step_not_found:' + taskId);
  const text = String(criterion || '').trim();
  if (!text) throw new Error('acceptance_criterion_required');
  const metadata = { ...task.metadata };
  const entries = Array.isArray(metadata.acceptance) ? [...metadata.acceptance] : [];
  if (!entries.some(entry => (typeof entry === 'string' ? entry : entry?.criterion) === text))
    throw new RangeError('acceptance_criterion_not_declared');
  const evidence = Array.isArray(metadata.evidence) ? metadata.evidence : [];
  if (!evidenceRef || !evidence.some(entry => entry?.ref === evidenceRef))
    throw new RangeError('acceptance_evidence_not_recorded');
  const now = Math.floor(Date.now() / 1000);
  let matched = false;
  metadata.acceptance = entries.map((entry) => {
    const entryText = typeof entry === 'string' ? entry : String(entry?.criterion || '');
    if (entryText !== text) return entry;
    matched = true;
    return {
      criterion: text,
      required: typeof entry === 'object' ? entry.required !== false : true,
      status: 'accepted',
      accepted_at_unix: now,
      evidence_ref: evidenceRef || (typeof entry === 'object' ? entry.evidence_ref || null : null),
    };
  });
  ctx.db.prepare('UPDATE agentsam_todo SET metadata_json = ?, updated_at_unix = unixepoch() WHERE id = ?')
    .run(JSON.stringify(metadata), taskId);
  return getTask(ctx, taskId);
}

export function addPlanDependency(ctx, taskId, dependencyId) {
  const task = getTask(ctx, taskId);
  const dependency = getTask(ctx, dependencyId);
  if (!task) throw new Error('step_not_found:' + taskId);
  if (!dependency) throw new Error('dependency_not_found:' + dependencyId);
  if (task.plan_id !== dependency.plan_id) throw new Error('dependency_cross_plan_not_allowed');
  if (task.id === dependency.id) throw new Error('dependency_self_reference');
  // An A -> B -> A cycle would leave no executable next step.
  const stack = [dependency.id];
  const seen = new Set();
  while (stack.length) {
    const current = stack.pop();
    if (current === task.id) throw new RangeError('dependency_cycle_not_allowed');
    if (seen.has(current)) continue;
    seen.add(current);
    const node = getTask(ctx, current);
    for (const ref of node?.metadata?.depends_on || []) stack.push(ref);
  }
  const metadata = { ...task.metadata };
  const dependsOn = new Set(Array.isArray(metadata.depends_on) ? metadata.depends_on : []);
  dependsOn.add(dependency.id);
  metadata.depends_on = [...dependsOn];
  ctx.db.prepare('UPDATE agentsam_todo SET metadata_json = ?, updated_at_unix = unixepoch() WHERE id = ?')
    .run(JSON.stringify(metadata), taskId);
  return getTask(ctx, taskId);
}

export function setPlanStepStatus(ctx, taskId, status, { reason = null } = {}) {
  const allowed = new Set(['open', 'running', 'blocked', 'complete', 'cancelled']);
  if (!allowed.has(status)) throw new Error('invalid_step_status:' + status);
  const task = getTask(ctx, taskId);
  if (!task) throw new Error('step_not_found:' + taskId);
  if (status === 'running' || status === 'complete') {
    const blockers = dependencyBlockers(ctx, task);
    if (blockers.length) throw new Error('step_dependencies_incomplete:' + blockers.map((row) => row.id).join(','));
  }
  if (status === 'complete') {
    const acceptance = pendingAcceptance(task);
    if (acceptance.length) {
      const labels = acceptance.map((entry) => typeof entry === 'string' ? entry : entry.criterion).filter(Boolean);
      throw new Error('step_acceptance_incomplete:' + labels.join(' | '));
    }
  }
  const metadata = { ...task.metadata };
  if (status === 'blocked') metadata.blocker_reason = reason || metadata.blocker_reason || 'blocked';
  else metadata.blocker_reason = null;

  let startedSql = 'started_at_unix';
  let completedSql = 'NULL';
  if (status === 'running') startedSql = 'COALESCE(started_at_unix, unixepoch())';
  if (status === 'complete') completedSql = 'unixepoch()';
  if (status === 'cancelled') completedSql = 'COALESCE(completed_at_unix, unixepoch())';

  ctx.db.prepare(
    'UPDATE agentsam_todo SET status = ?, metadata_json = ?, started_at_unix = ' + startedSql +
    ', completed_at_unix = ' + completedSql + ', updated_at_unix = unixepoch() WHERE id = ?'
  ).run(status, JSON.stringify(metadata), taskId);
  refreshPlanCounts(ctx, task.plan_id);
  return hydrateTask(ctx.db.prepare('SELECT * FROM agentsam_todo WHERE id = ?').get(taskId));
}

export function setPlanStatus(ctx, planId, status) {
  const allowed = new Set(['draft', 'active', 'complete', 'abandoned']);
  if (!allowed.has(status)) throw new Error('invalid_plan_status:' + status);
  const plan = getPlan(ctx, planId || 'current');
  if (!plan) throw new Error('plan_not_found');
  if (status === 'complete') {
    const incomplete = plan.tasks.filter(task => task.status !== 'complete');
    if (incomplete.length) throw new RangeError('plan_steps_incomplete:' + incomplete.map(task => task.id).join(','));
  }
  ctx.db.prepare('UPDATE agentsam_plans SET status = ?, updated_at_unix = unixepoch() WHERE id = ?').run(status, plan.id);
  return getPlan(ctx, plan.id);
}


/** Explicit repository selection, stored with the existing plan, not a new ledger. */
export function selectPlan(ctx, planId) {
  if (ctx.readOnly || !ctx.db) throw processError('plan_write_context_required', { command: 'plan' });
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const plan = getPlan(ctx, planId);
    if (!plan || !['active', 'draft'].includes(plan.status)) throw processError('active_plan_required', { command: 'plan' });
    for (const row of listPlans(ctx, { all: true })) {
      if (row.id !== plan.id && row.metadata?.selected !== true) continue;
      const metadata = { ...row.metadata, selected: row.id === plan.id };
      ctx.db.prepare('UPDATE agentsam_plans SET metadata_json = ?, updated_at_unix = unixepoch() WHERE id = ?').run(JSON.stringify(metadata), row.id);
    }
    ctx.db.exec('COMMIT');
    return getPlan(ctx, plan.id);
  } catch (error) { ctx.db.exec('ROLLBACK'); throw error; }
}

/** Revision is a validated transaction. Existing evidence, IDs and status are retained. */
export function revisePlan(ctx, planId, input, { apply = false } = {}) {
  const text = (value, label, limit) => {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw processError(label + '_invalid', { command: 'plan' });
    return value.trim();
  };
  const list = (value, label) => {
    if (!Array.isArray(value) || !value.length || value.length > 40) throw processError(label + '_invalid', { command: 'plan' });
    return [...new Set(value.map(v => text(v, label, 2000)))];
  };
  function prepare() {
    const plan = getPlan(ctx, planId);
    if (!plan || !['active', 'draft'].includes(plan.status)) throw processError('active_plan_required', { command: 'plan' });
    if (input.expected_title && input.expected_title !== plan.title) throw processError('plan_revision_conflict', { command: 'plan' });
    if (input.expected_updated_at_unix != null && input.expected_updated_at_unix !== plan.updated_at_unix) throw processError('plan_revision_conflict', { command: 'plan' });
    const title = text(input.title, 'plan_title', 180);
    const goal = text(input.goal, 'plan_goal', 4000);
    const acceptance = list(input.acceptance, 'plan_acceptance');
    if (!Array.isArray(input.tasks) || !input.tasks.length) throw processError('plan_revision_tasks_required', { command: 'plan' });
    const seen = new Set();
    const tasks = input.tasks.map(update => {
      const task = plan.tasks.find(t => t.id === update.id);
      if (!task || seen.has(task.id)) throw processError('plan_revision_task_invalid', { command: 'plan' });
      seen.add(task.id);
      if (!['open', 'blocked'].includes(task.status)) throw processError('plan_revision_task_not_open:' + task.id, { command: 'plan' });
      if ((task.metadata.acceptance || []).some(a => a?.status === 'accepted')) throw processError('plan_revision_requires_acceptance_review:' + task.id, { command: 'plan' });
      if (update.expected_status && task.status !== update.expected_status) throw processError('plan_revision_conflict:' + task.id, { command: 'plan' });
      const criteria = list(update.acceptance, 'task_acceptance');
      return { task, title: text(update.title || task.title, 'task_title', 180),
        description: text(update.description, 'task_description', 12000),
        acceptance: criteria.map(criterion => ({ criterion, required: true, status: 'pending' })) };
    });
    return { plan, title, goal, acceptance, tasks };
  }
  if (apply) {
    if (ctx.readOnly || !ctx.db) throw processError('plan_write_context_required', { command: 'plan' });
    ctx.db.exec('BEGIN IMMEDIATE');
  }
  try {
    const change = prepare();
    const preview = { plan_id: change.plan.id, title: change.title, goal: change.goal,
      acceptance: change.acceptance, tasks: change.tasks.map(t => ({ id: t.task.id, title: t.title, description: t.description, acceptance: t.acceptance })), applied: apply };
    if (!apply) return preview;
    const at = Math.floor(Date.now() / 1000);
    const previous = change.plan.metadata;
    const metadata = { ...previous, goal: change.goal, acceptance: change.acceptance,
      revisions: [...(previous.revisions || []), { at, title: change.plan.title, goal: previous.goal,
        acceptance: previous.acceptance, scope: previous.scope, source_revision: ctx.git?.revisionSha || null }] };
    ctx.db.prepare('UPDATE agentsam_plans SET title = ?, summary_text = ?, metadata_json = ?, updated_at_unix = unixepoch() WHERE id = ?')
      .run(change.title, change.goal, JSON.stringify(metadata), change.plan.id);
    for (const update of change.tasks) {
      const old = update.task.metadata;
      const next = { ...old, acceptance: update.acceptance,
        revisions: [...(old.revisions || []), { at, title: update.task.title, description: update.task.description,
          acceptance: old.acceptance, source_revision: ctx.git?.revisionSha || null }] };
      ctx.db.prepare('UPDATE agentsam_todo SET title = ?, description = ?, metadata_json = ?, updated_at_unix = unixepoch() WHERE id = ?')
        .run(update.title, update.description, JSON.stringify(next), update.task.id);
    }
    ctx.db.exec('COMMIT');
    return preview;
  } catch (error) { if (apply) ctx.db.exec('ROLLBACK'); throw error; }
}
