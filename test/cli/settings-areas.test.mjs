import test from 'node:test';
import assert from 'node:assert/strict';
import { runSettings, SETTINGS_AREAS, parseSettingsBody } from '../../src/commands/settings.js';

function rig(responses = {}) {
  const calls = []; let out = '';
  const request = async (path, opts = {}) => { calls.push({ path, method: opts.method || 'GET', body: opts.body }); return responses[path] ?? { ok: true }; };
  return { calls, request, write: (s) => { out += s; }, out: () => out };
}

test('parses key=value, --json and --file style bodies', () => {
  const { body, positionals } = parseSettingsBody(['id1', 'a=true', 'b=3', 'c=hello', '--json', '{"d":1}']);
  assert.deepEqual(body, { a: true, b: 3, c: 'hello', d: 1 });
  assert.deepEqual(positionals, ['id1']);
});

test('every hosted settings area is reachable', () => {
  for (const name of ['preferences', 'rules', 'skills', 'hooks', 'agents', 'memory', 'mcps', 'storage', 'browser', 'companions', 'agent-policy', 'trusted-actions', 'github-app', 'notifications']) {
    assert.ok(SETTINGS_AREAS[name], name);
  }
});

test('single areas merge into the current document before PUT', async () => {
  const r = rig({ '/api/settings/preferences': { ok: true, preferences: { openLastProject: true, showRuntimeReceipts: false } } });
  await runSettings(['preferences', 'set', 'showRuntimeReceipts=true'], r);
  assert.deepEqual(r.calls[1], { path: '/api/settings/preferences', method: 'PUT', body: { openLastProject: true, showRuntimeReceipts: true } });
});

test('list areas create, toggle and delete with confirmation', async () => {
  const r = rig();
  await runSettings(['hooks', 'add', '--json', '{"hook_key":"x"}'], r);
  await runSettings(['hooks', 'disable', 'hook_1'], r);
  await assert.rejects(runSettings(['rules', 'remove', 'rule_1'], r), /delete_confirmation_required/);
  await runSettings(['rules', 'remove', 'rule_1', '--yes'], r);
  assert.deepEqual(r.calls.map((c) => c.method + ' ' + c.path), ['POST /api/settings/hooks', 'PUT /api/settings/hooks/hook_1/enabled', 'DELETE /api/settings/rules/rule_1']);
});

test('memory removes by archiving, never by delete', async () => {
  const r = rig();
  await runSettings(['memory', 'remove', 'mem_1', '--yes'], r);
  assert.equal(r.calls[0].path, '/api/settings/memory/mem_1/archive');
  assert.equal(r.calls[0].method, 'POST');
});
