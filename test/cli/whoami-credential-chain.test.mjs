import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { saveAccountSession } from '../../src/lib/account-session.js';
import { collectWhoami } from '../../src/commands/whoami.js';

const ORIGIN = 'https://studio.example';
function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-chain-'));
  saveAccountSession({ access_token: 'oauth_good', host_origin: ORIGIN, expires_in: 3600, user_id: 'au_1' }, { home: dir });
  return dir;
}
const ctx = { authenticated: true, auth_type: 'browser_oauth', account: { id: 'au_1' }, identity: { email: 'a@b.c' }, tokenPermissions: [] };
const base = (h, fetchImpl) => ({
  home: h, env: { AGENTSAM_API_KEY: 'aak_rejected_key_000000000000000000' }, fetchImpl,
  offline: false, discoverRemote: false, localTerminal: {}, capabilities: {},
  cloudflareProbe: async () => ({}), runtimeProbe: async () => ({}),
});

test('a rejected env API key is reported rejected and never replaced by the stored login', async () => {
  const h = home();
  const seen = [];
  const fetchImpl = async (_u, init) => {
    seen.push(String(init.headers.authorization));
    return init.headers.authorization.includes('aak_') ? new Response('{}', { status: 401 }) : new Response(JSON.stringify(ctx), { status: 200 });
  };
  const status = await collectWhoami(base(h, fetchImpl));
  assert.equal(status.authenticated, false);
  assert.equal(status.active_auth.kind, 'agentsam_api_key');
  assert.equal(status.active_auth.valid, false);
  assert.equal(status.credential_chain, undefined);
  assert.ok(seen.length > 0 && seen.every((value) => value.includes('aak_')), 'the stored session token must never be presented for a key request');
  assert.match(status.active_auth.next, /separate credential/);
});

test('the stored login stays independently selectable while an API key is set', async () => {
  const h = home();
  const fetchImpl = async (_u, init) => init.headers.authorization.includes('oauth_good')
    ? new Response(JSON.stringify(ctx), { status: 200 }) : new Response('{}', { status: 401 });
  const status = await collectWhoami({ ...base(h, fetchImpl), credentialRole: 'session' });
  assert.equal(status.authenticated, true);
  assert.equal(status.active_auth.kind, 'agentsam_browser_oauth');
});

test('a network failure never marks the API key invalid', async () => {
  const h = home();
  const fetchImpl = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
  const status = await collectWhoami(base(h, fetchImpl));
  assert.equal(status.authenticated, false);
  assert.equal(status.active_auth.reachability, 'unreachable');
  assert.notEqual(status.api_key.valid, false);
  assert.match(status.active_auth.error, /ENOTFOUND/);
});

import { describeNetworkError } from '../../src/lib/auth.js';
test('network errors surface the underlying cause and are marked transport', () => {
  const wrapped = describeNetworkError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }), 'https://x.example');
  assert.equal(wrapped.code, 'network_unreachable');
  assert.equal(wrapped.transport, true);
  assert.match(wrapped.message, /ECONNRESET/);
});

import { createAuthorizedAgentControlClient } from '../../src/acp/client.js';
import { buildReauthFailure } from '../../src/remote-control/reauth.js';

test('reauth failure carries what was rejected and a sign-in link, never credential values', () => {
  const r = buildReauthFailure({ rejected: [{ kind: 'agentsam_api_key', source: 'environment', status: 401 }] });
  assert.equal(r.code, 'reauthentication_required');
  assert.equal(r.login_url, 'https://agentsam.inneranimalmedia.com/auth/login?next=/admin/agentsam');
  assert.equal(r.rejected[0].kind, 'agentsam_api_key');
  const app = buildReauthFailure({ rejected: [], hostOrigin: 'https://studio.example' });
  assert.equal(app.login_url, 'https://studio.example/auth/login?next=/admin/agentsam');
  assert.match(r.message, /agentsam login/);
});

test('ACP: a revoked stored session is refreshed once; if still rejected the error carries the sign-in link', async () => {
  let refreshed = 0;
  const fetchImpl = async (_u, init) => init.headers.get('authorization') === 'Bearer fresh_tok'
    ? new Response('{"ok":true}', { status: 200 }) : new Response('{}', { status: 401 });
  const resolveAuthority = async (o) => o.forceRefresh ? (refreshed += 1, { value: 'fresh_tok' }) : { value: 'stale_tok', kind: 'agentsam_browser_oauth' };
  const ok = await createAuthorizedAgentControlClient({ url: 'https://studio.example', env: {}, fetchImpl, resolveAuthority });
  assert.deepEqual(await ok.getRun('r'), { ok: true });
  assert.equal(refreshed, 1);
  const dead = await createAuthorizedAgentControlClient({ url: 'https://studio.example', env: {}, fetchImpl: async () => new Response('{}', { status: 401 }), resolveAuthority: async () => ({ value: 'x', kind: 'agentsam_browser_oauth' }) });
  await assert.rejects(dead.getRun('r'), (e) => e.reauth?.login_url === 'https://studio.example/auth/login?next=/admin/agentsam' && /Sign in again/.test(e.message));
});

test('ACP: a rejected API key is not swapped for the stored session', async () => {
  const presented = [];
  const fetchImpl = async (_u, init) => { presented.push(init.headers.get('authorization')); return new Response('{}', { status: 401 }); };
  const resolveAuthority = async (o) => o.credentialRole === 'session' ? { value: 'session_tok' } : { value: 'aak_key', kind: 'agentsam_api_key' };
  const client = await createAuthorizedAgentControlClient({ url: 'https://studio.example', env: {}, fetchImpl, resolveAuthority });
  await assert.rejects(client.getRun('r'), (e) => e.status === 401 && e.reauth?.rejected?.[0]?.kind === 'agentsam_api_key');
  assert.deepEqual(presented, ['Bearer aak_key']);
});
