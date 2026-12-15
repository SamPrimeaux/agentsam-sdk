import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createIamCompatIdentityAdapter } from '../src/adapters/iam-compat/index.js';
import {
  authContextFromOAuthTransaction,
  authDeviceCookieHeader,
  authFlowDurationMs,
  resolveAuthClientContext,
} from '../src/core/auth-observability.js';

test('browser auth context creates a stable device cookie and stores only a hash', async () => {
  const request = new Request('https://studio.test/api/oauth/google/start', {
    headers: {
      'user-agent': 'Example Browser/1.0',
      'sec-ch-ua-platform': '"macOS"',
      'sec-ch-ua-platform-version': '"14.2.0"',
      'cf-ray': 'ray-123',
    },
  });
  const context = await resolveAuthClientContext(request, {
    appId: 'local-studio', clientType: 'browser', authMethod: 'oauth',
  });
  assert.match(context.flowId, /^af_[a-f0-9]{32}$/);
  assert.equal(context.clientId, 'local-studio:web');
  assert.equal(context.clientType, 'browser');
  assert.equal(context.platform, '"macOS"');
  assert.equal(context.osVersion, '"14.2.0"');
  assert.equal(context.requestId, 'ray-123');
  assert.equal(context.setDeviceCookie, true);
  assert.equal(context.rawDeviceId.length, 36);
  assert.match(context.deviceIdHash, /^[a-f0-9]{64}$/);
  assert.notEqual(context.deviceIdHash, context.rawDeviceId);
  const cookie = authDeviceCookieHeader(context, request);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);

  const followup = new Request('https://studio.test/api/oauth/google/start', {
    headers: { cookie: `${cookie.split(';')[0]}; Path=/` },
  });
  const next = await resolveAuthClientContext(followup, { appId: 'local-studio', clientType: 'browser' });
  assert.equal(next.deviceIdHash, context.deviceIdHash);
  assert.equal(next.setDeviceCookie, false);
});

test('native auth context preserves client and device metadata without raw device identifiers', async () => {
  const request = new Request('https://studio.test/api/oauth/google/start?client=native&device_id=123e4567-e89b-12d3-a456-426614174000&device_name=Sams-iMac&platform=darwin-arm64&os_version=24.1&app_version=2.6.20&sdk_version=2.6.20&client_id=agentsam-cli');
  const context = await resolveAuthClientContext(request, {
    appId: 'local-studio', clientType: 'desktop', authMethod: 'oauth',
  });
  assert.equal(context.clientType, 'desktop');
  assert.equal(context.clientId, 'agentsam-cli');
  assert.equal(context.deviceName, 'Sams-iMac');
  assert.equal(context.platform, 'darwin-arm64');
  assert.equal(context.osVersion, '24.1');
  assert.equal(context.appVersion, '2.6.20');
  assert.equal(context.sdkVersion, '2.6.20');
  assert.match(context.deviceIdHash, /^[a-f0-9]{64}$/);
  assert.equal(context.setDeviceCookie, false);
  assert.equal(context.rawDeviceId, null);
});

test('OAuth transaction context round-trips structured fields and duration', () => {
  const context = authContextFromOAuthTransaction({
    flow_id: 'af_test', app_id: 'local-studio', client_id: 'agentsam-cli',
    client_type: 'desktop', device_id_hash: 'abc', device_name: 'Mac',
    platform: 'darwin-arm64', os_version: '24', app_version: '2.6.20',
    sdk_version: '2.6.20', auth_method: 'oauth',
  });
  assert.equal(context.flowId, 'af_test');
  assert.equal(context.appId, 'local-studio');
  assert.equal(context.clientType, 'desktop');
  assert.equal(context.deviceIdHash, 'abc');
  assert.equal(authFlowDurationMs(100, 125_000), 25_000);
  assert.equal(authFlowDurationMs(null, 125_000), null);
});


