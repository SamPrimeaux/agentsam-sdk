import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  AGENT_HOOK_DEFINITION_SCHEMA,
  AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA,
  assertAgentHookDefinition,
  assertAgentHookExecutionReceipt,
  projectAgentHookExecutionReceipt,
} from '../dist/hooks.js';

test('portable hook definitions and execution receipts are published as first-class contracts', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./schemas/agent-hook-definition.v1.schema.json'], './schemas/agent-hook-definition.v1.schema.json');
  assert.equal(pkg.exports['./schemas/agent-hook-execution-receipt.v1.schema.json'], './schemas/agent-hook-execution-receipt.v1.schema.json');

  const definitionSchema = JSON.parse(await readFile(new URL('../schemas/agent-hook-definition.v1.schema.json', import.meta.url), 'utf8'));
  const receiptSchema = JSON.parse(await readFile(new URL('../schemas/agent-hook-execution-receipt.v1.schema.json', import.meta.url), 'utf8'));
  assert.equal(definitionSchema.$id.endsWith('/agent-hook-definition.v1.schema.json'), true);
  assert.equal(receiptSchema.$id.endsWith('/agent-hook-execution-receipt.v1.schema.json'), true);
  assert.equal(definitionSchema.properties.schema.const, AGENT_HOOK_DEFINITION_SCHEMA);
  assert.equal(receiptSchema.properties.schema.const, AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA);

  const definition = {
    schema: AGENT_HOOK_DEFINITION_SCHEMA,
    hookKey: 'notify-on-completion',
    eventKeys: ['workflow.completed'],
    enabled: true,
    priority: 20,
    timeoutMs: 15000,
    failureMode: 'open',
    filter: { payload: { status: 'completed' } },
    actions: [{ actionId: 'send-notice', type: 'event', target: 'notification.send', input: { template: 'complete' } }],
  };
  const receipt = {
    schema: AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA,
    executionId: 'hexec_1', hookKey: definition.hookKey, eventId: 'event_1',
    status: 'completed', startedAt: 100, completedAt: 120, durationMs: 20,
    actionExecutionIds: ['act_1'], metadata: { source: 'local-studio' },
  };
  assertAgentHookDefinition(definition);
  assertAgentHookExecutionReceipt(receipt);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  assert.equal(ajv.compile(definitionSchema)(definition), true);
  assert.equal(ajv.compile(receiptSchema)(receipt), true);
  assert.throws(() => assertAgentHookDefinition({ ...definition, actions: [] }), /actions must be a non-empty array/);
  assert.throws(() => assertAgentHookExecutionReceipt({ ...receipt, status: 'success' }), /status is invalid/);
});

test('callback runtime receipts project to the durable contract without values or native error messages', () => {
  const projected = projectAgentHookExecutionReceipt({
    schema: 'agentsam.hook.receipt.v1', hook_id: 'runtime-hook-1', hook: 'platform_event',
    status: 'failed', started_at: 100, completed_at: 125, duration_ms: 25,
    input_keys: ['eventType'], output_keys: [],
    error: { error_code: 'HOOK_EXECUTION_FAILED', failure_class: 'adapter', retryable: false, message: 'must-not-leak' },
    native_evidence: { message: 'must-not-leak-either' },
  }, {
    executionId: 'hexec_1', hookKey: 'notify-on-completion', eventId: 'event_1',
    metadata: { accountId: 'acct_1' },
  });
  assert.equal(projected.schema, AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA);
  assert.equal(projected.status, 'failed');
  assert.deepEqual(projected.error, { code: 'HOOK_EXECUTION_FAILED', failureClass: 'adapter', retryable: false });
  assert.deepEqual(projected.metadata.outputKeys, []);
  assert.equal(JSON.stringify(projected).includes('must-not-leak'), false);
  assert.throws(() => projectAgentHookExecutionReceipt({ schema: 'wrong' }, {
    executionId: 'hexec_2', hookKey: 'notify-on-completion', eventId: 'event_1',
  }), /hook_runtime_receipt_schema_invalid/);
});
