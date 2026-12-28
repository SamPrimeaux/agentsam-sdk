import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { handleGitHubAppSettingsRequest } from './github-app-settings.js';
import {
  createGitHubAppJwt,
  getGitHubAppInfo,
  listGitHubAppRepositories,
  redeliverGitHubAppWebhookDelivery,
  resolveGitHubAppInstallationAccess,
  syncGitHubAppInstallations,
  syncGitHubWebhookRegistration,
} from './github-app-service.js';

const ACCOUNT_ID = 'au_test';
const PLUGIN_INSTALLATION_ID = 'pinst_github_test';
const APP_ID = '5151862';
const CLIENT_ID = 'Iv23likfrsHDFXHiiXAK';
const APP_INSTALLATION_ID = 179512083;
const USER_ACCESS_TOKEN = 'github-user-access-token';
const HOOK_ID = '690520449';
const WEBHOOK_ID = 'awh_github_test';
const ENDPOINT = 'https://agentsam.inneranimalmedia.com/api/webhooks/github';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE agentsam_plugins (
      id TEXT PRIMARY KEY, plugin_key TEXT NOT NULL, provider_key TEXT NOT NULL, plugin_kind TEXT NOT NULL
    );
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, instance_key TEXT,
      resource_scope_json TEXT NOT NULL DEFAULT '{}', config_json TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1, setup_status TEXT NOT NULL DEFAULT 'connected',
      health_status TEXT NOT NULL DEFAULT 'unknown', last_health_at INTEGER, last_healthy_at INTEGER,
      consecutive_failures INTEGER NOT NULL DEFAULT 0, last_error_code TEXT, last_error_message TEXT,
      updated_at INTEGER
    );
    CREATE TABLE agentsam_plugin_oauth_grants (
      id TEXT PRIMARY KEY, installation_id TEXT NOT NULL, account_id TEXT NOT NULL,
      provider_key TEXT NOT NULL, provider_account_id TEXT, client_id TEXT,
      grant_kind TEXT NOT NULL DEFAULT 'provider', revoked_at INTEGER,
      metadata_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER
    );
    CREATE TABLE agentsam_webhooks (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL,
      provider_webhook_id TEXT, provider_resource_id TEXT, endpoint_url TEXT,
      events_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending',
      last_verified_at_unix INTEGER, last_event_at_unix INTEGER, last_error_code TEXT,
      last_error_message TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', updated_at_unix INTEGER
    );
    CREATE TABLE code_repositories (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL,
      provider_repository_id TEXT, owner TEXT, name TEXT, repo_full_name TEXT,
      default_branch TEXT, source_uri TEXT, is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE agentsam_webhook_events (
      id TEXT PRIMARY KEY, account_id TEXT, provider TEXT NOT NULL, webhook_id TEXT,
      provider_event_id TEXT, event_id TEXT, event_type TEXT, status TEXT,
      signature_valid INTEGER NOT NULL DEFAULT 0, attempt_count INTEGER NOT NULL DEFAULT 1,
      error_code TEXT, error_message TEXT, received_at_unix INTEGER, processed_at_unix INTEGER,
      metadata_json TEXT NOT NULL DEFAULT '{}', headers_json TEXT NOT NULL DEFAULT '{}', payload_json TEXT
    );
    INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind)
      VALUES('plg_github_test','github','github','oauth');
    INSERT INTO agentsam_plugin_installations(
      id,account_id,plugin_id,instance_key,resource_scope_json,enabled,setup_status,health_status,updated_at
    ) VALUES(
      '${PLUGIN_INSTALLATION_ID}','${ACCOUNT_ID}','plg_github_test','samprimeaux',
      '{"provider_account_id":"SamPrimeaux","github_app_installations":[]}',1,'connected','unknown',1796500000
    );
    INSERT INTO agentsam_plugin_oauth_grants(
      id,installation_id,account_id,provider_key,provider_account_id,client_id,grant_kind,metadata_json,updated_at
    ) VALUES(
      'pgrant_github_test','${PLUGIN_INSTALLATION_ID}','${ACCOUNT_ID}','github','SamPrimeaux','${CLIENT_ID}',
      'provider','{"github_account_id":248626207,"oauth_client_id":"${CLIENT_ID}"}',1796500000
    );
    INSERT INTO agentsam_webhooks(
      id,account_id,provider,provider_webhook_id,provider_resource_id,endpoint_url,events_json,status,metadata_json,updated_at_unix
    ) VALUES(
      '${WEBHOOK_ID}','${ACCOUNT_ID}','github','${HOOK_ID}','${APP_ID}','${ENDPOINT}','[]','pending',
      '{"direction":"inbound","secret_source":"worker_env"}',1796500000
    );
  `);
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              const result = sqlite.prepare(sql).run(...args);
              return { meta: { changes: Number(result.changes || 0) } };
            },
            async first() { return sqlite.prepare(sql).get(...args) || null; },
            async all() { return { results: sqlite.prepare(sql).all(...args) }; },
          };
        },
      };
    },
  };
  return { sqlite, DB };
}

function keys() {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKey: pair.publicKey,
  };
}
function environment(DB, privateKey) {
  return {
    DB,
    GITHUB_APP_ID: APP_ID,
    GITHUB_CLIENT_ID: CLIENT_ID,
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_WEBHOOK_SECRET: 'test-github-webhook-secret',
  };
}
function verifyJwt(token, publicKey) {
  const [header, payload, signature] = token.split('.');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${header}.${payload}`);
  verifier.end();
  assert.equal(verifier.verify(publicKey, Buffer.from(signature, 'base64url')), true);
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}
function appInfo() {
  return {
    id: Number(APP_ID),
    slug: 'agentsam-local-studio',
    name: 'AgentSam Local Studio',
    html_url: 'https://github.com/apps/agentsam-local-studio',
    owner: { login: 'SamPrimeaux' },
    events: ['push', 'pull_request', 'check_run', 'check_suite'],
    permissions: { contents: 'write', metadata: 'read', checks: 'write' },
    webhook: {
      url: ENDPOINT,
      active: true,
      events: ['push', 'pull_request', 'check_run', 'check_suite'],
    },
  };
}
function installation() {
  return {
    id: APP_INSTALLATION_ID,
    app_id: Number(APP_ID),
    target_id: 248626207,
    target_type: 'User',
    account: { id: 248626207, login: 'SamPrimeaux', type: 'User' },
    repository_selection: 'all',
    permissions: { contents: 'write', metadata: 'read', checks: 'write', pull_requests: 'write' },
    suspended_at: null,
    created_at: '2026-11-07T08:25:10Z',
    updated_at: '2026-12-06T02:00:12Z',
  };
}
function repositories() {
  return [
    { id: 1, full_name: 'SamPrimeaux/agentsam-sdk', private: true, default_branch: 'main', html_url: 'https://github.com/SamPrimeaux/agentsam-sdk', permissions: { pull: true, push: true } },
    { id: 2, full_name: 'SamPrimeaux/inneranimalmedia', private: true, default_branch: 'main', html_url: 'https://github.com/SamPrimeaux/inneranimalmedia', permissions: { pull: true, push: true } },
  ];
}
function fetcherFor({ publicKey, installRows = [installation()], repositoryRows = repositories() }) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(String(url));
    const authorization = options.headers?.Authorization || options.headers?.authorization;
    calls.push({ path: target.pathname, method: options.method || 'GET', authorization });
    if (target.pathname === '/app') {
      const claims = verifyJwt(String(authorization).replace(/^Bearer\s+/i, ''), publicKey);
      assert.equal(claims.iss, APP_ID);
      return Response.json(appInfo());
    }
    if (target.pathname === '/user') {
      assert.equal(authorization, `Bearer ${USER_ACCESS_TOKEN}`, 'GitHub identity must be verified using the connected user token');
      return Response.json({ id: 248626207, login: 'SamPrimeaux' });
    }
    if (target.pathname === '/user/installations') {
      assert.equal(authorization, `Bearer ${USER_ACCESS_TOKEN}`, 'installation discovery must use the connected GitHub user token');
      return Response.json({ total_count: installRows.length, installations: installRows });
    }
    if (target.pathname === '/app/installations') {
      throw new Error('Account-scoped synchronization must never enumerate all App installations');
    }
    const tokenPath = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(target.pathname);
    if (tokenPath) {
      verifyJwt(String(authorization).replace(/^Bearer\s+/i, ''), publicKey);
      assert.ok(installRows.some(row => Number(row.id) === Number(tokenPath[1])), 'only a user-visible installation may receive an App token');
      assert.equal(options.method, 'POST');
      return Response.json({
        token: 'github-installation-token',
        expires_at: '2026-12-06T03:00:00Z',
        permissions: { contents: 'write', metadata: 'read' },
      }, { status: 201 });
    }
    if (target.pathname === '/installation/repositories') {
      assert.equal(authorization, 'Bearer github-installation-token');
      return Response.json({ total_count: repositoryRows.length, repositories: repositoryRows });
    }
    if (target.pathname === '/app/hook/deliveries') {
      verifyJwt(String(authorization).replace(/^Bearer\s+/i, ''), publicKey);
      return Response.json([{id: 123456, guid: 'delivery-123', event: 'push', installation_id: APP_INSTALLATION_ID}]);
    }
    if (target.pathname === '/app/hook/deliveries/123456/attempts') {
      verifyJwt(String(authorization).replace(/^Bearer\s+/i, ''), publicKey);
      assert.equal(options.method, 'POST');
      return Response.json({ id: 'redelivery-456', delivered_at: '2026-12-06T02:00:00Z' }, { status: 202 });
    }
    throw new Error(`Unexpected GitHub API request: ${target.pathname}`);
  };
  return { fetchImpl, calls };
}

