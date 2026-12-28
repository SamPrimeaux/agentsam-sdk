/**
 * Agent tool handlers for the account workflow runner (CANVAS_WORKFLOW).
 * Keyed by agentsam_tools.handler_key. Both go through the same runtime request
 * path as the Studio UI, so validation, limits and run receipts stay identical.
 */
import { handleWorkflowRuntimeRequest } from './work-workflow-runtime.js';
import { loadAccountWorkflow } from './work-workflows.js';
import { canRunWorkflow, workflowMembership } from './workflow-account.js';

const BASE = 'https://agentsam.internal/api/work/workflows';
const clean = value => String(value ?? '').trim();
const fail = (code, detail) => Object.assign(new Error(detail || code), { code });

export function createWorkflowToolHandlers(env, { actorId = '' } = {}) {
  // API-key callers carry no user, so the run is attributed to an account owner.
  async function actorFor(accountId) {
    if (!accountId) throw fail('authenticated_account_required');
    const user = clean(actorId) || clean((await env.DB.prepare(
      `SELECT user_id FROM account_memberships WHERE account_id=? AND status='active' AND role='owner' LIMIT 1`,
    ).bind(accountId).first())?.user_id);
    const membership = user && await workflowMembership(env.DB, user, accountId);
    if (!membership || !canRunWorkflow(membership.role)) throw fail('workflow_role_not_permitted');
    return user;
  }

  // Accepts the workflow id or its stable key, always inside the caller's account.
  async function resolveWorkflowId(accountId, args) {
    const ref = clean(args.workflow_id || args.workflowId || args.workflow_key);
    if (!ref) throw fail('workflow_id_or_key_required');
    const row = await env.DB.prepare(
      `SELECT id FROM agentsam_workflows WHERE account_id=? AND scope_type='account' AND (id=? OR workflow_key=?)
       ORDER BY (id=?) DESC, revision DESC LIMIT 1`,
    ).bind(accountId, ref, ref, ref).first();
    if (!row) throw fail('workflow_not_found');
    return row.id;
  }

  async function call(accountId, actor, path, init) {
    const response = await handleWorkflowRuntimeRequest(
      new Request(`${BASE}/${path}`, init), env, accountId,
      id => loadAccountWorkflow(env.DB, accountId, id), actor,
    );
    const body = await response.json();
    if (!body.ok) throw fail('workflow_request_failed', [body.error, ...(body.errors || [])].filter(Boolean).join(' '));
    return body;
  }

  return {
    'workflow.start': async ({ args = {}, context = {} }) => {
      const accountId = context.accountId;
      const actor = await actorFor(accountId);
      const workflowId = await resolveWorkflowId(accountId, args);
      const { run } = await call(accountId, actor, `${workflowId}/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': clean(args.idempotency_key) || crypto.randomUUID() },
        body: JSON.stringify({ input: args.input ?? {} }),
      });
      return { workflow_id: workflowId, run };
    },

    'workflow.status': async ({ args = {}, context = {} }) => {
      const accountId = context.accountId;
      const actor = await actorFor(accountId);
      const runId = clean(args.run_id);
      const owned = runId && await env.DB.prepare(
        'SELECT workflow_id FROM agentsam_workflow_runs WHERE id=? AND account_id=?',
      ).bind(runId, accountId).first();
      if (runId && !owned) throw fail('workflow_run_not_found');
      const workflowId = owned?.workflow_id || await resolveWorkflowId(accountId, args);
      const body = await call(accountId, actor, `${workflowId}/runs${runId ? `/${runId}` : ''}`, { method: 'GET' });
      return runId ? { workflow_id: workflowId, run: body.run } : { workflow_id: workflowId, runs: body.runs };
    },
  };
}
