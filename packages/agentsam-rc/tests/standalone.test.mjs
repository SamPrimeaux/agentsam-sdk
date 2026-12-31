import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { z } from 'zod';

const bin = process.env.RC_TEST_BIN || fileURLToPath(new URL('../bin/agentsam-rc', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function connect(args, home) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [bin, ...args],
    env: { ...process.env, HOME: home, AGENTSAM_HOME: path.join(home, '.agentsam'), PATH: '/usr/bin:/bin', NO_COLOR: '1' },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'rc-test', version: '1.0.0' }, {});
  await client.connect(transport);
  return client;
}
function result(response) {
  assert.notEqual(response.isError, true, JSON.stringify(response));
  return response.structuredContent;
}
async function eventually(fn, predicate) {
  for (let n = 0; n < 60; n++) {
    const value = await fn();
    if (predicate(value)) return value;
    await sleep(50);
  }
  throw new Error('operation did not reach expected state');
}

test('packed/local stdio works without account, SDK, daemon or Go and executes real OS operations', { timeout: 30000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rc-local-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const client = await connect(['mcp', '--cwd', home], home);
  t.after(() => client.close());
  const names = (await client.listTools()).tools.map(tool => tool.name);
  assert.equal(names.length, process.platform === 'win32' ? 21 : 22);
  assert.ok(names.includes('rc.session.start'));
  assert.ok(!names.some(name => name.startsWith('rc.machine.') || name.startsWith('container.') || name === 'agentsam_terminal_remote' || name === 'agentsam_terminal_sandbox'));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const m = result(await call('rc.machines.list', {}));
  assert.equal(m.machines[0].connections[0].connectionId, 'local');
  const c = { connection_id: 'local' };
  const directory = path.join(home, 'project');
  const file = path.join(directory, 'hello.txt');
  assert.equal(result(await call('rc.fs.mkdir', { ...c, path: directory })).path, directory);
  let r = result(await call('rc.fs.write', { ...c, path: file, content: 'hello\nfind me\n' }));
  const sha = r.sha256;
  assert.match(sha, /^[a-f0-9]{64}$/);
  assert.equal(result(await call('rc.fs.read', { ...c, path: file })).content, 'hello\nfind me\n');
  assert.equal((await call('rc.fs.write', { ...c, path: file, content: 'not allowed' })).isError, true);
  assert.equal((await call('rc.fs.write', { ...c, path: file, content: 'not allowed', expected_sha256: 'f'.repeat(64) })).isError, true);
  assert.equal((await call('rc.fs.read', { connection_id: 'another-machine', path: file })).isError, true);
  assert.equal(result(await call('rc.fs.write', { ...c, path: file, content: 'hello\nfind me\n', expected_sha256: sha })).sha256, sha);
  assert.equal((await call('rc.fs.edit', { ...c, path: file, old_text: 'missing', new_text: 'world' })).isError, true);
  await call('rc.fs.edit', { ...c, path: file, old_text: 'hello', new_text: 'world' });
  assert.equal((await readFile(file, 'utf8')), 'world\nfind me\n');
  r = result(await call('rc.fs.search', { ...c, path: directory, q: 'find me', mode: 'content' }));
  assert.equal(r.matches[0].line, 2);
  assert.ok(result(await call('rc.fs.list', { ...c, path: directory })).entries.some(e => e.name === 'hello.txt'));
  assert.equal(result(await call('rc.fs.stat', { ...c, path: file })).type, 'file');
  const moved = path.join(directory, 'moved.txt');
  assert.equal(result(await call('rc.fs.move', { ...c, path: file, new_path: moved })).new_path, moved);
  assert.equal(result(await call('rc.fs.remove', { ...c, path: moved })).removed, true);

  r = result(await call('agentsam_terminal_local', { command: "printf 'terminal-ok'; printf 'stderr-ok' >&2" }));
  assert.equal(r.exit_code, 0);
  assert.equal(r.stdout, 'terminal-ok');
  assert.equal(r.stderr, 'stderr-ok');
  assert.equal(result(await call('agentsam_terminal_output_get', { job_id: r.job_id })).text, 'terminal-ok');
  r = result(await call('rc.terminal.run', { ...c, command: "printf 'alias-ok'" }));
  assert.equal(r.stdout, 'alias-ok');
  if (process.platform !== 'win32') {
    const script = "printf '%s\\n' \"Bash:$BASH_VERSION\"; printf '%s' \"literal 'quote'\"; test -z \"${AGENTSAM_HOME-}\"";
    const run = result(await call('sam.superbash', { ...c, cwd: home, script }));
    assert.equal(run.status, 'completed');
    assert.match(run.stdout, /^Bash:.*\nliteral 'quote'$/);
    assert.match(run.script_sha256, /^[0-9a-f]{64}$/);
    assert.equal(result(await call('agentsam_terminal_output_get', { job_id: run.job_id })).text, run.stdout);
    const failure = await call('sam.superbash', { ...c, cwd: home, script: 'false | true; echo unreachable' });
    assert.equal(failure.isError, true);
    assert.equal(failure.structuredContent.status, 'failed');
    assert.equal(failure.structuredContent.exit_code, 1);
    assert.doesNotMatch(failure.structuredContent.stdout, /unreachable/);
    assert.equal((await call('sam.superbash', { ...c, cwd: '.', script: 'pwd' })).isError, true);
    assert.equal((await call('sam.superbash', { connection_id: 'wrong', cwd: home, script: 'pwd' })).isError, true);
  }
  assert.ok(result(await call('rc.process.list', { ...c, limit: 25 })).processes.length);
  const disposable = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  const exited = once(disposable, 'exit');
  t.after(() => disposable.kill());
  const signal = result(await call('rc.process.kill', { ...c, pid: disposable.pid, signal: 'term' }));
  assert.equal(signal.pid, disposable.pid);
  assert.equal((await exited)[1], 'SIGTERM');
  r = result(await call('agentsam_terminal_local', { command: 'sleep 60', timeout_ms: 50 }));
  assert.equal(r.timed_out, true);
  assert.equal((await call('rc.process.kill', { ...c, pid: 1 })).isError, true, 'PID 1 must not be signaled');

  const session = result(await call('rc.session.start', { ...c, cwd: home }));
  const sid = { session_id: session.session_id };
  assert.ok(session.pid > 1);
  await call('rc.session.input', { ...sid, data: "printf 'rc-%s-ok\\n' session; test -t 0 && printf 'actual-%s\\n' pty", enter: true });
  await eventually(async () => result(await call('rc.session.output', sid)), v => v.text.includes('actual-pty') && v.text.includes('rc-session-ok'));
  await call('rc.session.input', { ...sid, data: 'exit 0', enter: true });
  await eventually(async () => result(await call('rc.session.list', { status: 'closed' })), v => v.sessions.some(s => s.session_id === sid.session_id));
  assert.ok(!(await result(await call('rc.session.list', { status: 'active' }))).sessions.some(s => s.session_id === sid.session_id));
  if (process.platform !== 'win32') {
    const selected = result(await call('rc.session.start', { ...c, cwd: home, shell: '/bin/sh' }));
    assert.equal(selected.shell, '/bin/sh');
    await call('rc.session.close', { session_id: selected.session_id });
  }
  const closable = result(await call('rc.session.start', { ...c, cwd: home }));
  await call('rc.session.close', { session_id: closable.session_id });
  await eventually(async () => result(await call('rc.session.list', { status: 'closed' })), v => v.sessions.some(s => s.session_id === closable.session_id));
  const active = result(await call('rc.session.start', { ...c, cwd: home }));
  await client.close();
  await eventually(async () => { try { process.kill(active.pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } }, Boolean);
});

test('remote stdio proxy requires authenticated MCP, filters administration, and reconnects with renewed authority', { timeout: 30000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rc-remote-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const tokenFile = path.join(home, 'token');
  let valid = 'fixture-access-a';
  let reached = 0;
  const hosted = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + valid) {
      res.writeHead(401); res.end('unauthorized'); return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const mcp = new McpServer({ name: 'fixture-host', version: '1.0.0' });
    mcp.registerTool('rc.fs.stat', { inputSchema: { path: z.string() } }, ({ path }) => {
      reached++;
      return { content: [{ type: 'text', text: path }], structuredContent: { path } };
    });
    mcp.registerTool('container.list', {}, () => ({ content: [{ type: 'text', text: 'not a RC tool' }] }));
    await mcp.connect(transport);
    res.on('close', () => { void mcp.close(); });
    await transport.handleRequest(req, res);
  });
  await new Promise(resolve => hosted.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => hosted.close(resolve)));
  const resource = 'http://127.0.0.1:' + hosted.address().port + '/mcp';
  await writeFile(tokenFile, valid, { mode: 0o600 });
  const args = ['remote', '--resource', resource, '--token-file', tokenFile];
  const client = await connect(args, home);
  t.after(() => client.close());
  assert.deepEqual((await client.listTools()).tools.map(v => v.name), ['rc.fs.stat']);
  assert.equal(result(await client.callTool({ name: 'rc.fs.stat', arguments: { path: 'server-path' } })).path, 'server-path');
  assert.equal(reached, 1);
  assert.equal((await client.callTool({ name: 'container.list', arguments: {} })).isError, true);
  valid = 'fixture-access-b'; // The issuer has revoked the old access grant.
  await assert.rejects(client.callTool({ name: 'rc.fs.stat', arguments: { path: 'denied' } }));
  assert.equal(reached, 1);
  await client.close();
  await writeFile(tokenFile, valid, { mode: 0o600 });
  const next = await connect(args, home);
  t.after(() => next.close());
  assert.equal(result(await next.callTool({ name: 'rc.fs.stat', arguments: { path: 'renewed' } })).path, 'renewed');
  assert.equal(reached, 2);
  await next.close();
});
