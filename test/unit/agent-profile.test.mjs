import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveAgentProfile, agentProfileReceipt } from '../../src/agent/profile.js';
import { runAgentSamTurn, capabilityFunctionName } from '../../src/agent/responses-runner.js';
import { buildInstructionReport, runContext } from '../../src/commands/context.js';

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-profile-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, '.git'));
  fs.mkdirSync(path.join(cwd, '.agentsam'));
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"name":"profile-fixture"}');
  fs.writeFileSync(path.join(cwd, 'AGENTSAM.md'), 'REPOSITORY_INVARIANT_MARKER');
  fs.writeFileSync(path.join(cwd, '.agentsamrules'), 'PROJECT_RULE_MARKER');
  fs.writeFileSync(path.join(cwd, '.agentsam/config.json'), JSON.stringify({
    instructions: { autoload: true, profile: 'evidence', profiles: {
      brief: { context: 'conversation', tools: 'none', instructions: 'USER_GUIDANCE_MARKER' },
      evidence: { context: 'project', tools: 'discover', instructions: 'EVIDENCE_GUIDANCE_MARKER' },
      invalid: { tools: 'discover', allowedTools: ['*'] },
    } },
  }));
  return cwd;
}

function harness(t, opts = {}) {
  const cwd = fixture(t);
  const requests = [];
  const prepared = [];
  const invoked = [];
  let catalogReads = 0;
  const modelRecord = {
    model_key: 'openai:test-profile', provider: 'openai', provider_model_id: 'test-profile',
    context_window: opts.unknown ? null : 1000000,
    reasoning_efforts: ['auto'], service_tiers: ['default'], capabilities: { responses: true },
  };
  const record = {
    async create(request) {
      requests.push(request);
      return {
        response_id: 'resp_test', output_text: 'done', tool_calls: opts.calls || [],
        usage_snapshot: { current_context: { input_tokens: 200, window_tokens: 1000000 },
          cumulative: { input_tokens: 200, output_tokens: 10, cached_input_tokens: 0, reasoning_tokens: 0 },
          estimate_kind: 'provider', provider_authoritative: true },
        actual_service_tier: 'default',
      };
    },
    async continueWithToolOutputs() { throw new Error('unexpected continuation'); },
  };
  const adapter = {
    toolDescriptors() {
      catalogReads++;
      const schema = { type: 'object', properties: {}, additionalProperties: false, required: [] };
      return [
        { name: 'capability.search', description: 'Discover capabilities', input_schema: schema },
        { name: 'workspace.list', description: 'List repository files', input_schema: schema },
        { name: 'example.read', description: 'Read evidence', input_schema: schema },
      ];
    },
    async invoke(...args) { invoked.push(args); return {}; },
  };
  return { cwd, requests, prepared, invoked, reads: () => catalogReads,
    run: extra => runAgentSamTurn({
      cwd, provider: record, capabilityAdapter: adapter, modelRecord, model: modelRecord.model_key,
      globalFilename: null, prompt: 'Explain this unfamiliar concept',
      onPreparedTurn: value => prepared.push(value), ...extra,
    }),
  };
}

test('profile selection precedence, repository boundary and metadata-only preview', t => {
  const cwd = fixture(t);
  const nested = path.join(cwd, 'nested');
  fs.mkdirSync(nested);
  assert.equal(resolveAgentProfile(nested).id, 'evidence');
  assert.equal(resolveAgentProfile(nested, 'brief').context, 'conversation');
  assert.equal(resolveAgentProfile(nested, null).source, 'default');
  assert.equal(resolveAgentProfile(nested, { tools: 'none' }).source, 'caller');
  const report = buildInstructionReport({ cwd, globalFilename: null, agentProfile: 'brief' });
  assert.equal(report.agent_profile.id, 'brief');
  assert.ok(report.agent_profile.instruction_hash.startsWith('sha256:'));
  assert.ok(!JSON.stringify(report).includes('USER_GUIDANCE_MARKER'));
  assert.throws(() => resolveAgentProfile(cwd, 'missing'), { code: 'AGENTSAM_INVALID_AGENT_PROFILE' });
  assert.throws(() => resolveAgentProfile(cwd, 'invalid'), { code: 'AGENTSAM_INVALID_AGENT_PROFILE' });
  assert.throws(() => resolveAgentProfile(cwd, { tools: null }), { code: 'AGENTSAM_INVALID_AGENT_PROFILE' });
  assert.throws(() => resolveAgentProfile(cwd, { permissions: 'all' }), { code: 'AGENTSAM_INVALID_AGENT_PROFILE' });
  fs.mkdirSync(path.join(nested, '.git'));
  assert.equal(resolveAgentProfile(nested).id, null);
  assert.throws(() => resolveAgentProfile(nested, 'brief'), /unknown_profile/);
});

