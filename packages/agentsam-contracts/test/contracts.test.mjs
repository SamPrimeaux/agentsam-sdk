import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { projectAgentHookExecutionReceipt } from '../dist/hooks.js';
import { AGENT_TOOL_APPROVAL_RISK_PROJECTION, toAgentApprovalRiskLevel } from '../dist/tools.js';
import * as contracts from '../dist/index.js';

test('contracts package stays framework neutral', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}).sort(), ['ajv']);
  assert.equal(pkg.dependencies.ajv, '^8.17.1');
  assert.equal(pkg.peerDependencies, undefined);
});

test('operation and tool contracts are first-class package exports', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  for (const key of ['./tools', './operations', './authority', './execution', './providers', './events', './run', './hooks', './widgets']) {
    const entry = pkg.exports[key];
    assert.equal(typeof entry, 'object', `missing typed contract export: ${key}`);
    assert.match(entry.types, /^\.\/dist\/.+\.d\.ts$/);
    assert.match(entry.import, /^\.\/dist\/.+\.js$/);
  }
  for (const key of [
    './schemas/sam-operation.v1.schema.json',
    './schemas/agent-tool-definition.v1.schema.json',
    './schemas/sam-result.v1.schema.json',
    './schemas/activity.v1.schema.json',
    './schemas/run.v1.schema.json',
    './schemas/run-start.v1.schema.json',
    './schemas/run-receipt.v1.schema.json',
  ]) {
    assert.equal(typeof pkg.exports[key], 'string', `missing portable schema export: ${key}`);
    assert.ok(pkg.files.includes('schemas'), 'package must publish its source schemas');
  }
});

test('protocol operation, tool and result schemas are exact package-owned mirrors', async () => {
  const pairs = [
    ['../schemas/sam-operation.v1.schema.json', '../../../protocol/sam/operation.schema.json'],
    ['../schemas/sam-result.v1.schema.json', '../../../protocol/sam/result.schema.json'],
    ['../schemas/agent-tool-definition.v1.schema.json', '../../../protocol/tools/agent-tool-definition.v1.schema.json'],
    ['../schemas/activity.v1.schema.json', '../../../protocol/sam/activity.v1.schema.json'],
    ['../schemas/run.v1.schema.json', '../../../protocol/sam/run.v1.schema.json'],
    ['../schemas/run-start.v1.schema.json', '../../../protocol/sam/run-start.v1.schema.json'],
    ['../schemas/run-receipt.v1.schema.json', '../../../protocol/sam/run-receipt.v1.schema.json'],
  ];
  for (const [source, mirror] of pairs) {
    const canonical = JSON.parse(await readFile(new URL(source, import.meta.url), 'utf8'));
    const published = JSON.parse(await readFile(new URL(mirror, import.meta.url), 'utf8'));
    assert.deepEqual(published, canonical, `protocol mirror drift: ${mirror}`);
  }
});

test('JSON Schema enums and TypeScript/runtime vocabularies cannot drift', async () => {
  const readSchema = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
  const operation = await readSchema('../schemas/sam-operation.v1.schema.json');
  const tool = await readSchema('../schemas/agent-tool-definition.v1.schema.json');
  const result = await readSchema('../schemas/sam-result.v1.schema.json');
  const execution = operation.properties.execution.properties;

  assert.deepEqual(execution.lanes.items.enum, contracts.AGENT_OPERATION_LANES);
  assert.deepEqual(execution.model.enum, contracts.AGENT_OPERATION_MODEL_POLICIES);
  assert.deepEqual(execution.network.enum, contracts.AGENT_OPERATION_NETWORK_POLICIES);
  assert.deepEqual(execution.sideEffects.enum, contracts.AGENT_OPERATION_SIDE_EFFECTS);
  assert.deepEqual(execution.embedding.enum, contracts.AGENT_OPERATION_SPEND_POLICIES);
  assert.deepEqual(execution.provider_spend.enum, contracts.AGENT_OPERATION_SPEND_POLICIES);
  assert.deepEqual(execution.spend_control.enum, contracts.AGENT_OPERATION_SPEND_CONTROLS);
  assert.deepEqual(operation.properties.interop.properties.stdio.enum,
    ['pure', 'workspace_read', 'decision']);
  assert.equal(operation.properties.interop.additionalProperties, false);
  assert.deepEqual(operation.properties.risk.enum, contracts.AGENT_OPERATION_RISKS);
  assert.deepEqual(operation.properties.status.enum, contracts.AGENT_OPERATION_STATUSES);
  assert.deepEqual(operation.properties.idempotencyMode.enum, contracts.AGENT_OPERATION_IDEMPOTENCY_MODES);
  assert.deepEqual(operation.$defs.authorityRequirement.properties.type.enum, contracts.AGENT_AUTHORITY_TYPES);
  assert.deepEqual(result.properties.receipt.properties.execution.properties.lane.enum, contracts.AGENT_OPERATION_LANES);
  assert.deepEqual(result.properties.usage.required, ['provider_calls']);

  assert.deepEqual(tool.properties.riskLevel.enum, contracts.AGENT_TOOL_RISK_LEVELS);
  assert.deepEqual(tool.properties.sideEffectLevel.enum, contracts.AGENT_TOOL_SIDE_EFFECT_LEVELS);
  assert.deepEqual(tool.properties.idempotencyMode.enum, contracts.AGENT_TOOL_IDEMPOTENCY_MODES);
  assert.deepEqual(tool.properties.receiptMode.enum, contracts.AGENT_TOOL_RECEIPT_MODES);
  assert.deepEqual(tool.properties.handler.properties.type.enum, contracts.AGENT_TOOL_HANDLER_TYPES);
  assert.deepEqual(tool.properties.authority.items.properties.type.enum, contracts.AGENT_AUTHORITY_TYPES);
});

