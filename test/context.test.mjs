import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_RESULT_POLICY,
  assessContextUsage,
  compileAgentInstructions,
  createContextBudget,
  normalizeResultPolicy,
  resolveContext,
  resolveProjectContext,
} from '../src/context/index.js';

test('default result policy is bounded and callers may request less', () => {
  assert.deepEqual(DEFAULT_RESULT_POLICY, { max_items: 8, max_chars: 24_000, detail: 'excerpt' });
  assert.deepEqual(normalizeResultPolicy({ max_items: 3, max_chars: 8_000, detail: 'card' }), { max_items: 3, max_chars: 8_000, detail: 'card' });
  assert.throws(() => normalizeResultPolicy({ max_items: 9 }), /higher_detail_required:max_items/);
  assert.throws(() => normalizeResultPolicy({ max_chars: 24_001 }), /higher_detail_required:max_chars/);
  assert.throws(() => normalizeResultPolicy({ detail: 'full' }), /higher_detail_required:detail/);
  assert.equal(normalizeResultPolicy({ detail: 'full', max_items: 20, max_chars: 100_000 }, { operation: 'higher-detail' }).detail, 'full');
});

test('legacy ratio context budget remains compatible for ordinary windows', () => {
  const budget = createContextBudget({ windowTokens: 250_000 });
  assert.equal(budget.targetInputTokens, 150_000);
  assert.equal(budget.hardInputTokens, 212_500);
  assert.equal(budget.windowChars, 1_000_000);
  assert.equal(budget.maxSystemChars, 50_000);
  assert.equal(budget.maxToolSchemaChars, 40_000);
  assert.equal(budget.maxEvidenceChars, 100_000);
  assert.equal(budget.maxFileCharsPerRead, 32_768);
  assert.equal(budget.maxFileCharsPerTurn, 131_072);
  assert.equal(budget.maxToolResultChars, 24_000);
});

test('large model capacity is independent from AgentSam working-set and pricing policy', () => {
  const budget = createContextBudget({
    windowTokens: 1_050_000,
    targetInputTokens: 120_000,
    compactAtTokens: 180_000,
    interveneAtTokens: 220_000,
    maxNormalInputTokens: 250_000,
    pricingThresholdTokens: 272_000,
    safetyMarginTokens: 22_000,
  });
  assert.equal(budget.windowTokens, 1_050_000);
  assert.equal(budget.targetInputTokens, 120_000);
  assert.equal(budget.compactAtTokens, 180_000);
  assert.equal(budget.interveneAtTokens, 220_000);
  assert.equal(budget.maxNormalInputTokens, 250_000);
  assert.equal(budget.pricingThresholdTokens, 272_000);
  assert.ok(budget.targetInputRatio < 0.12);

  assert.equal(assessContextUsage(179_999, budget).shouldCompact, false);
  assert.equal(assessContextUsage(180_000, budget).shouldCompact, true);
  assert.equal(assessContextUsage(272_000, budget).pricingThresholdCrossed, false);
  const crossed = assessContextUsage(272_001, budget);
  assert.equal(crossed.pricingThresholdCrossed, true);
  assert.equal(crossed.tokensUntilPricingThreshold, -1);
});

