import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowToolHandlers } from './workflow-tool-handlers.js';

const env = (rows = {}) => ({ DB: { prepare: sql => ({ bind: (...values) => ({
  first: async () => rows.first?.(sql, values) ?? null,
  all: async () => ({ results: [] }),
}) }) } });

test('refuses a caller without an account', async () => {
  const handlers = createWorkflowToolHandlers(env());
  await assert.rejects(handlers['workflow.start']({ args: {}, context: {} }), { code: 'authenticated_account_required' });
});

test('refuses a role that cannot run workflows', async () => {
  const handlers = createWorkflowToolHandlers(env({ first: () => null }), { actorId: 'user_1' });
  await assert.rejects(handlers['workflow.status']({ args: { run_id: 'x' }, context: { accountId: 'au_1' } }), { code: 'workflow_role_not_permitted' });
});

test('does not reveal a run from another account', async () => {
  const handlers = createWorkflowToolHandlers(env({
    first: sql => sql.includes('account_memberships') ? { role: 'owner', accountId: 'au_1', user_id: 'user_1' } : null,
  }), { actorId: 'user_1' });
  await assert.rejects(handlers['workflow.status']({ args: { run_id: 'wrun_other' }, context: { accountId: 'au_1' } }), { code: 'workflow_run_not_found' });
});