test('GitHub App JWT is signed by the configured private key and has a short-lived App claim', t => {
  const pair = keys();
  const env = environment(null, pair.privateKey);
  const token = createGitHubAppJwt(env, 1796500000);
  const payload = verifyJwt(token, pair.publicKey);
  assert.equal(payload.iss, APP_ID);
  assert.equal(payload.iat, 1796499940);
  assert.equal(payload.exp, 1796500540);
});

test('GitHub App sync uses App JWT and installation tokens, then persists actual permissions and all repositories', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl, calls } = fetcherFor({ publicKey: pair.publicKey, installRows: [installation(), { id: 555, app_id: 3236491, account: { id: 777, login: 'OtherAppUser', type: 'User' }, permissions: { contents: 'write' } }] });
  const result = await syncGitHubAppInstallations({
    env, accountId: ACCOUNT_ID, pluginInstallationId: PLUGIN_INSTALLATION_ID,
    userAccessToken: USER_ACCESS_TOKEN, fetchImpl, now: 1796500000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.healthStatus, 'healthy');
  assert.equal(result.activeInstallationCount, 1);
  assert.equal(result.repositorySyncComplete, true);
  assert.equal(result.installations[0].permissions.contents, 'write');
  assert.equal(result.installations[0].repository_selection, 'all');
  assert.equal(result.installations[0].repositories.length, 2);
  assert.equal(calls.filter(call => call.path === '/app').length, 1);
  assert.equal(calls.filter(call => call.path === '/user').length, 1);
  assert.equal(calls.filter(call => call.path === '/user/installations').length, 1);
  assert.equal(calls.filter(call => call.path === '/app/installations').length, 0);
  assert.equal(calls.filter(call => call.path === '/app/installations/179512083/access_tokens').length, 1);
  assert.equal(calls.filter(call => call.path === '/app/installations/555/access_tokens').length, 0, 'another GitHub App installation must never receive a token');
  assert.equal(calls.filter(call => call.path === '/installation/repositories').length, 1);

  const plugin = sqlite.prepare(`SELECT resource_scope_json,health_status,last_error_code FROM agentsam_plugin_installations WHERE id=?`).get(PLUGIN_INSTALLATION_ID);
  const scope = JSON.parse(plugin.resource_scope_json);
  assert.equal(plugin.health_status, 'healthy');
  assert.equal(plugin.last_error_code, null);
  assert.equal(scope.github_app.app_id, Number(APP_ID));
  assert.equal(scope.github_app_installations[0].permissions.contents, 'write');
  assert.equal(scope.github_app_installations[0].permissions_status, 'observed');
  assert.equal(scope.github_app_installations[0].repositories[1].full_name, 'SamPrimeaux/inneranimalmedia');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM code_repositories').get().count, 2);

  const webhook = sqlite.prepare('SELECT status,events_json,last_verified_at_unix,metadata_json FROM agentsam_webhooks WHERE id=?').get(WEBHOOK_ID);
  assert.equal(webhook.status, 'active');
  assert.deepEqual(JSON.parse(webhook.events_json), [...appInfo().events].sort());
  assert.ok(webhook.last_verified_at_unix > 0);
  assert.equal(JSON.parse(webhook.metadata_json).remote_webhook_active, true);
});

