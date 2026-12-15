import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as contracts from '../dist/index.js';

const readJson = async url => JSON.parse(await readFile(url, 'utf8'));

test('contracts own both domain hooks and lifecycle runtime hook vocabulary', async () => {
  const pkg = await readJson(new URL('../package.json', import.meta.url));
  for (const schema of [
    'agent-hook-definition.v1.schema.json',
    'agent-hook-execution-receipt.v1.schema.json',
    'orchestration-event.v1.schema.json',
    'agentsam.hook.v1.schema.json',
    'agentsam.hook.output.v1.schema.json',
    'agentsam.hook.receipt.v1.schema.json',
    'agentsam.hooks.config.v1.schema.json',
  ]) {
    assert.equal(pkg.exports[`./schemas/${schema}`], `./schemas/${schema}`);
  }
  assert.equal(contracts.AGENT_HOOK_RUNTIME_PROTOCOL_SCHEMA, 'agentsam.hook.v1');
  assert.equal(contracts.AGENT_HOOK_RUNTIME_CONFIG_SCHEMA, 'agentsam.hooks.config.v1');
  assert.equal(contracts.AGENT_HOOK_RUNTIME_RECEIPT_SCHEMA, 'agentsam.hook.receipt.v1');

  const envelope = await readJson(new URL('../schemas/agentsam.hook.v1.schema.json', import.meta.url));
  const output = await readJson(new URL('../schemas/agentsam.hook.output.v1.schema.json', import.meta.url));
  const runtimeReceipt = await readJson(new URL('../schemas/agentsam.hook.receipt.v1.schema.json', import.meta.url));
  const definition = await readJson(new URL('../schemas/agent-hook-definition.v1.schema.json', import.meta.url));
  const executionReceipt = await readJson(new URL('../schemas/agent-hook-execution-receipt.v1.schema.json', import.meta.url));
  const orchestration = await readJson(new URL('../schemas/orchestration-event.v1.schema.json', import.meta.url));

  assert.deepEqual(envelope.properties.hook.enum, contracts.AGENT_HOOK_RUNTIME_EVENTS);
  assert.deepEqual(output.properties.permission_decision.enum, contracts.AGENT_HOOK_RUNTIME_PERMISSION_DECISIONS);
  assert.deepEqual(output.properties.error_handling.enum, contracts.AGENT_HOOK_RUNTIME_ERROR_HANDLING_DECISIONS);
  assert.deepEqual(runtimeReceipt.properties.status.enum, ['completed', 'failed']);
  assert.deepEqual(definition.properties.actions.items.properties.type.enum, ['tool', 'workflow', 'event']);
  assert.deepEqual(executionReceipt.properties.status.enum, ['queued', 'running', 'completed', 'failed', 'cancelled']);
  assert.deepEqual(orchestration.properties.source.properties.kind.enum, ['webhook', 'tool', 'workflow', 'provider', 'system', 'user']);
});

test('package-owned hook and orchestration schemas exactly mirror public protocol schemas', async () => {
  const pairs = [
    ['../schemas/agentsam.hook.v1.schema.json', '../../../protocol/hooks/agentsam.hook.v1.schema.json'],
    ['../schemas/agentsam.hook.output.v1.schema.json', '../../../protocol/hooks/agentsam.hook.output.v1.schema.json'],
    ['../schemas/agentsam.hook.receipt.v1.schema.json', '../../../protocol/hooks/agentsam.hook.receipt.v1.schema.json'],
    ['../schemas/agentsam.hooks.config.v1.schema.json', '../../../protocol/hooks/agentsam.hooks.config.v1.schema.json'],
    ['../schemas/agent-hook-definition.v1.schema.json', '../../../protocol/sam/agent-hook-definition.v1.schema.json'],
    ['../schemas/agent-hook-execution-receipt.v1.schema.json', '../../../protocol/sam/agent-hook-execution-receipt.v1.schema.json'],
    ['../schemas/orchestration-event.v1.schema.json', '../../../protocol/sam/orchestration-event.v1.schema.json'],
  ];
  for (const [canonicalPath, mirrorPath] of pairs) {
    const canonical = await readJson(new URL(canonicalPath, import.meta.url));
    const mirror = await readJson(new URL(mirrorPath, import.meta.url));
    assert.deepEqual(mirror, canonical, `protocol mirror drift: ${mirrorPath}`);
  }
});
