import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { planLedgerRoute } from '../../src/sam/planning/goap.js';
import { createLocalSqliteDatabaseSync } from '../../src/local/sqlite.js';
import { applyRuntimeMigrationsSync } from '../../src/local/migrations.js';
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
  selectPlan, revisePlan, getCurrentPlan,
} from '../../src/commands/plan-ledger.js';

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-plan-ledger-'));
  fs.mkdirSync(path.join(root, '.agentsam', 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agentsam', 'config.json'), JSON.stringify({
    schema_version: 2,
    project: { name: 'fixture' },
    repository: { id: 'local:fixture' },
    local: {
      database: '.agentsam/data/agentsam.sqlite',
      schema: 'db/schema.sql',
    },
  }, null, 2));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const dbPath = path.join(root, '.agentsam', 'data', 'agentsam.sqlite');
  const db = createLocalSqliteDatabaseSync(dbPath);
  try { applyRuntimeMigrationsSync(db); }
  finally { db.close(); }
  return root;
}

test('local plan ledger persists a repo-scoped plan and task lifecycle', () => {
  const root = makeRepo();
  const ctx = openPlanLedger(root);
  try {
    const plan = createPlan(ctx, {
      title: 'Polish editor',
      goal: 'Ship a bounded evidence-driven polish pass',
      planType: 'sprint',
      tokenBudget: 50000,
    });
    assert.equal(plan.status, 'active');
    assert.equal(plan.metadata.repository_id, 'local:fixture');
    assert.equal(listPlans(ctx).length, 1);

    const step = addPlanStep(ctx, {
      planId: plan.id,
      title: 'Inspect selection contract',
      kind: 'inspect',
      priority: 'high',
    });
    assert.equal(step.status, 'open');
    assert.equal(step.metadata.kind, 'inspect');

    const running = setPlanStepStatus(ctx, step.id, 'running');
    assert.equal(running.status, 'running');
    assert.ok(running.started_at_unix);

    const blocked = setPlanStepStatus(ctx, step.id, 'blocked', { reason: 'missing contract test' });
    assert.equal(blocked.metadata.blocker_reason, 'missing contract test');
    assert.equal(getPlan(ctx, plan.id).tasks_blocked, 1);

    const done = setPlanStepStatus(ctx, step.id, 'complete');
    assert.equal(done.status, 'complete');
    assert.ok(done.completed_at_unix);
    const refreshed = getPlan(ctx, plan.id);
    assert.equal(refreshed.tasks_total, 1);
    assert.equal(refreshed.tasks_done, 1);
    assert.equal(refreshed.tasks_blocked, 0);

    const completed = setPlanStatus(ctx, plan.id, 'complete');
    assert.equal(completed.status, 'complete');
    assert.equal(listPlans(ctx).length, 0);
    assert.equal(listPlans(ctx, { all: true }).length, 1);
  } finally {
    ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('plan next honors dependency and priority ordering and can start atomically', () => {
  const root = makeRepo();
  const ctx = openPlanLedger(root);
  try {
    const plan = createPlan(ctx, { title: 'Ship machinery' });
    const low = addPlanStep(ctx, { planId: plan.id, title: 'Low', priority: 'low', kind: 'verify' });
    const dep = addPlanStep(ctx, { planId: plan.id, title: 'Dependency', priority: 'high', kind: 'inspect' });
    const critical = addPlanStep(ctx, { planId: plan.id, title: 'Critical blocked', priority: 'critical', kind: 'implement' });
    addPlanDependency(ctx, critical.id, dep.id);

    const next = getNextPlanStep(ctx, { planId: plan.id });
    assert.equal(next.step.id, dep.id);
    assert.equal(next.blocked.some((row) => row.task_id === critical.id), true);

    setPlanStepStatus(ctx, dep.id, 'complete');
    const started = getNextPlanStep(ctx, { planId: plan.id, start: true });
    assert.equal(started.step.id, critical.id);
    assert.equal(started.step.status, 'running');
    assert.equal(started.selection, 'started');

    const continuity = getNextPlanStep(ctx, { planId: plan.id });
    assert.equal(continuity.step.id, critical.id);
    assert.equal(continuity.selection, 'running');

    setPlanStepStatus(ctx, critical.id, 'complete');
    const after = getNextPlanStep(ctx, { planId: plan.id });
    assert.equal(after.step.id, low.id);
  } finally {
    ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('plan acceptance and evidence turn TODO completion into a gated ledger', () => {
  const root = makeRepo();
  const ctx = openPlanLedger(root);
  try {
    const plan = createPlan(ctx, { title: 'Prove work' });
    const step = addPlanStep(ctx, {
      planId: plan.id,
      title: 'Write contract',
      acceptance: [{ criterion: 'Contract persisted', required: true, status: 'pending' }],
    });

    assert.throws(() => setPlanStepStatus(ctx, step.id, 'complete'), /step_acceptance_incomplete/);

    const evidenced = addPlanStepEvidence(ctx, step.id, { type: 'file', ref: 'docs/contract.md' });
    assert.equal(evidenced.metadata.evidence.length, 1);

    const accepted = acceptPlanStep(ctx, step.id, 'Contract persisted', { evidenceRef: 'docs/contract.md' });
    assert.equal(accepted.metadata.acceptance[0].status, 'accepted');

    const done = setPlanStepStatus(ctx, step.id, 'complete');
    assert.equal(done.status, 'complete');
  } finally {
    ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('mission revision preserves IDs, evidence and task status; explicit selection wins over stale running work', () => {
  const root = makeRepo();
  const ctx = openPlanLedger(root);
  try {
    const mission = createPlan(ctx,{title:'Old mission',goal:'Old goal'});
    const first = addPlanStep(ctx,{planId:mission.id,title:'AR-001 Audit',acceptance:[{criterion:'Old criterion',required:true,status:'pending'}]});
    const second = addPlanStep(ctx,{planId:mission.id,title:'AR-002 Verify'});
    addPlanDependency(ctx,second.id,first.id);
    addPlanStepEvidence(ctx,first.id,{type:'source',ref:'src/original.js'});
    const other = createPlan(ctx,{title:'Other mission'});
    const stale = addPlanStep(ctx,{planId:other.id,title:'Stale work'});
    setPlanStepStatus(ctx,stale.id,'running');
    assert.equal(getCurrentPlan(ctx).id,other.id);
    const before = getPlan(ctx,mission.id);
    const revision = {expected_title:before.title,expected_updated_at_unix:before.updated_at_unix,title:'Operational readiness',goal:'Operate the same project across interfaces',acceptance:['Shared operation semantics'],
      tasks:[{id:first.id,description:'Audit handlers and compare authority paths.',acceptance:['Contract tests pass']},{id:second.id,description:'Run an end-to-end verification.',acceptance:['Receipt records the observed result']}]};
    assert.equal(revisePlan(ctx,mission.id,revision).applied,false);
    assert.deepEqual(getPlan(ctx,mission.id),before);
    assert.throws(()=>revisePlan(ctx,mission.id,{...revision,tasks:[...revision.tasks,{id:stale.id,description:'Not ours',acceptance:['No']} ]},{apply:true}),/plan_revision_task_invalid/);
    assert.deepEqual(getPlan(ctx,mission.id),before);
    revisePlan(ctx,mission.id,revision,{apply:true});
    const updated = selectPlan(ctx,mission.id);
    assert.equal(getCurrentPlan(ctx).id,mission.id);
    assert.equal(updated.title,revision.title);
    assert.equal(updated.tasks[0].id,first.id);
    assert.equal(updated.tasks[0].status,'open');
    assert.deepEqual(updated.tasks[0].metadata.evidence,before.tasks[0].metadata.evidence);
    assert.equal(updated.tasks[0].metadata.revisions[0].acceptance[0].criterion,'Old criterion');
    assert.deepEqual(updated.tasks[1].metadata.depends_on,[first.id]);
    assert.throws(()=>revisePlan(ctx,mission.id,revision,{apply:true}),/plan_revision_conflict/);
    const forecast = planLedgerRoute(updated);
    assert.deepEqual(forecast.action_ids,[first.id,second.id]);
    assert.equal(forecast.simulated,true);
    assert.equal(getPlan(ctx,mission.id).tasks_done,0);
    assert.throws(()=>setPlanStepStatus(ctx,first.id,'complete'),/step_acceptance_incomplete/);
    addPlanStepEvidence(ctx,first.id,{type:'test',ref:'fixture:verified'});
    acceptPlanStep(ctx,first.id,'Contract tests pass',{evidenceRef:'fixture:verified'});
    setPlanStepStatus(ctx,first.id,'complete');
    assert.deepEqual(planLedgerRoute(getPlan(ctx,mission.id)).action_ids,[second.id]);
    setPlanStepStatus(ctx,second.id,'blocked',{reason:'Missing test environment'});
    const blocked=planLedgerRoute(getPlan(ctx,mission.id));
    assert.equal(blocked.ok,false);
    assert.equal(blocked.unresolved[0].reason,'Missing test environment');
  } finally { ctx.close(); fs.rmSync(root,{recursive:true,force:true}); }
});
