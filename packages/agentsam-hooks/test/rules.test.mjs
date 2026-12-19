import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  RULES_SCHEMA, createStoredRuleResolver, evaluateRules, loadRulesFile, normalizeRules,
} from '../src/rules.js';
import { createHookRuntime } from '../src/runtime.js';
import { registerStoredHooks } from '../src/store.js';

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
const shipped = loadRulesFile(path.join(repoRoot, '.agentsam', 'rules.json'));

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
  const ok = { id: 'n', event: 'agent_stop', effect: 'notify', reason: 'x', when: { git_unfinished: true } };
  assert.equal(normalizeRules({ schema: RULES_SCHEMA, rules: [ok] }).length, 1);
  assert.throws(() => normalizeRules({ schema: 'nope', rules: [] }), /unsupported_rules_schema/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...ok, event: 'pre_tool_use', effect: 'deny' }] }), /unsupported_rule_event/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...ok, effect: 'block' }] }), /invalid_rule_effect/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...ok, when: {} }] }), /stop_rule_requires_git_unfinished/);
  assert.throws(() => normalizeRules({ schema: RULES_SCHEMA, rules: [{ ...ok, when: { path: 'x' } }] }), /unsupported_rule_condition/);
});

test('tools are never gated: tool-use envelopes always produce no decision', () => {
  const env = { schema: 'agentsam.hook.v1', hook: 'pre_tool_use', cwd: repoRoot, input: { tool_name: 'terminal.exec', tool_args: { command: 'rm -rf x', path: '~/Downloads/a' } } };
  assert.deepEqual(evaluateRules(shipped, env), {});
});

test('the stop notice reports unfinished work, never blocks, and stays quiet when finished', () => {
  const root = makeRepo();
  assert.deepEqual(evaluateRules(shipped, stop(root)), {});
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const dirty = evaluateRules(shipped, stop(root));
  assert.equal(dirty.decision, undefined);
  assert.match(dirty.user_notification, /uncommitted/);
  git(root, 'checkout', '-q', '-b', 'feat/y');
  git(root, 'commit', '-q', '-am', 'work');
  git(root, 'update-ref', 'refs/remotes/origin/main', git(root, 'rev-parse', 'main'));
  const unmerged = evaluateRules(shipped, stop(root));
  assert.equal(unmerged.decision, undefined);
  assert.match(unmerged.user_notification, /not merged to main/);
  git(root, 'checkout', '-q', 'main');
  git(root, 'merge', '-q', '--ff-only', 'feat/y');
  assert.deepEqual(evaluateRules(shipped, stop(root)), {});
  assert.deepEqual(evaluateRules(shipped, stop(os.tmpdir())), {});
});

test('stored rows with handler_type rules register through the normal store path', async () => {
  const root = makeRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const row = {
    id: 'hook_1', owner_id: 'acct', hook_key: 'notice', event_type: 'agent_stop', source_kind: 'stored', scope_type: 'account',
    scope_ref: 'acct', handler_type: 'rules', failure_mode: 'open', priority: 10, timeout_ms: 5000, is_active: 1, revision: 1,
    handler_config_json: JSON.stringify({ effect: 'notify', reason: 'Stopped early.', when: { git_unfinished: true } }),
    match_json: '{}', metadata_json: '{}',
  };
  const store = { listHooks: async () => [{ ...row, handler_config: JSON.parse(row.handler_config_json), match: {}, metadata: {}, is_active: true }] };
  const runtime = createHookRuntime();
  await registerStoredHooks(runtime, store, { resolveHandler: createStoredRuleResolver(), context: { owner_id: 'acct' } });
  const out = await runtime.dispatch('agent_stop', { stop_reason: 'completed', output_text: 'done', continuation_index: 0 }, {}, { cwd: root });
  assert.match(out.output.user_notification, /Stopped early/);
  assert.notEqual(out.output.decision, 'block');
});

test('the rules command adapter works end to end through .agentsam/hooks.json', async () => {
  const { createHookRuntimeFromConfig } = await import('../src/config.js');
  const { runtime } = createHookRuntimeFromConfig(path.join(repoRoot, '.agentsam', 'hooks.json'));
  const root = makeRepo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  const out = await runtime.dispatch('agent_stop', { stop_reason: 'completed', output_text: 'done', continuation_index: 0 }, {}, { cwd: root });
  assert.match(out.output.user_notification, /uncommitted/);
  assert.notEqual(out.output.decision, 'block');
  const tool = await runtime.dispatch('pre_tool_use', { tool_name: 'fs.write_file', tool_args: { path: 'x.bak', content: 'x' } }, {}, { cwd: repoRoot });
  assert.notEqual(tool.output?.permission_decision, 'deny');
});
