import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runAgentSamTurn, capabilityFunctionName } from '../agent/responses-runner.js';
import { createHookRuntime, createHookedCapabilityAdapter, createHookedProviderAdapter, runWithSubagentHooks } from '../../packages/agentsam-hooks/src/index.js';

const fixtureUrl = new URL('./fixtures/agent-replay.json', import.meta.url);
const descriptor = name => ({ name, description: name, input_schema: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'], additionalProperties: false } });
const modelRecord = { model_key: 'openai:fixture', provider: 'openai', provider_model_id: 'fixture', availability: 'available', availability_source: 'provider_api', context_window: null, reasoning_efforts: ['auto'], service_tiers: ['default'], capabilities: { responses: true } };
const response = (id, text, calls = []) => ({ response_id: id, output_text: text, tool_calls: calls, provider_state: { previous_response_id: id }, actual_service_tier: 'default', usage_snapshot: { current_context: { input_tokens: 10 }, cumulative: { input_tokens: 10, output_tokens: 1 } }, cost: null });

async function exercise(fixture, row, cwd) {
  if (row.scenario === 'lookup') {
    const observed = { lookup_calls: 0 };
    const hooks = Object.fromEntries(['pre_model_use','pre_tool_use','post_tool_use','post_model_use','agent_stop'].map(event => [event, { id: event, handler: () => null }]));
    const provider = {
      provider: 'openai',
      async create(params) {
        if (params.previousResponseId) { observed.next_turn_response_id = params.previousResponseId; return response('resp_next', 'Continued.'); }
        return response('resp_lookup', '', [{ call_id: 'call_inventory', name: capabilityFunctionName('inventory.lookup'), arguments: JSON.stringify({ sku: fixture.records.lookup.sku }) }]);
      },
      async continueWithToolOutputs(params) {
        observed.previous_response_id = params.previousResponseId;
        observed.call_id = params.toolOutputs[0].call_id;
        observed.lookup_result = JSON.parse(params.toolOutputs[0].output);
        return response('resp_final', observed.lookup_result.sku + ' has ' + observed.lookup_result.available_units + ' available units.');
      },
    };
    const capabilityAdapter = { toolDescriptors: () => [descriptor('inventory.lookup')], async invoke(name, input) {
      if (name !== 'inventory.lookup' || input.sku !== fixture.records.lookup.sku) throw new Error('unexpected fixture lookup');
      observed.lookup_calls++;
      return structuredClone(fixture.records.lookup);
    } };
    const opts = { provider, capabilityAdapter, cwd, prompt: row.prompt, modelRecord, model: modelRecord.model_key, instructions: 'Fixture evaluation', hooks };
    const result = await runAgentSamTurn(opts);
    observed.final_output = result.output_text;
    observed.response_id = result.continuation.previous_response_id;
    observed.hook_events = result.hook_receipts.map(receipt => receipt.hook);
    await runAgentSamTurn({ ...opts, prompt: 'Continue', previousProviderState: result.provider_state });
    return observed;
  }
  if (row.scenario === 'pending') {
    let attempts = 0, model_continuations = 0;
    const pending = Object.assign(new Error('approval required'), { approval: { status: 'pending', capability_id: 'inventory.update' } });
    const provider = { provider: 'openai', async create() {
      return response('resp_pending', '', [{ call_id: 'call_update', name: capabilityFunctionName('inventory.update'), arguments: '{"sku":"AS-001"}' }]);
    }, async continueWithToolOutputs() { model_continuations++; return response('resp_unexpected', 'Unexpected continuation'); } };
    const capabilityAdapter = { toolDescriptors: () => [descriptor('inventory.update')], async invoke() { attempts++; throw pending; } };
    let status = 'completed', approval_target = null;
    try { await runAgentSamTurn({ provider, capabilityAdapter, cwd, prompt: row.prompt, modelRecord, model: modelRecord.model_key, instructions: 'Fixture evaluation', hooks: { error_occurred: () => ({ error_handling: 'retry', retry_count: 3 }) } }); }
    catch (error) { status = error.approval?.status || 'failed'; approval_target = error.approval?.capability_id || null; }
    return { status, attempts, model_continuations, approval_target };
  }
  if (row.scenario === 'retry') {
    let attempts = 0;
    const adapter = createHookedCapabilityAdapter({ toolDescriptors: () => [descriptor('inventory.lookup')], async invoke() { attempts++; throw Object.assign(new Error('fixture failure'), { recoverable: row.recoverable }); } },
      { hooks: { error_occurred: () => ({ error_handling: 'retry', retry_count: row.retry_count }) } });
    let status = 'completed';
    try { await adapter.invoke('inventory.lookup', { sku: fixture.records.lookup.sku }); } catch { status = 'failed'; }
    return { attempts, status };
  }
  if (row.scenario === 'subagent') {
    let runs = 0;
    const stop_statuses = [];
    let status = 'completed';
    try { await runWithSubagentHooks({ agentId: 'reviewer', task: 'Review inventory', hooks: { subagent_stop: { id: 'observer', failure_mode: 'error', handler: ({ input }) => { stop_statuses.push(input.status); throw new Error('fixture observer failed'); } } }, run: async () => { runs++; return 'reviewed'; } }); }
    catch { status = 'failed'; }
    return { runs, stop_statuses, status };
  }
  if (row.scenario === 'provider') {
    let protected_field_injected = false;
    const provider = createHookedProviderAdapter({ provider: 'fixture', async create(params) { protected_field_injected = Object.hasOwn(params, 'provider'); return { output_text: 'lookup completed' }; }, async continueWithToolOutputs() { throw new Error('unused'); } }, { hooks: { pre_model_use: ({ input }) => ({ modified_request: { ...input.request, provider: 'untrusted' } }) } });
    return { final_output: (await provider.create({})).output_text, protected_field_injected };
  }
  throw new Error('unknown replay scenario: ' + row.scenario);
}

export async function evaluateAgentReplay({ caseId } = {}) {
  const bytes = fs.readFileSync(fixtureUrl);
  const fixture = JSON.parse(bytes);
  const rows = fixture.cases.filter(row => !caseId || row.id === caseId);
  if (!rows.length) throw new Error('unknown replay case: ' + caseId);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-replay-'));
  const sdkRoot = fileURLToPath(new URL('../../', import.meta.url));
  let source_sha = null, source_dirty = null;
  if (fs.existsSync(path.join(sdkRoot, '.git'))) {
    try {
      const git = args => execFileSync('git', args, { cwd: sdkRoot, encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim();
      source_sha = git(['rev-parse', 'HEAD']);
      source_dirty = Boolean(git(['status', '--porcelain']));
    } catch {}
  }
  try {
    const cases = [];
    for (const row of rows) {
      let actual;
      try { actual = await exercise(fixture, row, cwd); }
      catch (error) { actual = { evaluation_error: error.code || error.name || 'Error' }; }
      const checks = gradeReplayChecks(row.expected, actual);
      cases.push({ id: row.id, passed: checks.every(check => check.passed), checks });
    }
    return { suite: fixture.id, fixture_sha256: createHash('sha256').update(bytes).digest('hex'), source_sha, source_dirty, mode: 'offline-scripted-provider', passed: cases.every(row => row.passed), cases };
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
}

export function gradeReplayChecks(expectedValues, actualValues) {
  return Object.entries(expectedValues).map(([step, expected]) => {
    const observed = Object.hasOwn(actualValues, step);
    return { step, expected, actual: observed ? actualValues[step] : null,
      ...(observed ? {} : { observed: false }),
      passed: observed && isDeepStrictEqual(actualValues[step], expected) };
  });
}

export function validateReplayReport(report) {
  if (!report || typeof report.suite !== 'string' || typeof report.fixture_sha256 !== 'string' || !Array.isArray(report.cases) || !report.cases.length) throw new Error('invalid replay report');
  const caseIds = new Set();
  for (const row of report.cases) {
    if (typeof row.id !== 'string' || caseIds.has(row.id) || !Array.isArray(row.checks) || !row.checks.length) throw new Error('invalid replay case');
    caseIds.add(row.id);
    const steps = new Set();
    for (const check of row.checks) {
      if (typeof check.step !== 'string' || steps.has(check.step) || !Object.hasOwn(check, 'expected') || !Object.hasOwn(check, 'actual') || (check.observed !== undefined && check.observed !== false) || (check.observed === false && check.actual !== null) || check.passed !== (check.observed !== false && isDeepStrictEqual(check.actual, check.expected))) throw new Error('invalid replay check: ' + row.id);
      steps.add(check.step);
    }
    if (row.passed !== row.checks.every(check => check.passed)) throw new Error('invalid replay case verdict: ' + row.id);
  }
  if (report.passed !== report.cases.every(row => row.passed)) throw new Error('invalid replay report verdict');
}

export function compareAgentReplay(baseline, candidate) {
  validateReplayReport(baseline);
  validateReplayReport(candidate);
  if (baseline.suite !== candidate.suite || baseline.fixture_sha256 !== candidate.fixture_sha256) throw new Error('replay fixture mismatch');
  if (!isDeepStrictEqual(baseline.cases.map(row => row.id), candidate.cases.map(row => row.id))) throw new Error('replay case mismatch');
  const changes = [];
  for (const [index, row] of candidate.cases.entries()) {
    const previous = baseline.cases[index];
    if (!isDeepStrictEqual(previous.checks.map(check => [check.step, check.expected]), row.checks.map(check => [check.step, check.expected]))) throw new Error('replay grading mismatch: ' + row.id);
    for (const [stepIndex, check] of row.checks.entries()) {
      const before = previous.checks[stepIndex];
      if (before.passed !== check.passed || before.observed !== check.observed || !isDeepStrictEqual(before.actual, check.actual)) changes.push({ case: row.id, step: check.step, before: before.actual, after: check.actual, change: before.passed && !check.passed ? 'regression' : !before.passed && check.passed ? 'fixed' : 'changed' });
    }
  }
  return { suite: candidate.suite, fixture_sha256: candidate.fixture_sha256, passed: candidate.passed && !changes.some(row => row.change === 'regression'), changes };
}
