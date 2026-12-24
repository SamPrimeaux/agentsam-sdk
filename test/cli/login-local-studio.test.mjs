import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authenticateViaLocalStudio } from '../../src/lib/auth.js';
import { runLogin } from '../../src/commands/account-auth.js';
import { readAccountSession } from '../../src/lib/account-session.js';
import { collectWhoami } from '../../src/commands/whoami.js';

const b64u = (buf) => buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

/** A stand-in Local Studio host speaking the real native-handoff contract. */
async function fakeStudio() {
  const handoffs = new Map();
  const seen = { startUrl: null, bearerOnMe: null, exchangeBody: null };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (['/api/oauth/google/start', '/api/oauth/github/start'].includes(url.pathname)) {
      seen.startUrl = url;
      const redirect = new URL(url.searchParams.get('native_redirect'));
      const code = 'handoff-' + handoffs.size;
      handoffs.set(code, url.searchParams.get('native_challenge'));
      redirect.searchParams.set('handoff', code);
      redirect.searchParams.set('flow_id', 'af_fixture_flow');
      res.writeHead(302, { location: redirect.toString() }); return res.end();
    }
    if (url.pathname === '/api/oauth/native/exchange' && req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      const { handoff, code_verifier } = JSON.parse(raw);
      seen.exchangeBody = JSON.parse(raw);
      const challenge = handoffs.get(handoff); handoffs.delete(handoff);
      const ok = challenge && b64u(createHash('sha256').update(code_verifier, 'ascii').digest()) === challenge;
      res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(ok
        ? { ok: true, session_id: 'sess_fixture', account_id: 'au_fixture', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'usr_1', email: 'user@example.test' } }
        : { ok: false, error: 'pkce_verification_failed' }));
    }
    if (url.pathname === '/api/auth/me') {
      seen.bearerOnMe = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, user: { id: 'usr_1', email: 'user@example.test' } }));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => server.close(r)) };
}

