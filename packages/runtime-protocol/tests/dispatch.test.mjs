import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dispatch } from '../src/dispatch.js';

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
const agentsamd = { id: 'c1', runtime_adapter: 'agentsamd', base_url: 'http://d.test', token: 't' };
const execos = { id: 'c2', runtime_adapter: 'execos_legacy', base_url: 'http://e.test', token: 'k' };
const noSleep = async () => {};

describe('dispatch', () => {
  it('runs echo through agentsamd, wrapped in the configured shell', async () => {
    let seen;
    const fetch = async (url, init) => { seen = { url, init }; return json(200, { ok: true, exit_code: 0, stdout: 'hi\n', stderr: '' }); };
    const out = await dispatch({ connections: [{ ...agentsamd, shell: '/bin/zsh', shell_args: ['-lc'] }], job: { command: 'echo hi' }, fetch });
    assert.equal(out.ok, true); assert.equal(out.stdout, 'hi\n');
    assert.equal(seen.url, 'http://d.test/v1/exec');
    assert.equal(seen.init.headers['X-Agentsamd-Token'], 't');
    assert.deepEqual(JSON.parse(seen.init.body).args, ['-lc', 'echo hi']);
    assert.equal(JSON.parse(seen.init.body).command, '/bin/zsh');
  });
  it('defaults to POSIX sh -c when no shell is configured', async () => {
    let body; const fetch = async (u, i) => { body = JSON.parse(i.body); return json(200, { exit_code: 0 }); };
    await dispatch({ connections: [agentsamd], job: { command: 'true' }, fetch });
    assert.equal(body.command, '/bin/sh'); assert.deepEqual(body.args, ['-c', 'true']);
  });
  it('returns exit 7 as a result without retry or fallback', async () => {
    let calls = 0; const fetch = async () => { calls++; return json(200, { ok: false, exit_code: 7, stdout: 'partial', stderr: 'x', timed_out: false }); };
    const out = await dispatch({ connections: [agentsamd], job: { command: 'exit 7' }, fetch, maxAttempts: 3 });
    assert.equal(out.ok, true); assert.equal(out.exit_code, 7); assert.equal(out.stdout, 'partial'); assert.equal(out.stderr, 'x'); assert.equal(calls, 1);
  });
  it('execos_legacy posts /run with the key header', async () => {
    let seen; const fetch = async (u, i) => { seen = { u, i }; return json(200, { ok: true, exit_code: 7, stdout: '' }); };
    const out = await dispatch({ connections: [execos], job: { command: 'exit 7', cwd: '/w' }, fetch });
    assert.equal(out.exit_code, 7); assert.equal(seen.u, 'http://e.test/run');
    assert.equal(seen.i.headers['X-ExecOS-Key'], 'k'); assert.equal(JSON.parse(seen.i.body).cwd, '/w');
  });
  it('retries transport failures then succeeds', async () => {
    let n = 0; const fetch = async () => { if (++n < 3) throw new Error('boom'); return json(200, { exit_code: 0, stdout: 'ok' }); };
    const out = await dispatch({ connections: [agentsamd], job: { command: 'x' }, fetch, maxAttempts: 3, sleep: noSleep });
    assert.equal(out.ok, true); assert.equal(n, 3); assert.equal(out.attempts.length, 3);
  });
  it('rejects multiple connection targets before executing either machine', async () => {
    let calls = 0;
    const out = await dispatch({
      connections: [agentsamd, execos],
      job: { command: 'x' },
      fetch: async () => { calls++; return json(200, { exit_code: 0 }); },
    });
    assert.equal(out.ok, false);
    assert.equal(out.error.code, 'runtime_connection_selection_required');
    assert.equal(calls, 0);
  });
  it('does not retry or switch machines after an authentication failure', async () => {
    let calls = 0;
    const out = await dispatch({
      connections: [agentsamd],
      job: { command: 'x' },
      fetch: async () => { calls++; return json(401, { error: { code: 'auth_required', message: 'no' } }); },
      maxAttempts: 3,
      sleep: noSleep,
    });
    assert.equal(calls, 1);
    assert.equal(out.ok, false);
    assert.equal(out.error.code, 'auth_required');
  });
  it('reports failure with attempts when everything is down; rejects empty input', async () => {
    const out = await dispatch({ connections: [agentsamd], job: { command: 'x' }, fetch: async () => json(500, {}), maxAttempts: 2, sleep: noSleep });
    assert.equal(out.ok, false); assert.equal(out.attempts.length, 2);
    assert.equal((await dispatch({ connections: [], job: { command: 'x' } })).error.code, 'no_connection');
    assert.equal((await dispatch({ connections: [agentsamd], job: { command: ' ' } })).error.code, 'input_invalid');
  });
});

describe('dispatch probe failures', () => {
  it('preserves retryable on the final failure envelope', async () => {
    const out = await dispatch({
      connections: [agentsamd], job: { operation: 'runtime.verify', input: {} },
      fetch: async () => { throw new TypeError('fetch failed'); },
    });
    assert.equal(out.ok, false);
    assert.equal(out.retryable, true);
    assert.equal(out.error.code, 'transport_error');
  });
  it('classifies an aborted probe fetch as a retryable daemon timeout with a bounded signal', async () => {
    let seen;
    const out = await dispatch({
      connections: [agentsamd], job: { operation: 'runtime.verify', input: {} },
      fetch: async (url, init) => {
        seen = { url, init };
        const error = new Error('timed out'); error.name = 'TimeoutError'; throw error;
      },
    });
    assert.equal(seen.url, 'http://d.test/v1/runtime/invoke');
    assert.ok(seen.init.signal instanceof AbortSignal);
    assert.equal(out.ok, false);
    assert.equal(out.retryable, true);
    assert.equal(out.error.code, 'runtime_timeout');
    assert.equal(out.error.reason, 'daemon_timeout');
  });
  it('bounds terminal.sessions.list probes with the same health signal', async () => {
    let seen;
    const out = await dispatch({
      connections: [{ ...agentsamd, capabilities: { 'pty.sessions': true } }],
      job: { operation: 'terminal.sessions.list', input: {} },
      fetch: async (url, init) => { seen = { url, init }; return json(200, { sessions: [] }); },
    });
    assert.equal(out.ok, true);
    assert.ok(seen.init.signal instanceof AbortSignal);
  });
});

describe('execos_legacy runtime.verify', () => {
  const verify = (fetch) => dispatch({ connections: [execos], job: { operation: 'runtime.verify' }, fetch });

  it('proves address, key and execution with a one-time echo', async () => {
    const seen = [];
    const out = await verify(async (url, init) => {
      seen.push([url, init]);
      return Response.json({ ok: true, exit_code: 0, stdout: JSON.parse(init.body).command.slice(5) + '\n', stderr: '' });
    });
    assert.equal(out.ok, true);
    assert.equal(out.result.result.execution.ok, true);
    assert.equal(seen[0][0], 'http://e.test/run');
    assert.equal(seen[0][1].headers['X-ExecOS-Key'], 'k');
  });

  it('does not accept a reply that did not run the command', async () => {
    const out = await verify(async () => Response.json({ ok: true, exit_code: 0, stdout: 'cached', stderr: '' }));
    assert.equal(out.result.result.execution.ok, false);
  });

  it('reports a rejected key and an unreachable machine as different failures', async () => {
    const rejected = await verify(async () => Response.json({ error: 'unauthorized' }, { status: 401 }));
    assert.equal(rejected.ok, false);
    assert.equal(rejected.status, 401);
    const down = await verify(async () => { throw new TypeError('fetch failed'); });
    assert.equal(down.error.code, 'transport_error');
  });
});
