import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { saveAccountSession } from '../src/lib/account-session.js';
import { createLocalSession } from '../src/lib/local-sessions.js';
import { collectWhoami } from '../src/commands/whoami.js';
import { runResume } from '../src/commands/resume.js';

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-ux-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test('whoami validates persisted IAM browser identity while never returning account or provider secrets', async t => {
  const home = tempHome(t);
  saveAccountSession({ access_token: 'browser_session_do_not_print', user_id: 'au_local' }, { home });
  const envDir = path.join(home, '.agentsam', 'env.d');
  fs.mkdirSync(envDir, { recursive: true });
  const openaiFile = path.join(envDir, 'openai.env');
  fs.writeFileSync(openaiFile, 'OPENAI_API_KEY=sk-never-print-this\n', { mode: 0o600 });
  if (process.platform !== 'win32') fs.chmodSync(openaiFile, 0o600);

  const status = await collectWhoami({
    env: {}, home,
    contextLoader: async token => {
      assert.equal(token, 'browser_session_do_not_print');
      return {
        user_id: 'au_server', account_id: 'acct_server', email: 'dev@example.test',
        cloudflare: { ok: true }, byok: { openai: { configured: true, masked: 'secret' } },
        terminal: {
          available: true,
          instances: [{
            id: 'inst_1',
            name: 'Mac',
            provider: 'local',
            last_seen_at: 1789716970,
            metadata_json: 'secret',
          }],
          connections: [{
            id: 'conn_1',
            instance_id: 'inst_1',
            name: 'Tunnel',
            is_active: true,
            is_default: true,
            transport_provider: 'cloudflare_tunnel',
            endpoint_url: 'wss://localpty.example.test/terminal',
            last_seen_at: 1789716970,
          }],
        },
      };
    },
  });
  assert.equal(status.authenticated, true);
  assert.equal(status.identity.account_id, 'acct_server');
  assert.equal(status.active_auth.source, 'agentsam_browser_oauth');
  assert.equal(status.active_auth.kind, 'agentsam_browser_oauth');
  assert.equal(status.provider_credentials.find(row => row.provider === 'openai').configured, true);
  assert.equal(status.provider_credentials.find(row => row.provider === 'openai').owner_account_id, 'acct_server');
  assert.equal(status.provider_credentials.find(row => row.provider === 'openai').account_id, 'acct_server');
  assert.equal(status.identity.email, 'dev@example.test');
  assert.equal(status.terminal.connections[0].id, 'conn_1');
  assert.equal(status.terminal.connections[0].connection_id, 'conn_1');
  assert.equal(status.terminal.connections[0].public_url, 'wss://localpty.example.test/terminal');
  assert.match(status.terminal.connections[0].last_seen_at_iso || '', /^2026-/);
  const serialized = JSON.stringify(status);
  assert.doesNotMatch(serialized, /browser_session_do_not_print|sk-never-print-this|masked|metadata_json/);
});

test('whoami sends the exact authority returned by the resolver to the default context loader', async t => {
  const home = tempHome(t);
  let request = null;
  const status = await collectWhoami({
    env: { IAM_OAUTH_ISSUER: 'https://iam.example.test' },
    home,
    authorityLoader: async () => ({
      value: 'resolved_authority_token',
      kind: 'browser_oauth',
      source: 'test_authority',
    }),
    fetchImpl: async (url, init) => {
      if (!request) request = { url, init };
      return {
        ok: true,
        status: 200,
        json: async () => ({ authenticated: true, user_id: 'au_server', account_id: 'acct_server' }),
      };
    },
  });
  assert.equal(String(request.url), 'https://agentsam.inneranimalmedia.com/api/sdk/context?include=capabilities');
  assert.equal(request.init.headers.authorization, 'Bearer resolved_authority_token');
  assert.equal(status.authenticated, true);
  assert.equal(status.identity.account_id, 'acct_server');
});

test('whoami uses a valid browser session when a stale environment API key is invalid', async t => {
  const home = tempHome(t);
  saveAccountSession({ access_token: 'browser_session_do_not_print', user_id: 'au_local' }, { home });
  const status = await collectWhoami({
    env: { AGENTSAM_API_KEY: 'stale-invalid-key' },
    home,
    contextLoader: async token => {
      assert.equal(token, 'browser_session_do_not_print');
      return { user_id: 'au_server', account_id: 'acct_server' };
    },
  });
  assert.equal(status.authenticated, true);
  assert.equal(status.active_auth.kind, 'agentsam_browser_oauth');
  assert.equal(status.api_key.valid, false);
  assert.equal(status.api_key.error, 'invalid_api_key_prefix');
});

test('whoami refreshes an expired browser session before validating IAM context', async t => {
  const home = tempHome(t);
  const nowMs = Date.now();
  saveAccountSession({
    access_token: 'expired_browser_token',
    refresh_token: 'refresh_token',
    expires_in: 1,
  }, { home, nowMs: nowMs - 120_000 });
  let refreshed = 0;
  const status = await collectWhoami({
    env: {},
    home,
    nowMs,
    refreshImpl: async ({ session }) => {
      refreshed += 1;
      return { ...session, access_token: 'fresh_browser_token', expires_at: new Date(nowMs + 3_600_000).toISOString() };
    },
    contextLoader: async token => {
      assert.equal(token, 'fresh_browser_token');
      return { user_id: 'au_server', account_id: 'acct_server' };
    },
  });
  assert.equal(refreshed, 1);
  assert.equal(status.authenticated, true);
  assert.equal(status.active_auth.kind, 'agentsam_browser_oauth');
});

test('resume restores saved cwd and session through the canonical shell runtime', async t => {
  const home = tempHome(t);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-resume-project-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const session = createLocalSession({ cwd, title: 'Run wrangler whoami', model_key: 'openai:gpt-6-astra' }, { home });
  let called = null;
  const restored = await runResume([session.id], {
    home, cwd,
    write() {},
    runShellImpl: async (argv, options) => { called = { argv, options }; },
  });
  assert.equal(restored.id, session.id);
  assert.deepEqual(called.argv, []);
  assert.equal(called.options.cwd, cwd);
  assert.equal(called.options.session.id, session.id);
});
