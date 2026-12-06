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

test('an explicit inneranimalmedia login preserves the platform issuer entry route', async () => {
  let received;
  await assert.rejects(authenticateViaBrowser({
    loginProvider: 'inneranimalmedia',
    promptToOpenUrlImpl: async url => {
      received = new URL(url);
      throw new Error('test_url_captured');
    },
  }), /test_url_captured/);
  assert.equal(received.pathname, '/auth/login');
  const nested = new URL(received.searchParams.get('next'), received.origin);
  assert.equal(nested.pathname, '/api/oauth/authorize');
  assert.equal(nested.searchParams.has('resource'), false);
});


test('Explicit IAM account OAuth login exchanges PKCE code for a resource-independent identity bearer', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-account-oauth-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let tokenRequest = null;
  const session = await authenticateViaBrowser({
    home,
    env: {},
    loginProvider: 'inneranimalmedia',
    promptToOpenUrlImpl: async url => {
      const login = new URL(url);
      assert.equal(login.pathname, '/auth/login');
      assert.equal(login.searchParams.has('provider'), false);
      const authorize = new URL(login.searchParams.get('next'), login.origin);
      assert.equal(authorize.searchParams.get('client_id'), 'iam_cli_agentsam');
      assert.equal(authorize.searchParams.get('scope'), 'openid iam:profile');
      const redirect = new URL(authorize.searchParams.get('redirect_uri'));
      redirect.searchParams.set('code', 'google-auth-code');
      redirect.searchParams.set('state', authorize.searchParams.get('state'));
      const callback = await fetch(redirect.href);
      assert.equal(callback.status, 200);
    },
    fetchImpl: async (url, options) => {
      tokenRequest = { url, body: new URLSearchParams(options.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'iam_at_account_fixture',
          refresh_token: 'iam_rt_account_fixture',
          token_type: 'Bearer',
          scope: 'openid iam:profile',
          expires_in: 3600,
        }),
      };
    },
  });

  assert.equal(tokenRequest.url, 'https://inneranimalmedia.com/api/oauth/token');
  assert.equal(tokenRequest.body.get('grant_type'), 'authorization_code');
  assert.equal(tokenRequest.body.get('client_id'), 'iam_cli_agentsam');
  assert.ok(tokenRequest.body.get('code_verifier'));
  assert.equal(session.access_token, 'iam_at_account_fixture');
  assert.equal(session.refresh_token, 'iam_rt_account_fixture');
  assert.equal(session.client_id, 'iam_cli_agentsam');
  assert.equal(readAccountSession({ home }).access_token, 'iam_at_account_fixture');
  assert.notEqual(session.access_token, 'sess_fixture');
});