test('tool and operation guards reject malformed embedded JSON Schemas', () => {
  const tool = { toolKey:'sample.read', displayName:'Sample read', capabilityKey:'sample.read', inputSchema:{type:'object'}, outputSchema:{type:'object'}, riskLevel:'low', sideEffectLevel:'none', idempotencyMode:'intrinsic' };
  assert.doesNotThrow(() => contracts.assertAgentToolDefinition(tool));
  assert.throws(() => contracts.assertAgentToolDefinition({...tool, inputSchema:{type:'not-a-json-schema-type'}}), /not valid JSON Schema/);
  assert.throws(() => contracts.assertAgentToolDefinition({...tool, outputSchema:{$schema:'https://example.invalid/dialect',type:'object'}}), /unsupported JSON Schema dialect/);
  const operation = { id:'fixture.read', version:1, module:'fixture', action:'read', summary:'Read fixture', execution:{lanes:['local'],model:'never',network:'none',sideEffects:'none'}, risk:'read_only', input_schema:{type:'object'}, output_schema:{type:'object'} };
  assert.doesNotThrow(() => contracts.assertAgentOperationContract(operation));
  assert.throws(() => contracts.assertAgentOperationContract({...operation, input_schema:{type:'unknown'}}), /not valid JSON Schema/);
});

test('packaged tool guard enforces the portable AgentToolDefinition shape', () => {
  const valid = {
    toolKey:'sample.read',
    displayName:'Sample read',
    capabilityKey:'sample.read',
    inputSchema:{type:'object'},
    outputSchema:{type:'object'},
    riskLevel:'low',
    sideEffectLevel:'none',
    idempotencyMode:'intrinsic',
  };
  assert.doesNotThrow(() => contracts.assertAgentToolDefinition(valid));
  assert.throws(
    () => contracts.assertAgentToolDefinition({...valid, riskLevel:'unclassified'}),
    /invalid riskLevel/,
  );
  assert.throws(
    () => contracts.assertAgentToolDefinition({...valid, authority:[{type:'unknown'}]}),
    /invalid authority type/,
  );
  assert.throws(
    () => contracts.assertAgentToolDefinition({...valid, extraField:true}),
    /unknown definition field/,
  );
});


test('packaged operation guard enforces canonical execution policy values', () => {
  const valid = {
    id:'fixture.read',
    version:1,
    module:'fixture',
    action:'read',
    summary:'Read fixture',
    execution:{lanes:['local'],model:'never',network:'none',sideEffects:'none'},
    risk:'read_only',
    input_schema:{type:'object'},
    output_schema:{type:'object'},
  };
  assert.doesNotThrow(() => contracts.assertAgentOperationContract(valid));
  assert.throws(
    () => contracts.assertAgentOperationContract({
      ...valid, execution:{...valid.execution,network:'never'}
    }),
    /invalid execution network policy/,
  );
  assert.throws(
    () => contracts.assertAgentOperationContract({
      ...valid, execution:{...valid.execution,sideEffects:'cms_draft'}
    }),
    /invalid execution side-effect policy/,
  );
  assert.throws(
    () => contracts.assertAgentOperationContract({
      ...valid, execution:{...valid.execution,provider_spend:'possible'}
    }),
    /invalid execution provider_spend policy/,
  );
  assert.throws(
    () => contracts.assertAgentOperationContract({
      ...valid, execution:{...valid.execution,spend_control:'sometimes'}
    }),
    /invalid execution spend_control/,
  );
  assert.throws(
    () => contracts.assertAgentOperationContract({
      ...valid, execution:{...valid.execution,provider_spend:undefined,spend_control:'reserves'}
    }),
    /spend_control without a provider_spend policy/,
  );
  for (const control of contracts.AGENT_OPERATION_SPEND_CONTROLS) {
    assert.doesNotThrow(() => contracts.assertAgentOperationContract({
      ...valid, execution:{...valid.execution,provider_spend:'never',spend_control:control}
    }));
  }
});