test('IAM compatibility writer preserves legacy text timestamps and stores correlated auth metadata', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, default_account_id TEXT);
    INSERT INTO auth_users VALUES ('usr_1', 'acct_1');
    CREATE TABLE accounts (id TEXT PRIMARY KEY, last_active_at INTEGER);
    INSERT INTO accounts VALUES ('acct_1', NULL);
    CREATE TABLE auth_sessions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT, provider TEXT, provider_subject TEXT,
      display_name TEXT, expires_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')),
      last_active_at INTEGER, revoked_at TEXT, type TEXT NOT NULL DEFAULT 'browser', tenant_id TEXT
    );
    CREATE TABLE auth_event_log (
      id TEXT PRIMARY KEY, user_id TEXT, event_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ok',
      provider TEXT, metadata_json TEXT DEFAULT '{}', ip_hash TEXT, user_agent_hash TEXT,
      tenant_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE identity_oauth_states (
      state TEXT PRIMARY KEY, provider TEXT NOT NULL, code_verifier TEXT, redirect_to TEXT,
      expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, app_id TEXT, client_type TEXT,
      native_challenge TEXT, native_redirect TEXT
    );
    CREATE TABLE identity_native_handoffs (
      handoff_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, challenge TEXT NOT NULL,
      expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, consumed_at INTEGER
    );
  `);
  const migration = readFileSync(new URL('../../../migrations/d1/0036_identity_auth_observability.sql', import.meta.url), 'utf8');
  db.exec(migration);
  const adapter = createIamCompatIdentityAdapter({
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => db.prepare(sql).get(...args) ?? null,
            all: async () => ({ results: db.prepare(sql).all(...args) }),
            run: async () => {
              const result = db.prepare(sql).run(...args);
              return { success: true, meta: { changes: Number(result.changes) } };
            },
          };
        },
      };
    },
  });

  const session = await adapter.createSession({
    userId: 'usr_1', accountId: 'acct_1', email: 'owner@example.test', provider: 'email',
    type: 'browser', authContext: {
      flowId: 'af_test', appId: 'local-studio', clientId: 'local-studio:web',
      deviceIdHash: 'a'.repeat(64), deviceName: 'Sams-iMac', platform: 'macOS',
      osVersion: '15.0', appVersion: '2.6.20', sdkVersion: '2.6.20', authMethod: 'password',
    },
  });
  await adapter.logAuthEvent({
    userId: 'usr_1', accountId: 'acct_1', eventType: 'login', status: 'ok', provider: 'email',
    flowId: 'af_test', sessionId: session.id, stage: 'session_created', appId: 'local-studio',
    clientId: 'local-studio:web', clientType: 'browser', deviceIdHash: 'a'.repeat(64),
    deviceName: 'Sams-iMac', platform: 'macOS', osVersion: '15.0', appVersion: '2.6.20',
    sdkVersion: '2.6.20', authMethod: 'password', durationMs: 42, requestId: 'ray_test',
  });

  const storedSession = db.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(session.id);
  assert.match(storedSession.created_at, /^\d{4}-\d{2}-\d{2} /);
  assert.equal(storedSession.account_id, 'acct_1');
  assert.equal(storedSession.auth_flow_id, 'af_test');
  assert.equal(storedSession.device_id_hash, 'a'.repeat(64));
  const event = db.prepare("SELECT * FROM auth_event_log WHERE event_type = 'login'").get();
  assert.match(event.created_at, /^\d{4}-\d{2}-\d{2} /);
  assert.equal(event.account_id, 'acct_1');
  assert.equal(event.flow_id, 'af_test');
  assert.equal(event.session_id, session.id);
  assert.equal(event.stage, 'session_created');
  assert.equal(event.reason_code, null);
  assert.equal(event.request_id, 'ray_test');
  assert.equal(db.prepare("SELECT last_active_at FROM accounts WHERE id = 'acct_1'").get().last_active_at > 0, true);
});
