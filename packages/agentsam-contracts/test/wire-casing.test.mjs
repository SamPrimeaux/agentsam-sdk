import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { DatabaseAgentControlClient } from '../../../src/acp/database-client.js';
import { projectRunEventToActivity } from '../dist/index.js';

const readSchema = name => JSON.parse(fs.readFileSync(new URL('../schemas/' + name, import.meta.url), 'utf8'));

test('run adapter preserves camelCase run projection while activity projection preserves snake_case wire keys', async () => {
  const row = {
    id: 'run_wire_1', account_id: 'acct_wire_1', status: 'running', cancel_requested: 0,
    model_call_count: 2, tool_call_count: 3, input_tokens: 100, cached_input_tokens: 10,
    output_tokens: 40, reasoning_tokens: 5, cost_usd: 0.012,
    created_at_unix: 1760000000, started_at_unix: 1760000001, updated_at_unix: 1760000002,
    pending_approval_count: 0, active_child_count: 0,
  };
  const database = {
    prepare(sql) {
      assert.match(sql, /WHERE r\.id = \? AND r\.account_id = \? LIMIT 1/);
      return { bind(id, accountId) {
        assert.equal(id, row.id);
        assert.equal(accountId, row.account_id);
        return { first: async () => row };
      } };
    },
  };
  const run = await new DatabaseAgentControlClient({ database, accountId: 'acct_wire_1' }).getRun('run_wire_1');
  assert.equal(run.schema, 'agentsam.run.v1');
  assert.equal(run.accountId, 'acct_wire_1');
  assert.equal(run.account_id, undefined);
  assert.equal(run.modelCallCount, 2);
  assert.equal(run.model_call_count, undefined);
  assert.ok(Object.keys(run).some(key => /[A-Z]/.test(key)), 'run wire projection retains camelCase names');

  const activity = projectRunEventToActivity({
    id: 'evt_wire_1', runId: 'run_wire_1', seq: 1, eventType: 'run.started',
    label: 'Run started', createdAt: 1760000001000, source: { kind: 'acp', name: 'local-studio' }, evidence: {},
  });
  assert.equal(activity.schema, 'agentsam.activity.v1');
  assert.equal(activity.run_id, 'run_wire_1');
  assert.equal(activity.runId, undefined);
  assert.equal(activity.step_id, null);
  assert.equal(activity.stepId, undefined);
  assert.equal(Object.keys(activity).some(key => /[A-Z]/.test(key)), false, 'activity wire keys remain snake_case/lowercase');

  const ajv = new Ajv2020({ allErrors: true, strict: false });
  assert.equal(ajv.compile(readSchema('activity.v1.schema.json'))(activity), true);
  const runSchema = readSchema('run.v1.schema.json');
  const activitySchema = readSchema('activity.v1.schema.json');
  assert.ok(runSchema.properties.accountId);
  assert.equal(runSchema.properties.account_id, undefined);
  assert.ok(activitySchema.properties.run_id);
  assert.equal(activitySchema.properties.runId, undefined);
});
