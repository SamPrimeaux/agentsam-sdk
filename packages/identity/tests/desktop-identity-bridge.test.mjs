import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

test('native auth portal forwards email MFA and notifies the shell only after code completion', async () => {
  const source = await readFile(new URL('../src/frontend/auth-portal/shared/desktop-identity-bridge.js', import.meta.url), 'utf8');
  const calls = [], messages = [];
  const window = {
    location: { href: 'https://studio.test/auth/login' },
    fetch: async () => { throw Error('unexpected network fetch'); },
    parent: { postMessage: (message) => messages.push(message) },
    addEventListener() {},
    __TAURI__: { core: { invoke: async (command, args) => {
      assert.equal(command, 'identity_bridge');
      const request = JSON.parse(args.requestJson);
      calls.push(request);
      if (request.op === 'login') return JSON.stringify({ ok: true, mfa_required: true, challenge: 'challenge_1' });
      assert.equal(request.op, 'two_factor');
      return JSON.stringify(request.code === '123456' ? { ok: true, user: { id: 'guest' } } : { ok: false, error: 'invalid_code' });
    } } },
  };
  vm.runInNewContext(source, { window, URL, Response });
  const call = async (path, body) => (await window.fetch('https://studio.test' + path, { body: JSON.stringify(body) })).json();
  const login = await call('/api/auth/login', { email: 'guest@example.test', password: 'secret' });
  assert.equal(login.mfa_required, true);
  assert.equal(login.challenge, 'challenge_1');
  assert.equal(messages.length, 0);
  assert.equal((await call('/api/auth/two-factor', { challenge: login.challenge, code: '000000' })).ok, false);
  assert.equal(messages.length, 0);
  assert.equal((await call('/api/auth/two-factor', { challenge: login.challenge, code: '123456' })).ok, true);
  assert.equal(calls.at(-1).challenge, 'challenge_1');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].authenticated, true);
});
