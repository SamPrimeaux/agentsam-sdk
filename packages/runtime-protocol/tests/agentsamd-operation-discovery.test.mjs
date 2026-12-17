import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverAgentsamdOperations, invoke } from '../src/adapters/agentsamd.js';

const connection = { base_url: 'https://daemon.example.test', token: 'fixture-token' };
const files = { schema: 'agentsam.machine-fs.v1', operations: [
  'list', 'read', 'stat', 'hash', 'write', 'create', 'patch', 'rename', 'remove', 'mkdir',
  'search', 'future-operation', 'preview',
] };

test('native discovery advertises only operations implemented by the adapter', async () => {
  const actual = discoverAgentsamdOperations(files, { git: true, 'pty.sessions': true, 'pty.io': true, 'process.control': true });
  assert.deepEqual(actual, [
    'runtime.health',
    'filesystem.list', 'filesystem.read', 'filesystem.stat', 'filesystem.hash',
    'filesystem.write', 'filesystem.create', 'filesystem.patch', 'filesystem.rename',
    'filesystem.remove', 'filesystem.mkdir', 'filesystem.search', 'filesystem.preview', 'git.status', 'git.diff',
    'terminal.sessions.list', 'terminal.sessions.get', 'terminal.sessions.create', 'terminal.sessions.close',
    'terminal.sessions.input', 'terminal.sessions.output', 'terminal.sessions.signal',
    'process.list', 'process.kill',
  ]);
  for (const operation of actual) {
    let requests = 0;
    const result = await invoke({
      connection, operation, input: { path: 'file.txt', q: 'needle', session_id: 'pty_fixture', pid: 4242, signal: 'term' },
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
  assert.deepEqual(discoverAgentsamdOperations(null, { filesystem: true }), ['runtime.health']);
  assert.deepEqual(discoverAgentsamdOperations({ schema: 'unknown', operations: ['read'] }), ['runtime.health']);
  assert.deepEqual(discoverAgentsamdOperations({ schema: files.schema, operations: ['preview', 'future-operation'] }), ['runtime.health']);
  assert.deepEqual(discoverAgentsamdOperations({ schema: files.schema, operations: ['read'] }), [
    'runtime.health', 'filesystem.read', 'filesystem.preview',
  ]);
  assert.deepEqual(discoverAgentsamdOperations(null, { git: true }), ['runtime.health', 'git.status', 'git.diff']);
});

test('an operation the adapter does not implement never dispatches a request', async () => {
  await assert.rejects(invoke({
    connection, operation: 'filesystem.future-operation', input: { path: '.' },
    fetch: async () => assert.fail('must not call daemon'),
  }), { code: 'runtime_operation_unsupported' });
});

test('new operations build the daemon routes the Go handlers serve', async () => {
  const seen = [];
  const call = (operation, input) => invoke({
    connection, operation, input,
    fetch: async (url, init) => { seen.push([init.method, new URL(url).pathname + new URL(url).search, init.body]); return new Response('{"ok":true}'); },
  });
  await call('filesystem.search', { path: '/tmp/x', q: 'TODO', mode: 'content', regex: true, limit: 5 });
  await call('terminal.sessions.input', { session_id: 'pty_a', data: 'ls', enter: true });
  await call('terminal.sessions.output', { session_id: 'pty_a', offset: 120, limit: 500 });
  await call('terminal.sessions.signal', { session_id: 'pty_a', signal: 'int' });
  await call('process.list', { q: 'node', limit: 20 });
  await call('process.kill', { pid: 99, signal: 'kill' });
  assert.deepEqual(seen, [
    ['GET', '/v1/fs/search?path=%2Ftmp%2Fx&q=TODO&mode=content&regex=1&limit=5', undefined],
    ['POST', '/v1/pty/sessions/pty_a/input', '{"data":"ls","enter":true}'],
    ['GET', '/v1/pty/sessions/pty_a/output?offset=120&limit=500', undefined],
    ['POST', '/v1/pty/sessions/pty_a/signal', '{"signal":"int"}'],
    ['GET', '/v1/proc?q=node&limit=20', undefined],
    ['POST', '/v1/proc', '{"pid":99,"signal":"kill"}'],
  ]);
  await assert.rejects(call('filesystem.search', { path: '.' }), { code: 'search_query_required' });
  await assert.rejects(call('terminal.sessions.input', { data: 'x' }), { code: 'session_id_required' });
  await assert.rejects(call('process.kill', { pid: '1; rm' }), { code: 'pid_required' });
});