test('GitHub App sync retains installations omitted from the connected user list as not-visible tombstones', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare(`UPDATE agentsam_plugin_installations SET resource_scope_json=? WHERE id=?`).run(
    JSON.stringify({
      provider_account_id: 'SamPrimeaux',
      github_app_installations: [{
        id: APP_INSTALLATION_ID, app_id: Number(APP_ID), account_login: 'SamPrimeaux',
        status: 'active', permissions: { contents: 'write' }, repositories: [],
        repositories_complete: true, repositories_sync_status: 'synced',
      }],
    }), PLUGIN_INSTALLATION_ID,
  );
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl } = fetcherFor({ publicKey: pair.publicKey, installRows: [] });
  const result = await syncGitHubAppInstallations({
    env, accountId: ACCOUNT_ID, pluginInstallationId: PLUGIN_INSTALLATION_ID,
    userAccessToken: USER_ACCESS_TOKEN, fetchImpl, now: 1796500001,
  });
  assert.equal(result.healthStatus, 'degraded');
  assert.equal(result.installations.length, 1);
  assert.equal(result.installations[0].status, 'not_visible');
  assert.equal(result.installationStatus, 'not_installed');
  assert.equal(result.repositorySyncComplete, false);
  const plugin = sqlite.prepare('SELECT health_status,last_error_code FROM agentsam_plugin_installations WHERE id=?').get(PLUGIN_INSTALLATION_ID);
  assert.equal(plugin.health_status, 'degraded');
  assert.equal(plugin.last_error_code, 'github_app_installation_missing');
});

