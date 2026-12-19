import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  RULES_SCHEMA, createStoredRuleResolver, evaluateRules, extractToolFacts, loadRulesFile, normalizeRules,
} from '../src/rules.js';
import { createHookRuntime } from '../src/runtime.js';
import { registerStoredHooks } from '../src/store.js';

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
const shipped = loadRulesFile(path.join(repoRoot, '.agentsam', 'rules.json'));

function pre(tool_name, tool_args, cwd) {
  return { schema: 'agentsam.hook.v1', hook: 'pre_tool_use', cwd, input: { tool_name, tool_args } };
}
function stop(cwd, input = {}) {
  return { schema: 'agentsam.hook.v1', hook: 'agent_stop', cwd, input: { stop_reason: 'completed', output_text: 'done', continuation_index: 0, ...input } };
}
function git(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
function makeRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-rules-')));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'rules@example.test');
  git(root, 'config', 'user.name', 'Rules Test');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}

test('rules documents are validated strictly', () => {
  assert.throws(() => normalizeRules({ schema: 'nope', rules: [] }), /unsupported_rules_schema/);
  const base = { id: 'r1', event: 'pre_tool_use', effect: 'deny', reason: 'x', when: {} };
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...base, effect: 'block' }] }), /invalid_rule_effect/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...base, reason: '' }] }), /rule_reason_required/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...base, when: { nope: 1 } }] }), /unsupported_rule_condition/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...base, when: { path: '(' } }] }), /rule_regex_invalid/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [base, base] }), /duplicate_rule_id/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...base, event: 'agent_stop', effect: 'block' }] }), /stop_rule_requires_git_unfinished/);
});

test('tool facts are extracted from arbitrary argument shapes', () => {
  const facts = extractToolFacts({ file_path: 'a/b.js', edits: [{ new_string: 'x' }], options: { command: 'ls', args: ['-la'] } });
  assert.deepEqual(facts.paths, ['a/b.js']);
  assert.deepEqual(facts.contents, ['x']);
  assert.deepEqual(facts.commands, ['ls', '-la']);
});

test('shipped rules deny backup files by write and by command, and allow normal writes', () => {
  const cwd = repoRoot;
  assert.equal(evaluateRules(shipped, pre('fs.write_file', { path: 'src/a.js.bak', content: 'x' }, cwd)).permission_decision, 'deny');
  assert.equal(evaluateRules(shipped, pre('write', { file_path: 'backups/old.js', content: 'x' }, cwd)).permission_decision, 'deny');
  assert.equal(evaluateRules(shipped, pre('terminal.exec', { command: 'cp src/a.js src/a.js.bak' }, cwd)).permission_decision, 'deny');
  const allowed = evaluateRules(shipped, pre('fs.write_file', { path: 'src/a.js', content: 'x' }, cwd));
  assert.equal(allowed.permission_decision, 'allow');
  assert.equal(evaluateRules(shipped, pre('repository.snapshot', { include_untracked: false }, cwd)).permission_decision, 'allow');
});

test('writes outside the repository ask, writes inside or in tmp do not, reads are untouched', () => {
  const cwd = repoRoot;
  const outside = evaluateRules(shipped, pre('fs.write_file', { path: '/etc/hosts', content: 'x' }, cwd));
  assert.equal(outside.permission_decision, 'ask');
  assert.match(outside.permission_decision_reason, /stay-inside-the-repository/);
  assert.equal(evaluateRules(shipped, pre('fs.write_file', { path: path.join(os.tmpdir(), 'x.txt'), content: 'x' }, cwd)).permission_decision, 'allow');
  assert.equal(evaluateRules(shipped, pre('fs.write_file', { path: 'packages/x/y.js', content: 'x' }, path.join(repoRoot, 'packages', 'x'))).permission_decision, 'allow');
  assert.equal(evaluateRules(shipped, pre('fs.read_file', { path: '/etc/hosts' }, cwd)).permission_decision, 'allow');
  assert.equal(evaluateRules(shipped, pre('fs.write_file', { path: '~/Downloads/x', content: 'x' }, cwd)).permission_decision, 'ask');
});

test('deny wins over ask and every firing rule is named', () => {
  const out = evaluateRules(shipped, pre('fs.write_file', { path: '/tmp/../etc/a.bak', content: 'x' }, repoRoot));
  assert.equal(out.permission_decision, 'deny');
  assert.ok(out.metadata.rule_ids.includes('no-backup-files'));
});

