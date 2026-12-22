#!/usr/bin/env node
// Lane 8: shared operation-contract conformance across lanes.
// Validates that every lane speaks the same envelopes:
//   - protocol/sam/operation.schema.json (operation contracts)
//   - protocol/sam/result.schema.json (operation results, all lanes)
//   - protocol/errors/error-envelope.schema.json (failure envelope)
// plus a static check that the SAM execution paths delegate to the single
// canonical result builder (src/sam/result.js) instead of hand-rolled envelopes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { buildSamResult } from '../src/sam/result.js';
import { createErrorEnvelope } from '../packages/agentsam-errors/src/envelope.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });

function compile(rel) {
  const schema = readJson(rel);
  return ajv.compile(schema);
}

function mustValidate(validate, value, label) {
  const ok = validate(value);
  assert.ok(ok, `${label} failed schema: ${JSON.stringify(validate.errors, null, 2).slice(0, 2000)}`);
}

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message.split('\n')[0]}`);
    process.exitCode = 1;
  }
}

// 1. Shared operation contracts: every seed operation validates.
const operationSchema = compile('protocol/sam/operation.schema.json');
const seed = readJson('protocol/sam/registry.seed.json');
check(`seed operations validate (${seed.operations.length} ops)`, () => {
  assert.ok(Array.isArray(seed.operations) && seed.operations.length > 0, 'seed registry must not be empty');
  for (const op of seed.operations) {
    mustValidate(operationSchema, { id: op.id, version: 1, ...op }, `operation ${op.id}`);
  }
});

// 2. One result envelope for every lane.
const resultSchema = compile('protocol/sam/result.schema.json');
const lanes = ['local', 'remote', 'sandbox', 'platform', 'mcp'];
check('result envelope ok+failed x all lanes', () => {
  for (const lane of lanes) {
    const okResult = buildSamResult({
      operation: 'lane8.probe', module: 'lane8', ok: true,
      data: { lane }, startedAt: new Date().toISOString(), lane,
    });
    assert.equal(okResult.schema, 'agentsam.result.v1');
    mustValidate(resultSchema, okResult, `result ok lane=${lane}`);
    const failResult = buildSamResult({
      operation: 'lane8.probe', module: 'lane8', ok: false, data: null,
      startedAt: new Date().toISOString(), lane,
      error: { code: 'INTERNAL', message: 'probe' },
    });
    assert.equal(failResult.ok, false);
    mustValidate(resultSchema, failResult, `result failed lane=${lane}`);
  }
});

// 3. One failure envelope shared by every lane.
const errorSchema = compile('protocol/errors/error-envelope.schema.json');
check('error envelope validates', () => {
  const envelope = createErrorEnvelope({
    reason: 'unknown', domain: 'runtime', stage: 'execute',
    message: 'lane8 conformance probe',
  });
  assert.equal(envelope.ok, false);
  assert.equal(envelope.schema_version, 2);
  mustValidate(errorSchema, envelope, 'error envelope');
});

// 4. Execution paths delegate to the canonical builder (no divergent envelopes).
check('execution paths delegate to buildSamResult', () => {
  for (const rel of ['src/sam/os.js', 'src/sam/client.js']) {
    const source = readFileSync(join(root, rel), 'utf8');
    assert.match(source, /from '.\/result\.js'/, `${rel} must import the canonical result builder`);
    assert.match(source, /buildSamResult\(/, `${rel} must call buildSamResult`);
  }
});

// 5. Lane vocabulary agrees between JSON schema and contracts source.
check('lane vocabulary matches contracts source', () => {
  const lanesInSchema = readJson('protocol/sam/operation.schema.json')
    .properties.execution.properties.lanes.items.enum;
  const source = readFileSync(join(root, 'packages/agentsam-contracts/src/operations.ts'), 'utf8');
  for (const lane of lanesInSchema) {
    assert.ok(source.includes(`'${lane}'`), `contracts source missing lane ${lane}`);
  }
  assert.deepEqual([...lanesInSchema].sort(), [...lanes].sort());
});

for (const line of results) console.log(line);
if (process.exitCode) {
  console.error('verify-operation-conformance FAILED');
} else {
  console.log(`verify-operation-conformance OK (${results.length} checks)`);
}
