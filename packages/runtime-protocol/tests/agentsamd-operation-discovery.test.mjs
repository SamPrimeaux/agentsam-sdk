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

test('the daemon declares its canonical operations and the adapter trusts only protocol IDs', () => {
  assert.deepEqual(discoverAgentsamdOperations(null, { git: true }), ['runtime.health', 'git.status', 'git.diff']);
  const declared = ['git.log', 'git.execute', 'git.blame', 'git.not-a-protocol-operation', 'made.up'];
  assert.deepEqual(discoverAgentsamdOperations(null, { operations: declared }), [
    'runtime.health', 'git.log', 'git.execute', 'git.blame',
  ]);
  assert.deepEqual(discoverAgentsamdOperations(null, { git: true, operations: ['git.status', 'git.show'] }), [
    'runtime.health', 'git.status', 'git.diff', 'git.show',
  ]);
});

test('declared operations dispatch through one generic route with no per-operation translation', async () => {
  const declaredConnection = { ...connection, capabilities: { operations: [
    'git.discover', 'git.execute', 'git.inspect', 'git.log', 'git.resolve', 'git.refs', 'git.branches', 'git.worktrees',
    'git.show', 'git.tree', 'git.object', 'git.index', 'git.reflog', 'git.blame',
    'git.add', 'git.commit', 'git.push', 'git.pull', 'git.checkout', 'git.stash', 'git.merge',
    'git.command.update-ref', 'git.command.rebase', 'git.command.fast-export', 'git.command.clone', 'git.command.cat-file', 'git.command.credential',
  ] } };
  const seen = [];
  for (const operation of declaredConnection.capabilities.operations) {
    const result = await invoke({
      connection: declaredConnection, operation, input: { cwd: '/tmp/repo', args: ['status'] },
      fetch: async (url, init) => {
        const parsed = new URL(url);
        seen.push(parsed.pathname);
        assert.equal(parsed.pathname, '/v1/runtime/invoke');
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['X-Agentsamd-Token'], 'fixture-token');
        assert.deepEqual(JSON.parse(init.body), { operation, input: { cwd: '/tmp/repo', args: ['status'] } });
        return new Response('{"ok":true,"operation":"' + operation + '","result":{}}');
      },
    });
    assert.equal(result.ok, true, operation);
  }
  assert.equal(seen.length, declaredConnection.capabilities.operations.length);
});

test('legacy git.status and git.diff keep their routes for daemons that predate declared operations', async () => {
  const paths = [];
  const call = (operation, input) => invoke({
    connection, operation, input,
    fetch: async (url) => { paths.push(new URL(url).pathname + new URL(url).search); return new Response('{"ok":true}'); },
  });
  await call('git.status', { cwd: '/tmp/repo' });
  await call('git.diff', { cwd: '/tmp/repo', path: 'a.txt' });
  assert.deepEqual(paths, ['/v1/git/status?cwd=%2Ftmp%2Frepo', '/v1/git/diff?cwd=%2Ftmp%2Frepo&path=a.txt']);
  await assert.rejects(invoke({
    connection, operation: 'git.execute', input: { args: ['status'] },
    fetch: async () => assert.fail('an undeclared operation must not reach the daemon'),
  }), { code: 'runtime_operation_unsupported' });
});

test('container operations are discovered from the daemon and dispatch through the generic route', async () => {
  const operations = ['container.list', 'container.inspect', 'container.create', 'container.start', 'container.stop', 'container.connect', 'container.delete'];
  assert.deepEqual(discoverAgentsamdOperations(null, { container: true, operations }), ['runtime.health', ...operations]);
  const declared = { ...connection, capabilities: { operations } };
  for (const operation of operations) {
    const result = await invoke({
      connection: declared, operation, input: { provider: 'apple_container', id: 'web' },
      fetch: async (url, init) => {
        assert.equal(new URL(url).pathname, '/v1/runtime/invoke');
        assert.deepEqual(JSON.parse(init.body), { operation, input: { provider: 'apple_container', id: 'web' } });
        return new Response('{"ok":true,"result":{}}');
      },
    });
    assert.equal(result.ok, true, operation);
  }
  await assert.rejects(invoke({
    connection, operation: 'container.create', input: { image: 'node:22' },
    fetch: async () => assert.fail('an undeclared container operation must not reach the daemon'),
  }), { code: 'runtime_operation_unsupported' });
});

test('runtime.verify is a health-class operation: supported without being advertised, sent to the authenticated invoke route', async () => {
  const adapter = await import('../src/adapters/agentsamd.js');
  const connection = { base_url: 'https://device.example.test', token: 'tok', capabilities: {} };
  assert.equal(adapter.supportsOperation('runtime.verify', connection), true);
  const calls = [];
  const outcome = await adapter.invoke({
    connection, operation: 'runtime.verify', input: { skip_connectivity: true },
    fetch: async (url, init) => { calls.push({ url, init }); return Response.json({ ok: true, execution: { ok: true } }); },
  });
  assert.equal(outcome.ok, true);
  assert.equal(calls[0].url, 'https://device.example.test/v1/runtime/invoke');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-Agentsamd-Token'], 'tok');
  assert.deepEqual(JSON.parse(calls[0].init.body), { operation: 'runtime.verify', input: { skip_connectivity: true } });
});


test('Rust supervised process handles do not advertise host PID operations', async () => {
  const capabilities = { process: true, 'process.control': false, 'pty.sessions': true, 'pty.io': true };
  const actual = discoverAgentsamdOperations(null, capabilities);
  assert.ok(actual.includes('terminal.sessions.create'));
  assert.ok(!actual.includes('process.list'));
  assert.ok(!actual.includes('process.kill'));
  const { supportsOperation } = await import('../src/adapters/agentsamd.js');
  assert.equal(supportsOperation('process.kill', { capabilities }), false);
  assert.ok(discoverAgentsamdOperations(null, { process: true }).includes('process.list'));
  assert.ok(discoverAgentsamdOperations(null, { 'process.control': true }).includes('process.kill'));
});
