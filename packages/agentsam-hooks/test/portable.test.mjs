import assert from 'node:assert/strict';
import test from 'node:test';
import { createHookRuntime } from '../src/runtime.js';
import { registerAgentHookDefinition, toAgentHookExecutionReceipt } from '../src/portable.js';
import { AGENT_HOOK_DEFINITION_SCHEMA } from '@inneranimalmedia/agentsam-contracts/hooks';

const definition = {
  schema: AGENT_HOOK_DEFINITION_SCHEMA,
  hookKey: 'notify-on-completion',
  eventKeys: ['workflow.completed'],
  enabled: true,
  priority: 15,
  timeoutMs: 10000,
  failureMode: 'open',
  filter: { payload: { environment: 'production' } },
  actions: [{ actionId: 'send-notification', type: 'event', target: 'notification.send', input: { template: 'done' } }],
};

test('portable hook definitions are registered through the lifecycle runtime and host action adapter', async () => {
  const calls = [];
  const runtime = createHookRuntime({ clock: () => 100 });
  registerAgentHookDefinition(runtime, definition, async ({ definition: current, eventKey, envelope }) => {
    calls.push({ hookKey: current.hookKey, eventKey, payload: envelope.input.payload });
    return { metadata: { action_execution_ids: ['action_1'] } };
  }, { runtimeEvent: 'platform_event', id: 'db_hook_1' });

  const skipped = await runtime.dispatch('platform_event', {
    eventType: 'workflow.completed', payload: { environment: 'development' },
  });
  assert.equal(skipped.receipts.length, 0);

  const dispatched = await runtime.dispatch('platform_event', {
    eventType: 'workflow.completed', payload: { environment: 'production' }, eventId: 'event_1',
  });
  assert.equal(dispatched.receipts.length, 1);
  assert.equal(dispatched.receipts[0].status, 'completed');
  assert.deepEqual(calls, [{ hookKey: definition.hookKey, eventKey: 'workflow.completed', payload: { environment: 'production' } }]);

  const receipt = toAgentHookExecutionReceipt(definition, dispatched.receipts[0], {
    executionId: 'hexec_1', eventId: 'event_1', actionExecutionIds: ['action_1'], metadata: { accountId: 'acct_1' },
  });
  assert.equal(receipt.schema, 'agentsam.hook-execution-receipt.v1');
  assert.equal(receipt.hookKey, definition.hookKey);
  assert.equal(receipt.status, 'completed');
  assert.deepEqual(receipt.actionExecutionIds, ['action_1']);
});

test('portable registration rejects definitions that do not satisfy contracts', () => {
  const runtime = createHookRuntime();
  assert.throws(() => registerAgentHookDefinition(runtime, { ...definition, schema: 'wrong' }, () => ({})), /schema is invalid/);
});