test('portable approval risk projection maps moderate to the persisted medium vocabulary', () => {
  assert.deepEqual(AGENT_TOOL_APPROVAL_RISK_PROJECTION, { low: 'low', moderate: 'medium', high: 'high', critical: 'critical' });
  assert.equal(toAgentApprovalRiskLevel('low'), 'low');
  assert.equal(toAgentApprovalRiskLevel('moderate'), 'medium');
  assert.equal(toAgentApprovalRiskLevel('medium'), 'medium');
  assert.equal(toAgentApprovalRiskLevel('high'), 'high');
  assert.equal(toAgentApprovalRiskLevel('critical'), 'critical');
  assert.throws(() => toAgentApprovalRiskLevel('urgent'), /approval_risk_level_invalid/);
});

test('approval contract enums remain aligned with the public JSON schema', async () => {
  const schema = JSON.parse(await readFile(new URL('../schemas/approval.v1.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(contracts.AGENT_APPROVAL_RISK_LEVELS, schema.properties.riskLevel.enum);
  assert.deepEqual(contracts.AGENT_APPROVAL_TYPES, schema.properties.approvalType.enum);
  assert.deepEqual(contracts.AGENT_APPROVAL_STATUSES, schema.properties.status.enum);
  const toolSchema = JSON.parse(await readFile(new URL('../schemas/agent-tool-definition.v1.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(toolSchema.properties.riskLevel.enum, ['low', 'moderate', 'high', 'critical']);
});

test('hook runtime package re-exports the canonical callback receipt schema from contracts', async () => {
  const source = await readFile(new URL('../../agentsam-hooks/src/contracts.js', import.meta.url), 'utf8');
  const hooks = await readFile(new URL('../src/hooks.ts', import.meta.url), 'utf8');
  assert.match(source, /AGENT_HOOK_RUNTIME_RECEIPT_SCHEMA/);
  assert.match(source, /HOOK_RECEIPT_SCHEMA\s*=\s*AGENT_HOOK_RUNTIME_RECEIPT_SCHEMA/);
  assert.match(hooks, /AGENT_HOOK_RUNTIME_RECEIPT_SCHEMA\s*=\s*'agentsam\.hook\.receipt\.v1'/);
  assert.match(hooks, /callbackReceipt\.schema !== 'agentsam\.hook\.receipt\.v1'/);
});

test('callback receipts project into portable hook execution receipts without values or native error messages', () => {
  const receipt = projectAgentHookExecutionReceipt({
    schema: 'agentsam.hook.receipt.v1', hook_id: 'hook-1', hook: 'platform_event',
    status: 'failed', started_at: 100, completed_at: 125, duration_ms: 25,
    input_keys: ['eventType'], output_keys: [],
    error: { error_code: 'HOOK_EXECUTION_FAILED', failure_class: 'adapter', retryable: false, message: 'private detail' },
  }, {
    executionId: 'hexec-1', hookKey: 'deploy-failed', eventId: 'event-1',
    metadata: { accountId: 'acct-1' },
  });
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.startedAt, 100);
  assert.equal(receipt.durationMs, 25);
  assert.deepEqual(receipt.error, { code: 'HOOK_EXECUTION_FAILED', failureClass: 'adapter', retryable: false });
  assert.equal(JSON.stringify(receipt).includes('private detail'), false);
  assert.deepEqual(receipt.metadata.outputKeys, []);
  assert.throws(() => projectAgentHookExecutionReceipt({ ...receipt, schema: 'wrong' }, {
    executionId: 'hexec-2', hookKey: 'deploy-failed', eventId: 'event-1',
  }), /hook_runtime_receipt_schema_invalid/);
});