test('GitHub App webhook is not marked active when the Worker signing secret is missing', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const env = environment(DB, keys().privateKey);
  delete env.GITHUB_WEBHOOK_SECRET;
  const result = await syncGitHubWebhookRegistration(env, ACCOUNT_ID, {
    id: Number(APP_ID),
    events: ['push'],
    webhook: { active: true, url: ENDPOINT },
  });
  assert.equal(result.status, 'failed');
  const row = sqlite.prepare('SELECT status,last_error_code,last_verified_at_unix FROM agentsam_webhooks WHERE id=?').get(WEBHOOK_ID);
  assert.equal(row.status, 'failed');
  assert.equal(row.last_error_code, 'github_webhook_secret_missing');
  assert.equal(row.last_verified_at_unix, null);
});

test('GitHub App synchronization refuses App-wide installation discovery without the connected user token', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl, calls } = fetcherFor({ publicKey: pair.publicKey });
  await assert.rejects(
    syncGitHubAppInstallations({ env, accountId: ACCOUNT_ID, pluginInstallationId: PLUGIN_INSTALLATION_ID, fetchImpl }),
    error => error?.code === 'github_user_oauth_required',
  );
  assert.equal(calls.some(call => call.path === '/app/installations'), false);
});

test('repository reads use the GitHub App installation token rather than the user OAuth token', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl } = fetcherFor({ publicKey: pair.publicKey });
  const result = await listGitHubAppRepositories(env, ACCOUNT_ID, 'SamPrimeaux', fetchImpl, { userAccessToken: USER_ACCESS_TOKEN });
  assert.equal(result.ok, true);
  assert.equal(result.authSource, 'github_app_installation');
  assert.equal(result.appInstallationId, String(APP_INSTALLATION_ID));
  assert.equal(result.repositories.length, 2);
  assert.equal(result.repositories[0].permissions.push, true);
});

test('App installation access can be resolved from the account-owned GitHub connection', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl } = fetcherFor({ publicKey: pair.publicKey });
  const access = await resolveGitHubAppInstallationAccess(env, ACCOUNT_ID, 'SamPrimeaux', fetchImpl, { userAccessToken: USER_ACCESS_TOKEN });
  assert.equal(access.installation.id, APP_INSTALLATION_ID);
  assert.equal(access.token, 'github-installation-token');
  assert.equal(access.authSource, 'github_app_installation');
});

test('GitHub App refuses a single installation when the connected OAuth account does not match', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare(`UPDATE agentsam_plugin_oauth_grants SET provider_account_id = ?, metadata_json = ? WHERE id = 'pgrant_github_test'`)
    .run('DifferentGitHubUser', JSON.stringify({ github_account_id: 999, oauth_client_id: CLIENT_ID }));
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl } = fetcherFor({ publicKey: pair.publicKey, installRows: [installation()] });
  await assert.rejects(
    resolveGitHubAppInstallationAccess(env, ACCOUNT_ID, 'SamPrimeaux', fetchImpl, { userAccessToken: USER_ACCESS_TOKEN }),
    error => error?.code === 'github_user_identity_mismatch',
  );
});

