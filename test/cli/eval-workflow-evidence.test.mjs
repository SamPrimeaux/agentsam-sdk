import { spawnSync } from 'node:child_process';
import { compileSuperbash, hashSuperbash, superbashReceipt } from '../../packages/agentsam-rc/src/superbash.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gradeAgentEvidence, buildEvaluationWorkflowInput } from '../../src/eval/index.js';
import { runEval } from '../../src/commands/eval.js';

const fixture = Buffer.from(JSON.stringify({ id: 'external-example', records: { lookup: { count: 7 } },
  cases: [{ id: 'lookup', expected: { final_output: 'SECRET_TEST_VALUE', lookup_count: 1, pending: null } }] }));
const hash = createHash('sha256').update(fixture).digest('hex');
const evidence = (source, observed, trace_id='trace_123') => ({
  fixture_sha256: hash, source, cases: [{ id: 'lookup', trace_id, run_id: 'run_123', observed }],
});
const correct = { final_output: 'SECRET_TEST_VALUE', lookup_count: 1, pending: null };

test('external observations are independently graded; missing null is not an observed null', () => {
  const before = gradeAgentEvidence(fixture, evidence('agentsam', correct));
  const after = gradeAgentEvidence(fixture, evidence('openai', { final_output: 'SECRET_TEST_VALUE', lookup_count: 2 }));
  assert.equal(before.passed, true);
  assert.equal(after.passed, false);
  assert.equal(after.cases[0].checks[2].observed, false);
  const input = buildEvaluationWorkflowInput(fixture, before, after);
  assert.equal(input.passed, false);
  assert.deepEqual(input.changes.map(change => [change.step, change.change]), [['lookup_count','regression'],['pending','regression']]);
  assert.equal(input.candidate.cases[0].trace_id, 'trace_123');
  assert.equal(input.candidate.report_sha256.length, 64);
  assert(!JSON.stringify(input).includes('SECRET_TEST_VALUE'));
  assert.deepEqual(input.candidate.cases[0].failed_checks, ['lookup_count','pending']);
});

test('rejects drift, incomplete case sets and forged grader claims', () => {
  const source = evidence('external', correct);
  const report = gradeAgentEvidence(fixture, source);
  assert.throws(() => gradeAgentEvidence(fixture, {...source, fixture_sha256:'wrong'}), /mismatch/);
  assert.throws(() => gradeAgentEvidence(fixture, {...source, cases: []}), /case mismatch/);
  assert.throws(() => gradeAgentEvidence(fixture, {...source, cases: [...source.cases, ...source.cases]}), /case mismatch/);
  assert.throws(() => gradeAgentEvidence(fixture, evidence('openai', {...correct, extra:'unrecognized'})), /unrecognized/);
  assert.throws(() => buildEvaluationWorkflowInput(fixture, report, {...report, passed:false}), /verdict/);
  const forged = structuredClone(report);
  forged.cases[0].checks[0].expected = forged.cases[0].checks[0].actual = 'different';
  assert.throws(() => buildEvaluationWorkflowInput(fixture, forged, forged), /grading mismatch/);
});

test('CLI grades saved evidence and emits a value-free workflow input', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-eval-workflow-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = name => path.join(dir,name);
  fs.writeFileSync(file('fixture'),fixture);
  fs.writeFileSync(file('evidence'),JSON.stringify(evidence('openai',correct)));
  let output='';
  await runEval(['grade','--fixture',file('fixture'),'--evidence',file('evidence'),'--json'],{write:v=>output+=v});
  fs.writeFileSync(file('report'),output);
  output='';
  const result=await runEval(['workflow-input','--fixture',file('fixture'),'--baseline',file('report'),'--candidate',file('report'),'--json'],{write:v=>output+=v});
  assert.equal(result.passed,true);
  assert.deepEqual(JSON.parse(output),result);
  assert(!output.includes('SECRET_TEST_VALUE'));
});

test('CLI input failures use the canonical usage-error contract', async () => {
  for (const args of [['grade'], ['workflow-input'], ['compare'], ['replay', '--bad-option'], ['not-an-action']]) {
    await assert.rejects(() => runEval(args, { write: () => {} }), error => error.exitCode === 2 && error.reason === 'input_invalid' && error.envelope?.tool === 'agentsam eval');
  }
});

test('Superbash eval grades actual successful and failed Bash process receipts', { skip: process.platform === 'win32' }, async () => {
  const bytes = fs.readFileSync(new URL('../../src/eval/fixtures/superbash-receipts.json', import.meta.url));
  const { createHash } = await import('node:crypto');
  const cases = [];
  for (const [id, script] of [['success', 'printf ok'], ['nonzero', 'exit 7']]) {
    const compiled = compileSuperbash({ cwd: process.cwd(), script });
    const actual = spawnSync('/bin/sh', ['-c', compiled.command], { cwd: compiled.cwd, encoding: 'utf8' });
    const hash = await hashSuperbash(script);
    const receipt = superbashReceipt({ exit_code: actual.status, signal: actual.signal }, hash);
    const observed = { operation: receipt.operation, status: receipt.status, ok: receipt.ok,
      exit_code: receipt.exit_code, script_hash_matches: receipt.script_sha256 === createHash('sha256').update(script).digest('hex') };
    cases.push({ id, observed });
  }
  const report = gradeAgentEvidence(bytes, { source: 'agentsam', fixture_sha256: createHash('sha256').update(bytes).digest('hex'), cases });
  assert.equal(report.passed, true);
  cases[1].observed.ok = true;
  assert.equal(gradeAgentEvidence(bytes, { source: 'agentsam', fixture_sha256: createHash('sha256').update(bytes).digest('hex'), cases }).passed, false);
});