test('context.resolve separates composition classes and returns an economic receipt', () => {
  const budget = createContextBudget({
    windowTokens: 32_000,
    maxEvidenceChars: 90,
    maxFileCharsPerRead: 50,
    maxFileCharsPerTurn: 60,
    maxToolResultChars: 30,
  });
  const pack = resolveContext({
    objective: 'fix terminal cwd persistence',
    refs: ['repo:demo'],
    budget,
    instructionChars: 20,
    toolSchemaChars: 12,
    historyChars: 8,
    items: [
      { ref: 'file:low', kind: 'file', priority: 1, content: 'L'.repeat(50) },
      { ref: 'tool:high', kind: 'tool_result', priority: 10, content: 'T'.repeat(50) },
      { ref: 'file:high', kind: 'file', priority: 8, content: 'F'.repeat(80) },
      { ref: 'memory:later', kind: 'memory', priority: 0, content: 'M'.repeat(40) },
    ],
  });

  assert.deepEqual(pack.items.map((item) => item.ref), ['tool:high', 'file:high', 'file:low']);
  assert.equal(pack.items[0].chars, 30);
  assert.equal(pack.items[1].chars, 50);
  assert.equal(pack.items[2].chars, 10);
  assert.equal(pack.receipt.tool_result_chars, 30);
  assert.equal(pack.receipt.evidence_chars, 60);
  assert.equal(pack.receipt.instruction_chars, 20);
  assert.equal(pack.receipt.tool_schema_chars, 12);
  assert.equal(pack.receipt.history_chars, 8);
  assert.equal(pack.receipt.chars, 130);
  assert.equal(pack.receipt.estimate_kind, 'local');
  assert.equal(pack.receipt.window_tokens, 32_000);
  assert.equal(pack.receipt.sources_considered, 4);
  assert.equal(pack.receipt.sources_included, 3);
  assert.ok(pack.receipt.sources_deferred >= 3);
  assert.ok(pack.receipt.deferred_refs.includes('memory:later'));
  assert.deepEqual(pack.receipt.rehydratable_refs, ['tool:high', 'file:high', 'file:low']);
});

test('AgentSam instructions compile in stable then repository-specific precedence', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-instructions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, 'AGENTSAM.md'), '# Stable\nbase law\n');
  fs.writeFileSync(path.join(root, '.agentsamrules'), '# Repo\nlocal law\n');
  const compiled = compileAgentInstructions(root, { globalFilename: null });
  assert.deepEqual(compiled.precedence, ['~/.agentsam/AGENTSAM.md', 'AGENTSAM.md', '.agentsamrules']);
  assert.equal(compiled.sources.length, 2);
  assert.ok(compiled.content.indexOf('base law') < compiled.content.indexOf('local law'));
});

test('user-global rules follow AgentSam into any repository without changing its local rules', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-global-rules-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const globalPath = path.join(root, 'home', '.agentsam', 'AGENTSAM.md');
  const repo = path.join(root, 'randomrepo123');
  fs.mkdirSync(path.dirname(globalPath), { recursive: true });
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(globalPath, '# Owner law\nCraft over spectacle. Substance over promises.\n');
  fs.writeFileSync(path.join(repo, 'AGENTSAM.md'), '# Repo runtime\nkeep contracts real\n');
  fs.writeFileSync(path.join(repo, '.agentsamrules'), '# Repo settings\nno hardcoded tenant values\n');

  const compiled = compileAgentInstructions(repo, { globalFilename: globalPath });
  assert.deepEqual(compiled.sources.map(source => source.id), ['global', 'runtime', 'project']);
  assert.ok(compiled.content.indexOf('Craft over spectacle') < compiled.content.indexOf('keep contracts real'));
  assert.ok(compiled.content.indexOf('keep contracts real') < compiled.content.indexOf('no hardcoded tenant values'));
  assert.equal(compiled.sources[0].path, globalPath);
  assert.match(compiled.sources[0].hash, /^sha256:/);

  const context = resolveProjectContext({ cwd: repo, autoloadInstructions: true, objective: 'review the experience', globalFilename: globalPath, budget: createContextBudget({ windowTokens: 8_000 }), items: [] });
  assert.match(context.rules.content, /Craft over spectacle/);
  assert.equal(context.rules.sources.length, 3);

  const disabled = compileAgentInstructions(repo, { globalFilename: null });
  assert.deepEqual(disabled.sources.map(source => source.id), ['runtime', 'project']);
  assert.doesNotMatch(disabled.content, /Craft over spectacle/);
});

test('user-global instructions work without an AGENTSAM.md in the target repository', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-global-only-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const globalPath = path.join(root, 'AGENTSAM.md');
  const repo = path.join(root, 'empty-repository');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(globalPath, 'Owner-wide release gate\n');
  const compiled = compileAgentInstructions(repo, { globalFilename: globalPath });
  assert.equal(compiled.found, true);
  assert.equal(compiled.path, globalPath);
  assert.deepEqual(compiled.sources.map(source => source.id), ['global']);
  assert.match(compiled.content, /Owner-wide release gate/);
});

