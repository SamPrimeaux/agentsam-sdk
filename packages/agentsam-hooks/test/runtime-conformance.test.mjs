import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createHookRuntime } from '../src/index.js';
const cases = JSON.parse(fs.readFileSync(new URL('../bindings/rust/tests/fixtures/runtime-conformance.json', import.meta.url)));
for (const row of cases) test('portable runtime: ' + row.id, async () => {
  const runtime = createHookRuntime({ hooks: { [row.event]: { id: row.id, handler: () => {
    if (row.error) throw new Error(row.error);
    return row.output;
  } } } });
  const result = await runtime.dispatch(row.event, row.input, row.invocation);
  const receipt = result.receipts[0];
  const actual = { output: result.output, status: receipt.status, invocation: receipt.invocation };
  if (Object.hasOwn(row.expected, 'side_effect_state')) actual.side_effect_state = receipt.error?.side_effect_state;
  assert.deepEqual(actual, row.expected);
});
