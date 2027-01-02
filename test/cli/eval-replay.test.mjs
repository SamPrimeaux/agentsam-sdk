import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runEval } from '../../src/commands/eval.js';
import { compareAgentReplay } from '../../src/eval/index.js';

test('fixed replay fixture grades final output, continuation, approval and hook steps', async () => {
  let output = '';
  const result = await runEval(['replay', '--json'], { write: text => { output += text; } });
  assert.equal(result.passed, true, JSON.stringify(result.cases.filter(row => !row.passed)));
  assert.equal(result.cases.length, 7);
  assert.deepEqual(JSON.parse(output), result);
  const filtered = await runEval(['replay', '--case', 'zero-retry'], { write() {} });
  assert.deepEqual(filtered.cases.map(row => row.id), ['zero-retry']);
  await assert.rejects(runEval(['replay', '--case', 'missing'], { write() {} }), /unknown replay case/);
});

test('comparison identifies exact regression and refuses changed fixtures or grading', async t => {
  const baseline = await runEval(['replay', '--case', 'zero-retry'], { write() {} });
  const candidate = structuredClone(baseline);
  candidate.passed = false;
  candidate.cases[0].passed = false;
  candidate.cases[0].checks[0].passed = false;
  candidate.cases[0].checks[0].actual = 4;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-eval-compare-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const before = path.join(directory, 'before.json'), after = path.join(directory, 'after.json');
  fs.writeFileSync(before, JSON.stringify(baseline)); fs.writeFileSync(after, JSON.stringify(candidate));
  const comparison = await runEval(['compare', '--baseline', before, '--candidate', after], { write() {} });
  assert.equal(comparison.passed, false);
  assert.deepEqual(comparison.changes, [{ case: 'zero-retry', step: 'attempts', before: 1, after: 4, change: 'regression' }]);
  assert.throws(() => compareAgentReplay(baseline, { ...candidate, fixture_sha256: 'different' }), /fixture mismatch/);
  candidate.cases[0].checks[0].expected = 4;
  candidate.cases[0].checks[0].passed = true;
  candidate.cases[0].passed = true;
  candidate.passed = true;
  assert.throws(() => compareAgentReplay(baseline, candidate), /grading mismatch/);
});