for (const unknown of [false, true]) {
  test('explicit conversation profile preserves selected evidence and provider continuity, no repository/card or tool discovery; unknown window=' + unknown, async t => {
    const h = harness(t, { unknown });
    const result = await h.run({
      agentProfile: 'brief', previousResponseId: 'resp_prior',
      contextItems: [{ kind: 'memory', ref: 'memory://selected', content: 'SELECTED_EVIDENCE_MARKER' }],
    });
    const request = h.requests[0];
    assert.match(request.instructions, /USER_GUIDANCE_MARKER/);
    assert.match(request.instructions, /SELECTED_EVIDENCE_MARKER/);
    assert.doesNotMatch(request.instructions, /Project Card|REPOSITORY_INVARIANT_MARKER|PROJECT_RULE_MARKER|You are AgentSam/);
    assert.equal(request.previousResponseId, 'resp_prior');
    assert.deepEqual(request.tools, []);
    assert.equal(h.reads(), 0);
    assert.equal(result.agent_profile.effective_context, 'conversation');
    assert.equal(result.agent_profile.effective_tools, 'none');
    assert.equal(h.prepared[0].agent_profile.instruction_hash, result.agent_profile.instruction_hash);
    assert.ok(!JSON.stringify(result.agent_profile).includes('USER_GUIDANCE_MARKER'));
  });
}

test('project default overrides conservative question heuristic, retains rules and independent model selection', async t => {
  const h = harness(t);
  const result = await h.run({ prompt: 'What is cache coherence?' });
  const req = h.requests[0];
  assert.match(req.instructions, /Project Card: profile-fixture/);
  assert.match(req.instructions, /REPOSITORY_INVARIANT_MARKER/);
  assert.match(req.instructions, /PROJECT_RULE_MARKER/);
  assert.match(req.instructions, /EVIDENCE_GUIDANCE_MARKER/);
  assert.ok(req.tools.length > 0);
  assert.equal(req.model, 'test-profile');
  assert.equal(result.agent_profile.id, 'evidence');
  assert.equal(result.agent_profile.effective_tools, 'discover');
  assert.equal(result.agent_profile.effective_context, 'project');
});

test('caller profile overrides project preset; explicit host instructions are not replaced', async t => {
  const h = harness(t);
  await h.run({ instructions: 'HOST_INSTRUCTIONS', agentProfile: {
    context: 'conversation', tools: 'none', instructions: 'DO_NOT_REPLACE_HOST',
  } });
  assert.equal(h.requests[0].instructions, 'HOST_INSTRUCTIONS');
  assert.equal(h.prepared[0].agent_profile.profile_instructions_included, false);
  assert.equal(h.prepared[0].agent_profile.effective_context, 'explicit_instructions');
  assert.equal(h.reads(), 0);
});

test('tool-free profile rejects a provider tool name from earlier turns before discovery or invocation', async t => {
  const h = harness(t, { calls: [{ name: capabilityFunctionName('example.read'), call_id: 'call_old', arguments: '{}' }] });
  await assert.rejects(h.run({ agentProfile: 'brief', previousResponseId: 'resp_prior' }), /tool_call_disabled_by_profile/);
  assert.equal(h.reads(), 0);
  assert.deepEqual(h.invoked, []);
});

test('conversation with discovery has no project card but retains opt-in rules and still requires existing approval', async t => {
  const h = harness(t, { calls: [{ name: capabilityFunctionName('example.read'), call_id: 'call_tool', arguments: '{}' }] });
  await assert.rejects(h.run({
    agentProfile: { context: 'conversation', tools: 'discover' },
    beforeTool: () => false,
  }), /tool_execution_not_approved/);
  assert.doesNotMatch(h.requests[0].instructions, /Project Card/);
  assert.match(h.requests[0].instructions, /REPOSITORY_INVARIANT_MARKER/);
  assert.ok(h.reads() > 0);
  assert.deepEqual(h.invoked, []);
});

test('unknown profile fails before model call, explicit null restores automatic routing', async t => {
  const h = harness(t);
  await assert.rejects(h.run({ agentProfile: 'missing' }), { code: 'AGENTSAM_INVALID_AGENT_PROFILE' });
  assert.equal(h.requests.length, 0);
  const result = await h.run({ agentProfile: null, prompt: 'What is cache coherence?' });
  assert.equal(h.requests[0].instructions, '');
  assert.deepEqual(h.requests[0].tools, []);
  assert.equal(result.agent_profile.source, 'default');
  assert.equal(h.reads(), 0);
});

test('automatic conversation preserves supplied evidence without project discovery', async t => {
  const h = harness(t);
  await h.run({ agentProfile: null, prompt: 'What is cache coherence?', contextItems: [
    { kind: 'memory', ref: 'hook://user-prompt/context', content: 'SELECTED_HOOK_CONTEXT' },
  ] });
  assert.match(h.requests[0].instructions, /SELECTED_HOOK_CONTEXT/);
  assert.doesNotMatch(h.requests[0].instructions, /Project Card|REPOSITORY_INVARIANT_MARKER/);
  assert.equal(h.reads(), 0);
});

test('conversation discovery does not force headless coding bootstrap', async t => {
  const h = harness(t);
  await h.run({ agentProfile: { context: 'conversation', tools: 'discover' }, headlessCoding: true, prompt: 'Explain cache coherence' });
  assert.ok(h.requests[0].tools.some(tool => tool.name === capabilityFunctionName('capability.search')));
  assert.ok(!h.requests[0].tools.some(tool => tool.name === capabilityFunctionName('workspace.list')));
});

test('context rejects malformed options with actionable canonical usage diagnostics', async () => {
  for (const args of [['--agent-profile'], ['--agent-profile', 'brief'], ['--unknown'], ['--cwd', '--json'], ['--remote']]) {
    await assert.rejects(runContext(args), error => {
      assert.equal(error.exitCode, 2);
      assert.equal(error.envelope.reason, 'input_invalid');
      assert.equal(error.cliContext.command, 'agentsam context');
      assert.equal(error.cliHints.next, 'Run the command with --help.');
      return true;
    });
  }
});
