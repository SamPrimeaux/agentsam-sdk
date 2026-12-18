import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createLoopbackCallbackListener } from '../src/lib/auth.js';

describe('loopback OAuth callback', () => {
  it('settles waitForCallback when browser hits success page', async () => {
    const state = 'test_state_abc';
    const listener = await createLoopbackCallbackListener({
      state,
      host: '127.0.0.1',
      timeoutMs: 5_000,
    });
    try {
      const wait = listener.waitForCallback();
      const port = new URL(listener.redirectUri).port;
      const res = await fetch(
        `http://127.0.0.1:${port}/callback?state=${state}&code=auth_code_xyz`,
      );
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /Authorization response received/);
      const callback = await wait;
      assert.equal(callback.code, 'auth_code_xyz');
      assert.equal(callback.state, state);
    } finally {
      await listener.close();
    }
  });

  it('does not settle on code-less probe so a later redirect can succeed', async () => {
    const state = 'test_state_probe';
    const listener = await createLoopbackCallbackListener({
      state,
      host: '127.0.0.1',
      timeoutMs: 5_000,
    });
    try {
      const wait = listener.waitForCallback();
      const port = new URL(listener.redirectUri).port;
      const probe = await fetch(`http://127.0.0.1:${port}/callback?state=${state}`);
      assert.equal(probe.status, 400);
      const res = await fetch(
        `http://127.0.0.1:${port}/callback?state=${state}&code=real_code`,
      );
      assert.equal(res.status, 200);
      const callback = await wait;
      assert.equal(callback.code, 'real_code');
    } finally {
      await listener.close();
    }
  });
});


describe('native loopback resilience', () => {
  it('ignores wrong-state and HEAD probes without consuming the valid callback', async () => {
    const listener = await createLoopbackCallbackListener({ state: 'expected', timeoutMs: 1000 });
    try {
      const wait = listener.waitForCallback();
      assert.equal((await fetch(listener.redirectUri + '?state=wrong&handoff=bogus')).status, 400);
      assert.equal((await fetch(listener.redirectUri + '?state=expected&handoff=bogus', { method: 'HEAD' })).status, 405);
      assert.equal((await fetch(listener.redirectUri + '?state=expected&handoff=valid&flow_id=test')).status, 200);
      assert.deepEqual(await wait, { handoff: 'valid', state: 'expected', flowId: 'test', mode: 'native_handoff' });
    } finally { await listener.close(); }
  });

  it('starts the timeout when the caller waits, not while the browser prompt is displayed', async () => {
    const listener = await createLoopbackCallbackListener({ state: 'expected', timeoutMs: 30 });
    try {
      await new Promise(resolve => setTimeout(resolve, 60));
      const response = await fetch(listener.redirectUri + '?state=expected&handoff=valid');
      assert.equal(response.status, 200);
      assert.equal((await listener.waitForCallback()).handoff, 'valid');
    } finally { await listener.close(); }
  });

  it('reports matching consent denial rather than hanging or creating a session', async () => {
    const listener = await createLoopbackCallbackListener({ state: 'expected', timeoutMs: 1000 });
    try {
      // The browser can finish even before waitForCallback is invoked.
      assert.equal((await fetch(listener.redirectUri + '?state=expected&error=provider_denied')).status, 400);
      await assert.rejects(listener.waitForCallback(), /provider_denied/);
    } finally { await listener.close(); }
  });

  it('rejects non-loopback listener hosts', async () => {
    await assert.rejects(createLoopbackCallbackListener({ state: 'expected', host: '0.0.0.0' }), /oauth_loopback_host_invalid/);
  });
});
