import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  mintDeviceCredential, authenticateScopedCredential, compromiseDeviceKey,
  authorizeCredentialOperation, effectiveScopes, _resetReplayCacheForTests,
} from '../../apps/local-studio/backend/worker/device-credential-mint.js';
import { buildClientAssertion, refreshDeviceCredential } from '../../src/remote-control/credential-refresh.js';

const AUD = 'https://studio.example.test/api/machines/credential';
const NOW = 1_800_000_000;
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

async function makeKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return { pair, jwk, thumbprint: b64url(new Uint8Array(digest)) };
}
const signWith = (pair) => (data) => crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, data)
  .then(sig => new Uint8Array(sig));

async function fixture() {
  _resetReplayCacheForTests();
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY);
    CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY, terminal_enabled INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE terminal_instances(id TEXT, account_id TEXT, status TEXT, PRIMARY KEY(account_id,id));
    CREATE TABLE terminal_connections(id TEXT, account_id TEXT, instance_id TEXT, auth_mode TEXT,
      is_active INTEGER, health_error TEXT, provider_metadata_json TEXT DEFAULT '{}', PRIMARY KEY(account_id,id));
    CREATE TABLE terminal_connection_credentials(id TEXT PRIMARY KEY DEFAULT ('tcc_'||lower(hex(randomblob(8)))),
      account_id TEXT, connection_id TEXT, credential_hash TEXT UNIQUE, prefix TEXT,
      created_at_unix INTEGER, expires_at_unix INTEGER, last_used_at_unix INTEGER,
      revoked_at_unix INTEGER, metadata_json TEXT DEFAULT '{}', scopes_json TEXT, issued_by_device_key_id TEXT);
    CREATE TABLE terminal_enrollment_tokens(token_hash TEXT, account_id TEXT, connection_id TEXT, consumed_at INTEGER);
    CREATE TABLE agentsam_plugin_installations(id TEXT, account_id TEXT, plugin_id TEXT, instance_key TEXT,
      installation_kind TEXT, terminal_instance_id TEXT, enabled INTEGER, PRIMARY KEY(account_id,id));
    CREATE TABLE agentsam_plugin_oauth_grants(id TEXT PRIMARY KEY, account_id TEXT, installation_id TEXT,
      scopes_json TEXT, revoked_at INTEGER, expires_at INTEGER);
    CREATE TABLE agentsam_device_keys(id TEXT PRIMARY KEY, account_id TEXT, installation_id TEXT,
      public_key_jwk TEXT, thumbprint TEXT, status TEXT, retire_after INTEGER, revoked_at INTEGER, last_used_at INTEGER);
    INSERT INTO accounts VALUES ('acct-a'),('acct-b');
    INSERT INTO terminal_instances VALUES ('inst-a','acct-a','ready'),('inst-b','acct-b','ready');
    INSERT INTO terminal_connections VALUES ('conn-a','acct-a','inst-a','connection_token',1,NULL,'{}'),
      ('conn-b','acct-b','inst-b','connection_token',1,NULL,'{}');
    INSERT INTO agentsam_plugin_installations VALUES ('pinst-a','acct-a','plug-rc','device:inst-a','device','inst-a',1),
      ('pinst-b','acct-b','plug-rc','device:inst-b','device','inst-b',1);
    INSERT INTO agentsam_plugin_oauth_grants VALUES ('grant-a','acct-a','pinst-a','["terminal.execute","terminal.read"]',NULL,NULL),
      ('grant-b','acct-b','pinst-b','["terminal.execute"]',NULL,NULL);
  `);
  const DB = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql); let params = [];
      const bound = {
        bind(...v) { params = v; return bound; },
        first() { return stmt.get(...params) || null; },
        all() { return { results: stmt.all(...params) }; },
        run() { const r = stmt.run(...params); return { success: true, meta: { changes: r.changes } }; },
      };
      return bound;
    },
    async batch(list) {
      const out = []; sqlite.exec('BEGIN');
      try { for (const s of list) out.push(s.run()); sqlite.exec('COMMIT'); }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
      return out;
    },
  };
  const keyA = await makeKey(); const keyB = await makeKey();
  const insertKey = (id, acct, inst, key, status = 'active', retireAfter = null) => sqlite.prepare(
    'INSERT INTO agentsam_device_keys VALUES (?,?,?,?,?,?,?,?,NULL)')
    .run(id, acct, inst, JSON.stringify({ kty: 'EC', crv: 'P-256', x: key.jwk.x, y: key.jwk.y }),
      key.thumbprint, status, retireAfter, null);
  insertKey('pdk-a', 'acct-a', 'pinst-a', keyA);
  insertKey('pdk-b', 'acct-b', 'pinst-b', keyB);
  const assertion = (key = keyA, installationId = 'pinst-a', overrides = {}) =>
    buildClientAssertion({ installationId, thumbprint: key.thumbprint, audience: AUD, sign: signWith(key.pair), now: NOW, ...overrides });
  return { sqlite, env: { DB }, keyA, keyB, insertKey, assertion };
}
const mint = (f, overrides = {}) => mintDeviceCredential(f.env, {
  assertion: overrides.assertion, audience: AUD, connectionId: 'conn-a',
  requestedScopes: ['terminal.execute'], now: NOW, ...overrides,
});

test('valid assertion mints scoped credential with provenance, superseding same connection only', async () => {
  const f = await fixture();
  const first = await mint(f, { assertion: await f.assertion() });
  assert.match(first.credential, /^agsc_/);
  assert.equal(first.expiresAt, NOW + 900);
  const other = await mintDeviceCredential(f.env, {
    assertion: await f.assertion(f.keyB, 'pinst-b'), audience: AUD,
    connectionId: 'conn-b', requestedScopes: ['terminal.execute'], now: NOW,
  });
  const second = await mint(f, { assertion: await f.assertion(), requestedScopes: ['terminal.read'] });
  const rows = f.sqlite.prepare('SELECT connection_id,scopes_json,issued_by_device_key_id,revoked_at_unix FROM terminal_connection_credentials ORDER BY rowid').all();
  assert.equal(rows.length, 3);
  assert.notEqual(rows[0].revoked_at_unix, null);            // superseded
  assert.equal(rows[1].revoked_at_unix, null);               // other connection untouched
  assert.equal(rows[2].scopes_json, '["terminal.read"]');    // non-null scopes
  assert.equal(rows[2].issued_by_device_key_id, 'pdk-a');    // provenance
  const auth = await authenticateScopedCredential(f.env, second.credential,
    { operation: 'terminal.read', requiredScope: 'terminal.read', now: NOW });
  assert.deepEqual(auth.scopes, ['terminal.read']);
  await assert.rejects(authenticateScopedCredential(f.env, first.credential,
    { operation: 'terminal.execute', requiredScope: 'terminal.execute', now: NOW }), /machine_credential_invalid/);
  assert.ok(other.credential);
});

test('expired, replayed and wrong-audience assertions are rejected', async () => {
  const f = await fixture();
  const expired = await buildClientAssertion({
    installationId: 'pinst-a', thumbprint: f.keyA.thumbprint, audience: AUD,
    sign: signWith(f.keyA.pair), now: NOW - 1000,
  });
  await assert.rejects(mint(f, { assertion: expired }), /assertion_expired/);
  const wrongAud = await buildClientAssertion({
    installationId: 'pinst-a', thumbprint: f.keyA.thumbprint, audience: 'https://evil.example/token',
    sign: signWith(f.keyA.pair), now: NOW,
  });
  await assert.rejects(mint(f, { assertion: wrongAud }), /assertion_audience_invalid/);
  const good = await f.assertion();
  await mint(f, { assertion: good });
  await assert.rejects(mint(f, { assertion: good }), /assertion_replayed/);
});

test('scope widening beyond the grant is rejected, never clipped', async () => {
  const f = await fixture();
  await assert.rejects(mint(f, { assertion: await f.assertion(), requestedScopes: ['terminal.execute', 'admin.all'] }),
    /scope_denied/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n, 0);
});

test('retiring key mints during overlap, dead after retire_after; pending/compromised rejected', async () => {
  const f = await fixture();
  const rotating = await makeKey();
  f.sqlite.prepare("UPDATE agentsam_device_keys SET status='retiring', retire_after=? WHERE id='pdk-a'").run(NOW + 900);
  f.insertKey('pdk-a2', 'acct-a', 'pinst-a', rotating, 'active');
  const viaRetiring = await mint(f, { assertion: await f.assertion() });
  assert.ok(viaRetiring.credential);
  await assert.rejects(mintDeviceCredential(f.env, {
    assertion: await buildClientAssertion({ installationId: 'pinst-a', thumbprint: f.keyA.thumbprint, audience: AUD, sign: signWith(f.keyA.pair), now: NOW + 850 }), audience: AUD, connectionId: 'conn-a',
    requestedScopes: [], now: NOW + 901,
  }), /device_key_revoked/);
  f.sqlite.prepare("UPDATE agentsam_device_keys SET status='pending' WHERE id='pdk-a2'").run();
  await assert.rejects(mint(f, { assertion: await f.assertion(rotating) }), /device_key_pending/);
});

test('legacy NULL-scope credential is restricted to enumerated operations', async () => {
  const f = await fixture();
  const legacy = 'agsc_legacysecret';
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(legacy))).toString('hex');
  f.sqlite.prepare(`INSERT INTO terminal_connection_credentials(account_id,connection_id,credential_hash,prefix,scopes_json)
    VALUES ('acct-a','conn-a',?,'agsc_lega',NULL)`).run(hash);
  for (const operation of ['machine.report', 'machine.verify', 'machine.self_logout']) {
    const auth = await authenticateScopedCredential(f.env, legacy, { operation, now: NOW });
    assert.equal(auth.restricted, true);
  }
  for (const operation of ['terminal.execute', 'machine.tunnel', 'credential.mint']) {
    await assert.rejects(authenticateScopedCredential(f.env, legacy, { operation, now: NOW }), /scope_denied/);
  }
  assert.throws(() => authorizeCredentialOperation(
    { credentialScopes: null, grantScopes: ['terminal.execute'] }, 'terminal.execute', 'terminal.execute'), /scope_denied/);
});

test('effective permission is grant ∩ credential ∩ policy', () => {
  assert.deepEqual(effectiveScopes({
    grantScopes: ['terminal.execute', 'terminal.read'],
    credentialScopes: ['terminal.execute', 'admin.all'],
  }), ['terminal.execute']);
  assert.deepEqual(effectiveScopes({
    grantScopes: ['terminal.execute'], credentialScopes: ['terminal.execute'],
    policy: { terminal_enabled: 0 },
  }), []);
});

test('compromise revokes exactly the credentials that key issued', async () => {
  const f = await fixture();
  const mine = await mint(f, { assertion: await f.assertion() });
  const theirs = await mintDeviceCredential(f.env, {
    assertion: await f.assertion(f.keyB, 'pinst-b'), audience: AUD,
    connectionId: 'conn-b', requestedScopes: ['terminal.execute'], now: NOW,
  });
  f.sqlite.prepare("INSERT INTO terminal_enrollment_tokens VALUES ('hash1','acct-a','conn-a',NULL)").run();
  const result = await compromiseDeviceKey(f.env, { accountId: 'acct-a', keyId: 'pdk-a', now: NOW + 10 });
  assert.equal(result.credentialsRevoked, 1);
  assert.equal(result.enrollmentCodesConsumed, 1);
  await assert.rejects(authenticateScopedCredential(f.env, mine.credential,
    { operation: 'machine.verify', now: NOW + 11 }), /machine_credential_invalid/);
  const still = await authenticateScopedCredential(f.env, theirs.credential,
    { operation: 'terminal.execute', requiredScope: 'terminal.execute', now: NOW + 11 });
  assert.equal(still.accountId, 'acct-b');
  await assert.rejects(mint(f, { assertion: await f.assertion(), now: NOW + 12 }), /device_key_compromised/);
});

test('mint by instance resolves the one live connection when connection_id is omitted', async () => {
  const f = await fixture();
  const minted = await mintDeviceCredential(f.env, {
    assertion: await f.assertion(), audience: AUD, instanceId: 'inst-a',
    requestedScopes: ['terminal.execute'], now: NOW,
  });
  assert.match(minted.credential, /^agsc_/);
  assert.equal(minted.connectionId, 'conn-a');
  assert.equal(minted.instanceId, 'inst-a');
  const row = f.sqlite.prepare('SELECT connection_id FROM terminal_connection_credentials').get();
  assert.equal(row.connection_id, 'conn-a');
});

test('mint by instance: zero live connections is typed not_found, several is ambiguous listing ids', async () => {
  const f = await fixture();
  f.sqlite.prepare("UPDATE terminal_connections SET is_active=0 WHERE id='conn-a'").run();
  await assert.rejects(mintDeviceCredential(f.env, {
    assertion: await f.assertion(), audience: AUD, instanceId: 'inst-a',
    requestedScopes: ['terminal.execute'], now: NOW,
  }), (error) => error.code === 'machine_connection_not_found' && error.instanceId === 'inst-a');
  f.sqlite.prepare("UPDATE terminal_connections SET is_active=1 WHERE id='conn-a'").run();
  f.sqlite.prepare(`INSERT INTO terminal_connections VALUES
    ('conn-a2','acct-a','inst-a','connection_token',1,NULL,'{}'),
    ('conn-a-dead','acct-a','inst-a','connection_token',0,NULL,'{}')`).run();
  await assert.rejects(mintDeviceCredential(f.env, {
    assertion: await f.assertion(), audience: AUD, instanceId: 'inst-a',
    requestedScopes: ['terminal.execute'], now: NOW,
  }), (error) => error.code === 'machine_connection_ambiguous'
    && JSON.stringify(error.connectionIds) === JSON.stringify(['conn-a', 'conn-a2']));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM terminal_connection_credentials').get().n, 0);
});

test('mint by instance: instance must match the key, assertion still required', async () => {
  const f = await fixture();
  await assert.rejects(mintDeviceCredential(f.env, {
    assertion: await f.assertion(), audience: AUD, instanceId: 'inst-b',
    requestedScopes: ['terminal.execute'], now: NOW,
  }), (error) => error.code === 'machine_instance_mismatch');
  await assert.rejects(mintDeviceCredential(f.env, {
    assertion: 'not-a-jwt', audience: AUD, instanceId: 'inst-a',
    requestedScopes: ['terminal.execute'], now: NOW,
  }), /assertion_invalid/);
  // Existing connection_id path unchanged, including with a matching instance.
  const minted = await mint(f, { assertion: await f.assertion(), instanceId: 'inst-a' });
  assert.equal(minted.connectionId, 'conn-a');
});

test('client refresh flow posts a private_key_jwt assertion', async () => {
  const f = await fixture();
  let posted;
  const result = await refreshDeviceCredential({
    server: 'https://studio.example.test', installationId: 'pinst-a',
    thumbprint: f.keyA.thumbprint, connectionId: 'conn-a', scopes: ['terminal.read'],
    sign: signWith(f.keyA.pair), now: NOW,
    fetch: async (url, init) => {
      posted = { url, body: JSON.parse(init.body) };
      const minted = await mintDeviceCredential(f.env, {
        assertion: posted.body.client_assertion, audience: url, connectionId: 'conn-a',
        requestedScopes: ['terminal.read'], now: NOW,
      });
      return { ok: true, status: 201, json: async () => minted };
    },
  });
  assert.equal(posted.body.client_assertion_type, 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
  assert.equal(posted.body.scope, 'terminal.read');
  assert.match(result.credential, /^agsc_/);
});