test('agentsam login uses the Local Studio native handoff and preserves the host-bound browser session', async () => {
  const studio = await fakeStudio();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-login-'));
  try {
    const session = await authenticateViaLocalStudio({
      home, env: {}, studioHost: studio.origin, loginProvider: 'google',
      // Stand in for the browser: follow the start URL, which redirects to the CLI loopback listener.
      promptToOpenUrlImpl: async (url) => { setTimeout(() => { fetch(url).catch(() => {}); }, 20); },
      timeoutMs: 5000,
    });
    assert.equal(session.session_id, 'sess_fixture');
    assert.equal(session.access_token, null);
    assert.equal(session.host_origin, studio.origin);
    // Google lane login captures the one account, au_*.
    assert.equal(session.account_id, 'au_fixture');
    assert.equal(readAccountSession({ home }).account_id, 'au_fixture');
    assert.equal(studio.seen.startUrl.searchParams.get('client'), 'native');
    assert.equal(studio.seen.startUrl.searchParams.get('client_id'), 'agentsam-cli');
    assert.match(studio.seen.startUrl.searchParams.get('device_id'), /^[0-9a-f-]{36}$/i);
    assert.ok(studio.seen.startUrl.searchParams.get('device_name'));
    assert.ok(studio.seen.startUrl.searchParams.get('platform'));
    assert.ok(studio.seen.startUrl.searchParams.get('os_version'));
    assert.ok(studio.seen.startUrl.searchParams.get('app_version'));
    assert.equal(studio.seen.startUrl.searchParams.get('sdk_version'), studio.seen.startUrl.searchParams.get('app_version'));
    assert.equal(studio.seen.startUrl.searchParams.get('auth_method'), 'oauth');
    assert.equal(studio.seen.exchangeBody.flow_id, 'af_fixture_flow');
    assert.equal(studio.seen.exchangeBody.client_id, 'agentsam-cli');
    assert.equal(studio.seen.exchangeBody.device_id, studio.seen.startUrl.searchParams.get('device_id'));
    assert.match(studio.seen.startUrl.searchParams.get('native_redirect'), /^http:\/\/127\.0\.0\.1:\d+\//);
    assert.equal(readAccountSession({ home }).host_origin, studio.origin);

    // whoami resolves identity from the session's own host, not a platform issuer.
    const who = await collectWhoami({
      home, env: {}, discoverRemote: false,
      // Identity context is read from the session host.
      contextLoader: async (token) => {
        assert.equal(token, 'sess_fixture');
        return {
          auth_type: 'local_studio_session',
          user_id: 'usr_1',
          account_id: 'acct_1',
          email: 'user@example.test',
          token_permissions: [],
        };
      },
    });
    assert.equal(who.active_auth?.kind, 'agentsam_local_studio_session');
    assert.equal(who.identity?.user_id, 'usr_1');
    assert.equal(who.account?.id, 'acct_1');
  } finally {
    await studio.close(); fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a rejected PKCE exchange fails login and stores no session', async () => {
  const studio = await fakeStudio();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-login-'));
  try {
    await assert.rejects(authenticateViaLocalStudio({
      home, env: {}, studioHost: studio.origin, loginProvider: 'google', timeoutMs: 5000,
      promptToOpenUrlImpl: async (url) => { setTimeout(() => { fetch(url).catch(() => {}); }, 20); },
      fetchImpl: (u, init) => fetch(u, { ...init, body: JSON.stringify({ ...JSON.parse(init.body), code_verifier: 'wrong' }) }),
    }), /native_exchange_failed: pkce_verification_failed/);
    assert.equal(readAccountSession({ home }), null);
  } finally {
    await studio.close(); fs.rmSync(home, { recursive: true, force: true });
  }
});

test('an invalid --host is rejected before anything opens', async () => {
  await assert.rejects(authenticateViaLocalStudio({ env: {}, studioHost: 'not a url', loginProvider: 'google' }), /local_studio_host_invalid/);
});


test('runLogin does not report success until the newly saved native session verifies against account context', async () => {
  const studio = await fakeStudio();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-login-'));
  let output = '';
  try {
    await assert.rejects(runLogin(['--google', '--host=' + studio.origin], {
      home,
      env: {},
      write: (value) => { output += value; },
      promptToOpenUrlImpl: async (url) => { setTimeout(() => { fetch(url).catch(() => {}); }, 20); },
      contextLoader: async () => {
        throw Object.assign(new Error('Unauthorized'), { status: 401, endpoint: '/api/sdk/context' });
      },
    }), (error) => {
      assert.equal(error.code, 'login_session_verification_failed');
      assert.equal(error.stage, 'account_context_verification');
      assert.match(error.message, /HTTP 401 from \/api\/sdk\/context/);
      return true;
    });
    assert.equal(readAccountSession({ home })?.session_id, 'sess_fixture');
    assert.doesNotMatch(output, /AgentSam login session verified/);
  } finally {
    await studio.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('runLogin verifies its new session even when AGENTSAM_API_KEY has higher precedence', async () => {
  const studio = await fakeStudio();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-login-'));
  let output = '';
  const seenTokens = [];
  try {
    const status = await runLogin(['--google', '--host=' + studio.origin], {
      home,
      env: { AGENTSAM_API_KEY: 'aak_test_key' },
      write: (value) => { output += value; },
      promptToOpenUrlImpl: async (url) => { setTimeout(() => { fetch(url).catch(() => {}); }, 20); },
      contextLoader: async (token) => {
        seenTokens.push(token);
        if (token === 'sess_fixture') {
          return { auth_type: 'local_studio_session', user_id: 'usr_1', account_id: 'acct_1', email: 'user@example.test' };
        }
        throw Object.assign(new Error('API key rejected'), { status: 401, endpoint: '/api/sdk/context' });
      },
      discoverRemote: false,
    });
    assert.deepEqual(seenTokens, ['sess_fixture', 'aak_test_key']);
    assert.equal(status.login.session_verified, true);
    assert.equal(status.login.session_kind, 'agentsam_local_studio_session');
    assert.equal(status.login.api_key_shadows_session, true);
    assert.equal(status.active_auth.kind, 'agentsam_api_key');
    assert.equal(status.active_auth.valid, false);
    assert.match(output, /AgentSam login session verified/);
    assert.match(output, /The account request selected agentsam_api_key/);
    assert.match(output, /saved and independently verified; not currently authoritative/);
    assert.match(output, /rejected/);
  } finally {
    await studio.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test('GitHub CLI login traverses the real loopback socket and verifies its new host-bound account session', async () => {
  const studio = await fakeStudio();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-github-login-'));
  try {
    let callbackPort;
    const status = await runLogin(['--github', '--host=' + studio.origin], {
      home, env: {}, write: () => {}, discoverRemote: false,
      promptToOpenUrlImpl: async (url) => {
        const redirect = new URL(new URL(url).searchParams.get('native_redirect'));
        assert.equal(redirect.hostname, '127.0.0.1');
        callbackPort = Number(redirect.port);
        assert.ok(callbackPort > 0);
        // Exercise the real HTTP listener with a stray probe before consent.
        assert.equal((await fetch(redirect.origin + redirect.pathname + '?state=wrong')).status, 400);
        const response = await fetch(url);
        assert.equal(response.status, 200);
      },
      contextLoader: async token => {
        assert.equal(token, 'sess_fixture');
        return { auth_type: 'local_studio_session', user_id: 'usr_1', account_id: 'acct_1', email: 'user@example.test' };
      },
      timeoutMs: 5000,
    });
    assert.equal(studio.seen.startUrl.pathname, '/api/oauth/github/start');
    assert.equal(studio.seen.exchangeBody.handoff, 'handoff-0');
    assert.equal(b64u(createHash('sha256').update(studio.seen.exchangeBody.code_verifier, 'ascii').digest()), studio.seen.startUrl.searchParams.get('native_challenge'));
    assert.equal(status.login.session_verified, true);
    assert.equal(readAccountSession({ home }).host_origin, studio.origin);
    await assert.rejects(fetch('http://127.0.0.1:' + callbackPort + '/callback'), /fetch failed/);
  } finally { await studio.close(); fs.rmSync(home, { recursive: true, force: true }); }
});
