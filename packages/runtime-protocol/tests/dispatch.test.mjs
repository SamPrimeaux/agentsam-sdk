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
    let calls = 0; const fetch = async () => { calls++; return json(200, { exit_code: 7, stderr: 'x' }); };
    const out = await dispatch({ connections: [agentsamd, execos], job: { command: 'exit 7' }, fetch, maxAttempts: 3 });
    assert.equal(out.ok, true); assert.equal(out.exit_code, 7); assert.equal(calls, 1);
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
  it('falls back to the next connection when the primary stays down', async () => {
    const fetch = async url => url.startsWith('http://d.test') ? json(502, {}) : json(200, { ok: true, exit_code: 0, stdout: 'fb' });
    const out = await dispatch({ connections: [agentsamd, execos], job: { command: 'x' }, fetch, maxAttempts: 2, sleep: noSleep });
    assert.equal(out.stdout, 'fb'); assert.equal(out.runtime_adapter, 'execos_legacy');
  });
  it('does not retry auth failures but still falls back', async () => {
    let d = 0; const fetch = async url => { if (url.startsWith('http://d.test')) { d++; return json(401, { error: { code: 'auth_required', message: 'no' } }); } return json(200, { ok: true, exit_code: 0 }); };
    const out = await dispatch({ connections: [agentsamd, execos], job: { command: 'x' }, fetch, maxAttempts: 3, sleep: noSleep });
    assert.equal(d, 1); assert.equal(out.ok, true);
  });
  it('reports failure with attempts when everything is down; rejects empty input', async () => {
    const out = await dispatch({ connections: [agentsamd], job: { command: 'x' }, fetch: async () => json(500, {}), maxAttempts: 2, sleep: noSleep });
    assert.equal(out.ok, false); assert.equal(out.attempts.length, 2);
    assert.equal((await dispatch({ connections: [], job: { command: 'x' } })).error.code, 'no_connection');
    assert.equal((await dispatch({ connections: [agentsamd], job: { command: ' ' } })).error.code, 'input_invalid');
  });
});