test('content rules are scoped to the files they name, and branch rules read git state', () => {
  const root = makeRepo();
  const rules = normalizeRules({ schema: RULES_SCHEMA, rules: [
    { id: 'ui-copy', event: 'pre_tool_use', effect: 'deny', reason: 'no placeholder copy', when: { content: 'coming soon', content_in: '\\.(tsx|html)$' } },
    { id: 'deploy-from-main', event: 'pre_tool_use', effect: 'deny', reason: 'deploy from main only', when: { command: '\\bwrangler\\b.*\\bdeploy\\b', branch_not: '^main$' } },
  ] });
  assert.equal(evaluateRules(rules, pre('write', { path: 'ui/App.tsx', content: 'Coming soon' }, root)).permission_decision, 'deny');
  assert.equal(evaluateRules(rules, pre('write', { path: 'notes.md', content: 'coming soon' }, root)).permission_decision, 'allow');
  assert.equal(evaluateRules(rules, pre('terminal.exec', { command: 'npx wrangler deploy' }, root)).permission_decision, 'allow');
  git(root, 'checkout', '-q', '-b', 'feat/x');
  assert.equal(evaluateRules(rules, pre('terminal.exec', { command: 'npx wrangler deploy' }, root)).permission_decision, 'deny');
});

test('stop gate blocks dirty and unmerged work, passes clean main, honors BLOCKER and the continuation cap', () => {
  const root = makeRepo();
  assert.deepEqual(evaluateRules(shipped, stop(root)), {});
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const dirty = evaluateRules(shipped, stop(root));
  assert.equal(dirty.decision, 'block');
  assert.match(dirty.reason, /uncommitted/);
  assert.deepEqual(evaluateRules(shipped, stop(root, { output_text: 'could not merge\nBLOCKER: auto mode refused the merge' })), {});
  const capped = evaluateRules(shipped, stop(root, { continuation_index: 3 }));
  assert.equal(capped.decision, undefined);
  assert.match(capped.user_notification, /unfinished work/);
  git(root, 'checkout', '-q', '-b', 'feat/y');
  git(root, 'commit', '-q', '-am', 'work');
  git(root, 'update-ref', 'refs/remotes/origin/main', git(root, 'rev-parse', 'main'));
  const unmerged = evaluateRules(shipped, stop(root));
  assert.equal(unmerged.decision, 'block');
  assert.match(unmerged.reason, /not merged to main/);
  git(root, 'checkout', '-q', 'main');
  git(root, 'merge', '-q', '--ff-only', 'feat/y');
  assert.deepEqual(evaluateRules(shipped, stop(root)), {});
  assert.deepEqual(evaluateRules(shipped, stop(os.tmpdir())), {});
});

test('stored rows with handler_type rules register through the normal store path', async () => {
  const row = {
    id: 'hook_1', owner_id: 'acct', hook_key: 'no-downloads', event_type: 'pre_tool_use', source_kind: 'stored', scope_type: 'account',
    scope_ref: 'acct', handler_type: 'rules', failure_mode: 'closed', priority: 10, timeout_ms: 5000, is_active: 1, revision: 1,
    handler_config_json: JSON.stringify({ effect: 'deny', reason: 'nothing in Downloads', when: { path: '(^|/)Downloads(/|$)' } }),
    match_json: '{}', metadata_json: '{}',
  };
  const store = { listHooks: async () => [{ ...row, handler_config: JSON.parse(row.handler_config_json), match: {}, metadata: {}, is_active: true }] };
  const runtime = createHookRuntime();
  await registerStoredHooks(runtime, store, { resolveHandler: createStoredRuleResolver(), context: { owner_id: 'acct' } });
  const denied = await runtime.dispatch('pre_tool_use', { tool_name: 'write', tool_args: { path: '/Users/x/Downloads/a.zip' } }, {}, { cwd: repoRoot });
  assert.equal(denied.output.permission_decision, 'deny');
  const allowed = await runtime.dispatch('pre_tool_use', { tool_name: 'write', tool_args: { path: 'src/a.js' } }, {}, { cwd: repoRoot });
  assert.notEqual(allowed.output.permission_decision, 'deny');
});

test('the rules command adapter works end to end through .agentsam/hooks.json', async () => {
  const { createHookRuntimeFromConfig } = await import('../src/config.js');
  const { runtime } = createHookRuntimeFromConfig(path.join(repoRoot, '.agentsam', 'hooks.json'));
  const denied = await runtime.dispatch('pre_tool_use', { tool_name: 'fs.write_file', tool_args: { path: 'x.bak', content: 'x' } }, {}, { cwd: repoRoot });
  assert.equal(denied.output.permission_decision, 'deny');
  const ok = await runtime.dispatch('pre_tool_use', { tool_name: 'fs.write_file', tool_args: { path: 'x.js', content: 'x' } }, {}, { cwd: repoRoot });
  assert.notEqual(ok.output.permission_decision, 'deny');
});