test('GitHub App webhook redelivery requires an account-owned signed delivery', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare(`
    INSERT INTO agentsam_webhook_events(
      id,account_id,provider,webhook_id,provider_event_id,event_id,event_type,status,
      signature_valid,attempt_count,received_at_unix,metadata_json
    ) VALUES('event-redelivery',?,'github',?,'delivery-123','delivery-123','push','failed',1,1,1796500000,?)
  `).run(ACCOUNT_ID, WEBHOOK_ID, JSON.stringify({receiver:'github-app',app_id:Number(APP_ID),hook_id:HOOK_ID,installation_id:APP_INSTALLATION_ID}));
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl, calls } = fetcherFor({ publicKey: pair.publicKey });
  const result = await redeliverGitHubAppWebhookDelivery(env, ACCOUNT_ID, 'delivery-123', fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.deliveryId, 'delivery-123');
  assert.equal(result.result.id, 'redelivery-456');
  assert.equal(calls[0].path, '/app/hook/deliveries');
  assert.equal(calls[1].path, '/app/hook/deliveries/123456/attempts');
  await assert.rejects(
    () => redeliverGitHubAppWebhookDelivery(env, 'au_other', 'delivery-123', fetchImpl),
    error => ['github_webhook_delivery_not_owned','github_webhook_registration_missing'].includes(error?.code) && error?.status === 404,
  );
  assert.equal(calls.length, 2, 'a foreign-account delivery must not reach GitHub');
});

test('GitHub App settings shows account-owned deliveries and safely redacts unassigned signed App deliveries', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const now = Math.floor(Date.now() / 1000);
  const insert = sqlite.prepare(`
    INSERT INTO agentsam_webhook_events(
      id,account_id,provider,webhook_id,provider_event_id,event_id,event_type,status,
      signature_valid,attempt_count,received_at_unix,metadata_json,headers_json
    ) VALUES(?,?,?,?,?,?,?,'failed',1,1,?,?,?)
  `);
  insert.run('event-owned', ACCOUNT_ID, 'github', WEBHOOK_ID, 'delivery-owned', 'delivery-owned', 'push', now,
    JSON.stringify({ receiver: 'github-app', app_id: Number(APP_ID), hook_id: HOOK_ID }), JSON.stringify({ 'x-github-hook-id': HOOK_ID }));
  insert.run('event-unassigned', null, 'github', null, 'delivery-unassigned', 'delivery-unassigned', 'push', now,
    JSON.stringify({ receiver: 'github-app', app_id: Number(APP_ID), hook_id: HOOK_ID, action: 'opened', repository: 'Customer/private-repo' }), JSON.stringify({ 'x-github-hook-id': HOOK_ID }));
  insert.run('event-other-account', 'au_other', 'github', 'awh_other', 'delivery-other-account', 'delivery-other-account', 'push', now,
    JSON.stringify({ receiver: 'github-app', app_id: Number(APP_ID), hook_id: HOOK_ID }), JSON.stringify({ 'x-github-hook-id': 'other-hook' }));
  insert.run('event-other-app', null, 'github', null, 'delivery-other-app', 'delivery-other-app', 'push', now,
    JSON.stringify({ receiver: 'github-app', app_id: 3236491, hook_id: 'other-hook' }), JSON.stringify({ 'x-github-hook-id': 'other-hook' }));

  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const response = await handleGitHubAppSettingsRequest(
    new Request('https://studio.example/api/settings/github-app'),
    env,
    ACCOUNT_ID,
    { fetchImpl: async () => Response.json(appInfo()) },
  );
  assert.equal(response.status, 200);
  const settings = await response.json();
  assert.equal(settings.deliveries.accountMapped.total, 1);
  assert.equal(settings.deliveries.unassigned.total, 1);
  assert.deepEqual(settings.deliveries.recent.map(row => row.deliveryId).sort(), ['delivery-owned', 'delivery-unassigned']);
  const unassigned = settings.deliveries.recent.find(row => row.deliveryId === 'delivery-unassigned');
  assert.equal(unassigned.repository, null, 'unassigned customer repository names must not be exposed to the App owner dashboard');
  assert.equal(unassigned.redeliverable, false, 'unassigned deliveries must not be redelivered from an account-scoped control');
});

