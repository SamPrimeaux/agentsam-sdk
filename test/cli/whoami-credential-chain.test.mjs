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

test('a 401 on the env API key falls through to the stored login for the same account', async () => {
  const h = home();
  const fetchImpl = async (_u, init) => init.headers.authorization.includes('aak_')
    ? new Response('{}', { status: 401 })
    : new Response(JSON.stringify(ctx), { status: 200 });
  const status = await collectWhoami(base(h, fetchImpl));
  assert.equal(status.authenticated, true);
  assert.equal(status.credential_chain[0].outcome, 'rejected');
  assert.equal(status.credential_chain[1].outcome, 'accepted');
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
import { buildReauthFailure } from '../../src/lib/reauth.js';

test('reauth failure carries what was rejected and a sign-in link, never credential values', () => {
  const r = buildReauthFailure({ rejected: [{ kind: 'agentsam_api_key', source: 'environment', status: 401 }], env: { IAM_OAUTH_ISSUER: 'https://id.example' } });
  assert.equal(r.code, 'reauthentication_required');
  assert.equal(r.login_url, 'https://agentsam.inneranimalmedia.com/auth/login?next=/agentsam');
  assert.equal(r.rejected[0].kind, 'agentsam_api_key');
  const app = buildReauthFailure({ rejected: [], env: {}, hostOrigin: 'https://agentsam.inneranimalmedia.com' });
  assert.equal(app.login_url, 'https://agentsam.inneranimalmedia.com/auth/login?next=/agentsam');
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
  const dead = await createAuthorizedAgentControlClient({ url: 'https://studio.example', env: { IAM_OAUTH_ISSUER: 'https://id.example' }, fetchImpl: async () => new Response('{}', { status: 401 }), resolveAuthority: async () => ({ value: 'x', kind: 'agentsam_browser_oauth' }) });
  await assert.rejects(dead.getRun('r'), (e) => e.reauth?.login_url === 'https://studio.example/auth/login?next=/agentsam' && /Sign in again/.test(e.message));
});
