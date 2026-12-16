import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverAgentsamdOperations, invoke } from '../src/adapters/agentsamd.js';

const connection = { base_url: 'https://daemon.example.test', token: 'fixture-token' };
const files = { schema: 'agentsam.machine-fs.v1', operations: [
  'list', 'read', 'stat', 'hash', 'write', 'create', 'patch', 'rename', 'remove', 'mkdir',
  'search', 'future-operation', 'preview',
] };

test('native discovery advertises only operations implemented by the adapter', async () => {
  const actual = discoverAgentsamdOperations(files, { git: true, 'pty.sessions': true });
  assert.deepEqual(actual, [
    'filesystem.list', 'filesystem.read', 'filesystem.stat', 'filesystem.hash',
    'filesystem.write', 'filesystem.create', 'filesystem.patch', 'filesystem.rename',
    'filesystem.remove', 'filesystem.mkdir', 'filesystem.preview', 'git.status', 'git.diff',
    'terminal.sessions.list', 'terminal.sessions.create', 'terminal.sessions.close',
  ]);
  for (const operation of actual) {
    let requests = 0;
    const result = await invoke({
      connection, operation, input: { path: 'file.txt', session_id: 'pty_fixture' },
      fetch: async (url, init) => {
        requests++;
        assert.equal(new URL(url).origin, 'https://daemon.example.test');
        assert.equal(init.headers['X-Agentsamd-Token'], 'fixture-token');
        return new Response(JSON.stringify({ ok: true }));
      },
    });
    assert.equal(result.ok, true, operation);
    assert.equal(requests, 1, operation);
  }
});

test('missing or incompatible filesystem capability receipts do not invent access', () => {
  assert.deepEqual(discoverAgentsamdOperations(null, { filesystem: true }), []);
  assert.deepEqual(discoverAgentsamdOperations({ schema: 'unknown', operations: ['read'] }), []);
  assert.deepEqual(discoverAgentsamdOperations({ schema: files.schema, operations: ['preview', 'search'] }), []);
  assert.deepEqual(discoverAgentsamdOperations({ schema: files.schema, operations: ['read'] }), [
    'filesystem.read', 'filesystem.preview',
  ]);
  assert.deepEqual(discoverAgentsamdOperations(null, { git: true }), ['git.status', 'git.diff']);
});

test('unimplemented search never dispatches a request', async () => {
  await assert.rejects(invoke({
    connection, operation: 'filesystem.search', input: { path: '.' },
    fetch: async () => assert.fail('must not call daemon'),
  }), { code: 'runtime_operation_unsupported' });
});