test('GitHub settings preserve account and App evidence when the webhook delivery query fails', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const brokenDB = {
    ...DB,
    prepare(sql) {
      if (sql.includes('FROM agentsam_webhook_events')) throw new Error('private storage failure');
      return DB.prepare(sql);
    },
  };
  const pair = keys();
  const response = await handleGitHubAppSettingsRequest(
    new Request('https://studio.example/api/settings/github-app'),
    environment(brokenDB, pair.privateKey),
    ACCOUNT_ID,
    { fetchImpl:async () => Response.json(appInfo()) },
  );
  assert.equal(response.status, 200);
  const settings = await response.json();
  assert.equal(settings.connection.pluginInstallationId, PLUGIN_INSTALLATION_ID);
  assert.equal(settings.connectionError, null);
  assert.equal(settings.app.id, Number(APP_ID));
  assert.ok(settings.webhook);
  assert.equal(settings.deliveries, null, 'unavailable counts must never be presented as measured zeros');
  assert.equal(settings.deliveriesError, 'github_webhook_deliveries_unavailable');
  assert.doesNotMatch(JSON.stringify(settings), /private storage failure/);
});

test('GitHub App settings sync resolves the OAuth user identity without enabling provider tools', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id=?")
    .run(PLUGIN_INSTALLATION_ID);
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl, calls } = fetcherFor({ publicKey: pair.publicKey });
  let resolvedIdentity = null;
  let resolvedOptions = null;
  const response = await handleGitHubAppSettingsRequest(
    new Request('https://studio.example/api/settings/github-app/sync', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }),
    env,
    ACCOUNT_ID,
    {
      userId: ACCOUNT_ID,
      fetchImpl,
      resolveAccess: async (_env, userId, accountIdentifier, accessOptions) => {
        resolvedIdentity = { userId, accountIdentifier };
        resolvedOptions = accessOptions;
        return { ok: true, accessToken: USER_ACCESS_TOKEN };
      },
    },
  );
  assert.equal(response.status, 200);
  const settings = await response.json();
  assert.equal(settings.sync.ok, true);
  assert.equal(settings.sync.activeInstallationCount, 1);
  assert.deepEqual(resolvedIdentity, { userId: ACCOUNT_ID, accountIdentifier: 'SamPrimeaux' });
  assert.equal(resolvedOptions.allowDisabled, true);
  assert.equal(calls.some(call => call.path === '/user/installations'), true);
  assert.equal(calls.some(call => call.path === '/app/installations'), false);
  const row = sqlite.prepare('SELECT enabled,setup_status,health_status FROM agentsam_plugin_installations WHERE id=?')
    .get(PLUGIN_INSTALLATION_ID);
  assert.equal(row.enabled, 0);
  assert.equal(row.setup_status, 'disabled');
  assert.equal(row.health_status, 'disabled');
});

test('GitHub App identity mismatch is rejected before trusting the App response', async t => {
  const pair = keys();
  const env = environment(null, pair.privateKey);
  await assert.rejects(
    () => getGitHubAppInfo(env, async () => Response.json({ id: 999999, name: 'Other App' })),
    error => error?.code === 'github_app_identity_mismatch',
  );
});

test('GitHub App sync verifies a disabled provider grant without enabling GitHub tools', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id=?")
    .run(PLUGIN_INSTALLATION_ID);
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl } = fetcherFor({ publicKey: pair.publicKey });
  const result = await syncGitHubAppInstallations({
    env, accountId: ACCOUNT_ID, pluginInstallationId: PLUGIN_INSTALLATION_ID,
    userAccessToken: USER_ACCESS_TOKEN, fetchImpl, now: 1796500000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.healthStatus, 'healthy');
  assert.equal(result.installationStatus, 'verified');
  const row = sqlite.prepare(
    'SELECT enabled,setup_status,health_status,consecutive_failures,resource_scope_json FROM agentsam_plugin_installations WHERE id=?',
  ).get(PLUGIN_INSTALLATION_ID);
  assert.equal(row.enabled, 0);
  assert.equal(row.setup_status, 'disabled');
  assert.equal(row.health_status, 'disabled');
  assert.equal(row.consecutive_failures, 0);
  assert.equal(JSON.parse(row.resource_scope_json).github_app_installations[0].id, APP_INSTALLATION_ID);
});

test('GitHub App repository access remains blocked when provider tools are disabled', async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id=?")
    .run(PLUGIN_INSTALLATION_ID);
  const pair = keys();
  const env = environment(DB, pair.privateKey);
  const { fetchImpl, calls } = fetcherFor({ publicKey: pair.publicKey });
  await assert.rejects(
    resolveGitHubAppInstallationAccess(env, ACCOUNT_ID, 'SamPrimeaux', fetchImpl, {
      userAccessToken: USER_ACCESS_TOKEN,
    }),
    error => error?.code === 'github_plugin_installation_missing',
  );
  assert.equal(calls.length, 0, 'disabled GitHub tools must not reach GitHub APIs');
});