test('compatibility shims are not compiled into AgentSam instruction authority', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-instruction-shims-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, 'AGENTSAM.md'), '# Stable\ncanonical only\n');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'shim should not become policy\n');
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'claude shim should not become policy\n');
  const compiled = compileAgentInstructions(root, { globalFilename: null });
  assert.equal(compiled.sources.length, 1);
  assert.equal(compiled.sources[0].filename, 'AGENTSAM.md');
  assert.match(compiled.content, /canonical only/);
  assert.doesNotMatch(compiled.content, /shim should not become policy/);
  assert.doesNotMatch(compiled.content, /claude shim should not become policy/);
});

test('over-budget AgentSam instructions load in full and warn instead of blocking the turn', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-context-rules-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.git'));
  const global = path.join(root, 'owner-global.md');
  fs.writeFileSync(global, '# Owner policy\n' + 'g'.repeat(900));
  fs.writeFileSync(path.join(root, 'AGENTSAM.md'), '# runtime\n' + 'a'.repeat(300));
  fs.writeFileSync(path.join(root, '.agentsamrules'), '# repository\n' + 'x'.repeat(5000) + '\n');

  const resolved = resolveProjectContext({
    cwd: root,
    autoloadInstructions: true,
    globalFilename: global,
    objective: 'inspect repository',
    budget: createContextBudget({ windowTokens: 8_000, maxSystemChars: 1_000, maxEvidenceChars: 1_000 }),
    items: [],
  });
  const rules = resolved.rules;
  assert.equal(rules.over_budget, true);
  assert.equal(rules.degraded, false);
  assert.equal(rules.shed_sources.length, 0);
  assert.deepEqual(rules.sources.map(source => source.id), ['global', 'runtime', 'project']);
  assert.ok(rules.content.includes('g'.repeat(900)));
  assert.ok(rules.content.includes('x'.repeat(5000)));
  assert.match(rules.warnings[0], /over the 1000 budget/);

  // Callers that explicitly ask for a strict budget still fail closed.
  assert.throws(
    () => compileAgentInstructions(root, { globalFilename: global, maxChars: 1_000 }),
    error => error.code === 'AGENTSAM_INSTRUCTION_BUDGET_EXCEEDED' && error.receipt.safe_to_execute === false,
  );
});

test('consumed tool results compact to 4k while preserving rehydration identity', async () => {
  const { compactConsumedToolResult } = await import('../src/context/index.js');
  const item = compactConsumedToolResult('x'.repeat(10_000), { ref: 'tool:call_123', hash: 'sha256:abc' });
  assert.equal(item.ref, 'tool:call_123');
  assert.equal(item.hash, 'sha256:abc');
  assert.equal(item.chars, 4_000);
  assert.equal(item.compacted, true);
  assert.equal(item.source_chars, 10_000);
});

test('default budget sheds lower-precedence sources with a receipt instead of failing; project rules are kept', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-shed-'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, 'AGENTSAM.md'), 'r'.repeat(14_000));
  fs.writeFileSync(path.join(root, '.agentsamrules'), 'project rules');
  const global = path.join(root, 'global.md');
  fs.writeFileSync(global, 'g'.repeat(14_000));
  const compiled = compileAgentInstructions(root, { globalFilename: global });
  assert.equal(compiled.degraded, true);
  assert.deepEqual(compiled.shed_sources.map((s) => s.id), ['global']);
  assert.match(compiled.content, /project rules/);
  assert.throws(() => compileAgentInstructions(root, { globalFilename: global, maxChars: 24_000 }), /budget_exceeded/);
});

test('instruction files are never injected unless the user opts in', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-optin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, 'AGENTSAM.md'), '# runtime\n' + 'a'.repeat(30_000));
  fs.writeFileSync(path.join(root, '.agentsamrules'), 'project rules');
  const ask = () => resolveProjectContext({
    cwd: root, objective: 'inspect repository', items: [],
    budget: createContextBudget({ windowTokens: 8_000, maxSystemChars: 1_000, maxEvidenceChars: 1_000 }),
  });
  assert.equal(ask().rules.content, '');
  assert.equal(ask().rules.chars, 0);
  fs.mkdirSync(path.join(root, '.agentsam'));
  fs.writeFileSync(path.join(root, '.agentsam', 'config.json'), '{"instructions":{"autoload":true}}');
  assert.match(ask().rules.content, /project rules/);
});
