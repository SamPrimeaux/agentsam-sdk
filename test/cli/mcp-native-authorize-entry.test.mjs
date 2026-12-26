import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authenticateViaBrowser } from '../../src/lib/auth.js';
import { readAccountSession } from '../../src/lib/account-session.js';

const RESOURCE = 'https://mcp.inneranimalmedia.com/mcp';

test('native MCP connection enters canonical IAM authorize endpoint, not long nested login?next', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-oauth-entry-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let browserUrl = null;
  let codeExchange = null;
  const grant = await authenticateViaBrowser({
    home,
    env: {},
    scope: 'openid mcp:tools',
    resource: RESOURCE,
    saveSession: false,
    promptToOpenUrlImpl: async url => {
      browserUrl = new URL(url);
      assert.equal(browserUrl.origin, 'https://inneranimalmedia.com');
      assert.equal(browserUrl.pathname, '/api/oauth/authorize');
      assert.equal(browserUrl.searchParams.has('next'), false);
      assert.equal(browserUrl.searchParams.get('resource'), RESOURCE);
      assert.equal(browserUrl.searchParams.get('client_id'), 'iam_cli_agentsam');
      const redirect = new URL(browserUrl.searchParams.get('redirect_uri'));
      assert.equal(redirect.hostname, '127.0.0.1');
      redirect.searchParams.set('code', 'test-code');
      redirect.searchParams.set('state', browserUrl.searchParams.get('state'));
      const callback = await fetch(redirect.href);
      assert.equal(callback.status, 200);
    },
    fetchImpl: async (url, opts) => {
      codeExchange = { url, body: new URLSearchParams(opts.body) };
      return { ok: true, json: async () => ({ access_token: 'mcp-fixture', scope: 'openid mcp:tools' }) };
    },
  });
  assert.equal(grant.access_token, 'mcp-fixture');
  assert.equal(codeExchange.body.get('resource'), RESOURCE);
  assert.equal(codeExchange.body.get('grant_type'), 'authorization_code');
  assert.equal(codeExchange.url, 'https://inneranimalmedia.com/api/oauth/token');
  assert.equal(fs.existsSync(path.join(home, '.agentsam', 'auth', 'session.json')), false);
});

test('ordinary Google CLI login enters the configured installation, not IAM', async () => {
  let received;
  await assert.rejects(authenticateViaBrowser({
    loginProvider: 'google',
    studioHost: 'https://studio.example.test',
    promptToOpenUrlImpl: async url => { received = new URL(url); throw new Error('test_url_captured'); },
  }), /test_url_captured/);
  assert.equal(received.origin, 'https://studio.example.test');
  assert.equal(received.pathname, '/api/oauth/google/start');
  assert.equal(received.searchParams.get('client'), 'native');
  assert.ok(received.searchParams.get('native_challenge'));
  assert.ok(received.searchParams.get('native_redirect'));
});

test('inneranimalmedia account login goes through the installation and yields its session', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-provider-login-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let exchangeUrl = null;
  const session = await authenticateViaBrowser({
    home,
    env: {},
    loginProvider: 'inneranimalmedia',
    studioHost: 'https://studio.example.test',
    promptToOpenUrlImpl: async url => {
      const start = new URL(url);
      assert.equal(start.origin, 'https://studio.example.test');
      assert.equal(start.pathname, '/api/oauth/inneranimalmedia/start');
      assert.equal(start.searchParams.get('client'), 'native');
      const redirect = new URL(start.searchParams.get('native_redirect'));
      redirect.searchParams.set('handoff', 'handoff-fixture');
      const callback = await fetch(redirect.href);
      assert.equal(callback.status, 200);
    },
    fetchImpl: async url => {
      exchangeUrl = url;
      return { ok: true, status: 200, json: async () => ({ ok: true, session_id: 'sess_fixture', account_id: 'au_fixture' }) };
    },
  });
  assert.equal(exchangeUrl, 'https://studio.example.test/api/oauth/native/exchange');
  assert.equal(session.session_id, 'sess_fixture');
  assert.equal(readAccountSession({ home }).host_origin, 'https://studio.example.test');
});
