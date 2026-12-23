import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mintAccountAssertion, sandboxIdForAccount, verifyAccountAssertion,
} from '../src/auth.js';
import { createSandboxHandler, normalizeExecInput, workspacePath } from '../src/handler.js';
import { parseTerminalClientFrame, sanitizeTerminalSession } from '../src/terminal.js';

const SECRET = 'test-bridge-secret-not-a-real-credential';

test('assertion round-trips and binds the account to its sandbox', async () => {
  const assertion = await mintAccountAssertion(SECRET, 'acct_1');
  const identity = await verifyAccountAssertion(SECRET, assertion);
  assert.equal(identity.accountId, 'acct_1');
  assert.equal(identity.sandboxId, await sandboxIdForAccount('acct_1'));
  assert.notEqual(identity.sandboxId, await sandboxIdForAccount('acct_2'));
});

test('forged, expired and cross-account assertions are rejected', async () => {
  const assertion = await mintAccountAssertion(SECRET, 'acct_1');
  await assert.rejects(verifyAccountAssertion('wrong-secret', assertion),
    (error) => error.code === 'sandbox_assertion_invalid');
  const expired = await mintAccountAssertion(SECRET, 'acct_1', { nowSeconds: 1000, ttlSeconds: 10 });
  await assert.rejects(verifyAccountAssertion(SECRET, expired, { nowSeconds: 2000 }),
    (error) => error.code === 'sandbox_assertion_expired');
  // A validly signed assertion that names another account's sandbox fails.
  const cross = await mintAccountAssertion(SECRET, 'acct_1', {
    sandboxId: await sandboxIdForAccount('acct_2'),
  });
  await assert.rejects(verifyAccountAssertion(SECRET, cross),
    (error) => error.code === 'sandbox_assertion_sandbox_mismatch');
  await assert.rejects(verifyAccountAssertion(SECRET, ''),
    (error) => error.code === 'sandbox_assertion_invalid');
});

function fakeStub() {
  const calls = [];
  return {
    calls,
    health: async () => ({ exec: true, pty: true, files: true, container_running: false }),
    exec: async (input) => { calls.push(['exec', input]); return { exitCode: 0, stdout: 'hi\n', stderr: '' }; },
    writeFile: async (path, content) => { calls.push(['writeFile', path, content]); },
    readFile: async (path) => { calls.push(['readFile', path]); return 'contents'; },
    fetch: async (request) => { calls.push(['terminal', request.url]); return new Response(null, { status: 101 }); },
  };
}

function handlerFor(stub, seen) {
  return createSandboxHandler({
    secret: () => SECRET,
    getStub: (env, sandboxId) => { seen.push(sandboxId); return stub; },
  });
}

test('handler requires an assertion on every route including health', async () => {
  const seen = [];
  const handle = handlerFor(fakeStub(), seen);
  for (const path of ['/health', '/exec', '/files', '/terminal']) {
    const response = await handle(new Request(`https://sandbox.internal${path}`), {});
    assert.equal(response.status, 401, path);
  }
  assert.deepEqual(seen, []);
});

test('health, exec and files route to the account sandbox only', async () => {
  const stub = fakeStub();
  const seen = [];
  const handle = handlerFor(stub, seen);
  const headers = { 'x-agentsam-account-assertion': await mintAccountAssertion(SECRET, 'acct_9') };

  const health = await handle(new Request('https://sandbox.internal/health', { headers }), {});
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.exec, true);
  assert.equal(healthBody.sandbox_id, await sandboxIdForAccount('acct_9'));

  const exec = await handle(new Request('https://sandbox.internal/exec', {
    method: 'POST', headers, body: JSON.stringify({ command: 'echo hi' }),
  }), {});
  assert.equal(exec.status, 200);
  assert.deepEqual(stub.calls[0][1].argv, ['bash', '-lc', 'echo hi']);

  const write = await handle(new Request('https://sandbox.internal/files', {
    method: 'POST', headers, body: JSON.stringify({ path: 'notes/a.txt', content: 'x' }),
  }), {});
  assert.equal(write.status, 200);
  assert.equal(stub.calls[1][1], '/workspace/notes/a.txt');

  const escape = await handle(new Request('https://sandbox.internal/files', {
    method: 'POST', headers, body: JSON.stringify({ path: '/etc/passwd', content: 'x' }),
  }), {});
  assert.equal(escape.status, 400);
  assert.ok(seen.every((id) => id === healthBody.sandbox_id));
});

test('exec input rejects credential-shaped env and outside-workspace cwd', () => {
  assert.equal(normalizeExecInput({ command: 'ls', env: { API_KEY: 'x' } }).error,
    'sandbox_env_key_forbidden');
  assert.equal(normalizeExecInput({ command: 'ls', cwd: '/etc' }).error,
    'sandbox_cwd_outside_workspace');
  assert.equal(normalizeExecInput({}).error, 'sandbox_command_required');
  assert.equal(workspacePath('../etc/passwd'), null);
  assert.equal(workspacePath('a/../b.txt'), '/workspace/b.txt');
});

test('terminal frames: resize is control, keystrokes are input', () => {
  assert.deepEqual(parseTerminalClientFrame('{"type":"resize","cols":120,"rows":40}'),
    { kind: 'resize', cols: 120, rows: 40 });
  assert.equal(new TextDecoder().decode(parseTerminalClientFrame('ls\r').bytes), 'ls\r');
  assert.equal(sanitizeTerminalSession('My Session.1'), 'my-session-1');
  assert.equal(sanitizeTerminalSession(''), 'main');
});
