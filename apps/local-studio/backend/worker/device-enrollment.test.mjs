import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  beginDeviceEnrollment, activateDeviceEnrollment, compromiseDeviceKey,
  listDeviceKeys, validateDeviceJwk, deviceKeyThumbprint,
} from './device-enrollment.js';
import { handleDeviceEnrollmentRoute } from './machine-pairing-routes.js';

const deviceKeysMigration = readFileSync(
  new URL('../../../../migrations/d1/0039_agentsam_device_keys.sql', import.meta.url), 'utf8',
);

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
    INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b');
    CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY, plugin_key TEXT UNIQUE, provider_key TEXT);
    INSERT INTO agentsam_plugins VALUES ('plugin-rc','agentsam-rc','agentsam');
    CREATE TABLE terminal_instances(
      id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name TEXT, status TEXT NOT NULL DEFAULT 'ready', hostname TEXT,
      PRIMARY KEY(id), UNIQUE(account_id,id));
    CREATE TABLE terminal_connections(
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      health_error TEXT, provider_metadata_json TEXT NOT NULL DEFAULT '{}',
      UNIQUE(account_id,id));
    CREATE TABLE terminal_enrollment_tokens(
      token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      connection_id TEXT NOT NULL, created_by_account_id TEXT,
      expires_at INTEGER, consumed_at INTEGER);
    CREATE TABLE terminal_connection_credentials(
      id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, connection_id TEXT NOT NULL,
      credential_hash TEXT NOT NULL, prefix TEXT, expires_at_unix INTEGER, revoked_at_unix INTEGER,
      scopes_json TEXT, issued_by_device_key_id TEXT);
    CREATE TABLE terminal_sessions(
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, instance_id TEXT NOT NULL,
      connection_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', expires_at INTEGER);
    CREATE TABLE agentsam_plugin_installations(
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL REFERENCES agentsam_plugins(id) ON DELETE CASCADE,
      instance_key TEXT NOT NULL DEFAULT 'default',
      installation_kind TEXT NOT NULL DEFAULT 'catalog'
        CHECK(installation_kind IN ('catalog','device','provider_account')),
      terminal_instance_id TEXT,
      enabled INTEGER NOT NULL DEFAULT 1, setup_status TEXT NOT NULL DEFAULT 'unconfigured',
      secret_ref TEXT, resource_scope_json TEXT NOT NULL DEFAULT '{}',
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      health_status TEXT NOT NULL DEFAULT 'unknown', last_health_at INTEGER,
      last_healthy_at INTEGER, consecutive_failures INTEGER NOT NULL DEFAULT 0,
      avg_latency_ms REAL, last_error_code TEXT, last_error_message TEXT,
      composer_visible INTEGER NOT NULL DEFAULT 1, settings_visible INTEGER NOT NULL DEFAULT 1,
      UNIQUE(account_id,plugin_id,instance_key), UNIQUE(account_id,id),
      CHECK(installation_kind <> 'device' OR terminal_instance_id IS NOT NULL),
      CHECK(installation_kind = 'device' OR terminal_instance_id IS NULL),
      CHECK(installation_kind <> 'device' OR instance_key = 'device:' || terminal_instance_id),
      FOREIGN KEY(account_id,terminal_instance_id)
        REFERENCES terminal_instances(account_id,id) ON DELETE RESTRICT);
    CREATE TABLE agentsam_plugin_oauth_grants(
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
      installation_id TEXT NOT NULL UNIQUE REFERENCES agentsam_plugin_installations(id) ON DELETE CASCADE,
      grant_kind TEXT NOT NULL CHECK(grant_kind IN ('provider','remote_plugin')),
      provider_key TEXT NOT NULL, provider_account_id TEXT, client_id TEXT,
      resource_url TEXT, issuer_url TEXT, credentials_ciphertext TEXT,
      credential_format TEXT NOT NULL DEFAULT 'oauth-envelope-v1',
      scopes_json TEXT NOT NULL DEFAULT '[]', expires_at INTEGER,
      connected_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), revoked_at INTEGER,
      last_refresh_at INTEGER, last_refresh_error_code TEXT,
      refresh_failure_count INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY, is_active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO agentsam_capabilities VALUES ('terminal.read',1),('terminal.manage',1);
    -- Existing paired device for acct-a (adoption target) + catalog grant.
    INSERT INTO terminal_instances VALUES ('tinst_mac','acct-a','Studio Mac','ready','Sams-iMac.local');
    INSERT INTO terminal_connections VALUES ('conn_mac','acct-a','tinst_mac',NULL,'{}');
    INSERT INTO terminal_connection_credentials(account_id,connection_id,credential_hash,prefix)
      VALUES ('acct-a','conn_mac','live-credential-hash','agsc_live');
    INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,instance_key,installation_kind,setup_status)
      VALUES ('pinst_catalog','acct-a','plugin-rc','catalog-v1','catalog','connected');
    INSERT INTO agentsam_plugin_oauth_grants(id,account_id,plugin_id,installation_id,grant_kind,provider_key,scopes_json)
      VALUES ('pgrant_catalog','acct-a','plugin-rc','pinst_catalog','remote_plugin','agentsam',
              '["terminal.read","terminal.manage","terminal.execute"]');
  `);
  sqlite.exec(deviceKeysMigration);
  const DB = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql); let params = [];
      const bound = {
        bind(...values) { params = values; return bound; },
        first() { return stmt.get(...params) || null; },
        all() { return { results: stmt.all(...params) }; },
        run() { const r = stmt.run(...params); return { success: true, meta: { changes: r.changes } }; },
      };
      return bound;
    },
    async batch(list) {
      const out = []; sqlite.exec('BEGIN');
      try { for (const stmt of list) out.push(stmt.run()); sqlite.exec('COMMIT'); }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      return out;
    },
  };
  return { sqlite, env: { DB } };
}

function makeKey() {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  return {
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
    sign: (payload) => crypto.sign('sha256', Buffer.from(payload), {
      key: pair.privateKey, dsaEncoding: 'ieee-p1363',
    }).toString('base64url'),
  };
}

const session = { accountId: 'acct-a', source: 'session' };

async function enroll(env, key, input = {}) {
  const begun = await beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'secure_enclave',
    publicKeyJwk: key.publicKeyJwk, ...input,
  });
  const activated = await activateDeviceEnrollment(env, {
    keyId: begun.keyId, popPayload: begun.popPayload, signature: key.sign(begun.popPayload),
    ...(input.oldKey ? { oldKeySignature: input.oldKey.sign(begun.popPayload) } : {}),
  });
  return { begun, activated };
}

test('enroll -> prove -> activate adopts existing device, preserving IDs and live credentials', async () => {
  const { sqlite, env } = fixture();
  const key = makeKey();
  const { begun, activated } = await enroll(env, key);
  assert.equal(activated.state, 'active');
  assert.equal(activated.instanceId, 'tinst_mac');
  const installation = sqlite.prepare(
    "SELECT * FROM agentsam_plugin_installations WHERE installation_kind='device'",
  ).get();
  assert.equal(installation.instance_key, 'device:tinst_mac');
  assert.equal(installation.terminal_instance_id, 'tinst_mac');
  assert.equal(installation.setup_status, 'connected');
  const grant = sqlite.prepare(
    'SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?',
  ).get(installation.id);
  assert.deepEqual(JSON.parse(grant.scopes_json),
    ['terminal.read', 'terminal.manage', 'terminal.execute']);
  assert.equal(grant.credential_format, 'device-key-v1');
  assert.equal(grant.credentials_ciphertext, null);
  // Adoption never touches the live pairing credential.
  const credential = sqlite.prepare('SELECT * FROM terminal_connection_credentials').get();
  assert.equal(credential.revoked_at_unix, null);
  assert.equal(credential.credential_hash, 'live-credential-hash');
  const stored = sqlite.prepare('SELECT * FROM agentsam_device_keys WHERE id=?').get(begun.keyId);
  assert.equal(stored.status, 'active');
  assert.equal(stored.pop_challenge_hash, null);
  assert.equal(stored.thumbprint, await deviceKeyThumbprint(key.publicKeyJwk));
  assert.equal(stored.storage_class, 'secure_enclave');
  // Idempotent re-enroll of the same active key mints no challenge.
  const again = await beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'secure_enclave', publicKeyJwk: key.publicKeyJwk,
  });
  assert.equal(again.alreadyEnrolled, true);
});

test('replay, tampered payload, wrong signature, and expired challenge are rejected', async () => {
  const { sqlite, env } = fixture();
  const key = makeKey();
  const begun = await beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'keychain', publicKeyJwk: key.publicKeyJwk,
  });
  await assert.rejects(activateDeviceEnrollment(env, {
    keyId: begun.keyId, popPayload: begun.popPayload, signature: makeKey().sign(begun.popPayload),
  }), { code: 'device_pop_signature_invalid' });
  await assert.rejects(activateDeviceEnrollment(env, {
    keyId: begun.keyId, popPayload: begun.popPayload.replace('acct-a', 'acct-b'),
    signature: key.sign(begun.popPayload),
  }), { code: 'device_pop_mismatch' });
  await activateDeviceEnrollment(env, {
    keyId: begun.keyId, popPayload: begun.popPayload, signature: key.sign(begun.popPayload),
  });
  await assert.rejects(activateDeviceEnrollment(env, {
    keyId: begun.keyId, popPayload: begun.popPayload, signature: key.sign(begun.popPayload),
  }), { code: 'device_pop_replayed' });

  const second = makeKey();
  const begun2 = await beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'keychain',
    publicKeyJwk: second.publicKeyJwk, mode: 'rotate',
  });
  sqlite.prepare('UPDATE agentsam_device_keys SET pop_challenge_expires_at=? WHERE id=?')
    .run(Math.floor(Date.now() / 1000) - 1, begun2.keyId);
  await assert.rejects(activateDeviceEnrollment(env, {
    keyId: begun2.keyId, popPayload: begun2.popPayload, signature: second.sign(begun2.popPayload),
    oldKeySignature: key.sign(begun2.popPayload),
  }), { code: 'device_pop_expired' });
});

test('JWK validation: private material and non-ES256 rejected, scopes cannot exceed catalog', async () => {
  const { env } = fixture();
  const key = makeKey();
  assert.throws(() => validateDeviceJwk({ ...key.publicKeyJwk, d: 'secret' }),
    { code: 'device_key_private_material_rejected' });
  assert.throws(() => validateDeviceJwk({ kty: 'RSA', crv: 'P-256', x: key.publicKeyJwk.x, y: key.publicKeyJwk.y }),
    { code: 'device_key_alg_unsupported' });
  await assert.rejects(beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'file', publicKeyJwk: key.publicKeyJwk,
    scopes: ['terminal.execute', 'admin.everything'],
  }), { code: 'device_scope_exceeds_catalog' });
  const narrowed = await beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'file', publicKeyJwk: key.publicKeyJwk,
    scopes: ['terminal.read'],
  });
  assert.deepEqual(narrowed.scopes, ['terminal.read']);
});

test('cross-account adoption and enrollment are rejected', async () => {
  const { env } = fixture();
  const key = makeKey();
  await assert.rejects(beginDeviceEnrollment(env,
    { accountId: 'acct-b', source: 'session' },
    { instanceId: 'tinst_mac', storageClass: 'keychain', publicKeyJwk: key.publicKeyJwk }),
  { code: 'device_instance_not_found' });
  const { begun } = await enroll(env, key);
  await assert.rejects(compromiseDeviceKey(env, 'acct-b', begun.keyId),
    { code: 'device_key_not_found' });
  assert.deepEqual(await listDeviceKeys(env, 'acct-b'), []);
});

test('rotation swaps atomically with 15-minute retiring overlap and rotated_from chain', async () => {
  const { sqlite, env } = fixture();
  const first = makeKey();
  const { begun: firstBegun } = await enroll(env, first);
  const second = makeKey();
  // Rotation without the old key signature is refused.
  const begun = await beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'secure_enclave',
    publicKeyJwk: second.publicKeyJwk, mode: 'rotate',
  });
  await assert.rejects(activateDeviceEnrollment(env, {
    keyId: begun.keyId, popPayload: begun.popPayload, signature: second.sign(begun.popPayload),
  }), { code: 'device_rotation_old_key_signature_required' });
  const before = Math.floor(Date.now() / 1000);
  const activated = await activateDeviceEnrollment(env, {
    keyId: begun.keyId, popPayload: begun.popPayload,
    signature: second.sign(begun.popPayload), oldKeySignature: first.sign(begun.popPayload),
  });
  assert.equal(activated.rotatedFromId, firstBegun.keyId);
  const old = sqlite.prepare('SELECT * FROM agentsam_device_keys WHERE id=?').get(firstBegun.keyId);
  assert.equal(old.status, 'retiring');
  assert.ok(old.retire_after >= before + 900 && old.retire_after <= before + 905);
  const current = sqlite.prepare('SELECT * FROM agentsam_device_keys WHERE id=?').get(begun.keyId);
  assert.equal(current.status, 'active');
  assert.equal(current.rotated_from_id, firstBegun.keyId);
});

test('recovery revokes the lost key, records the path honestly, no fabricated chain', async () => {
  const { sqlite, env } = fixture();
  const lost = makeKey();
  const { begun: lostBegun } = await enroll(env, lost);
  const fresh = makeKey();
  const { begun, activated } = await enroll(env, fresh, { mode: 'recover', storageClass: 'file' });
  assert.equal(activated.state, 'active');
  const old = sqlite.prepare('SELECT * FROM agentsam_device_keys WHERE id=?').get(lostBegun.keyId);
  assert.equal(old.status, 'revoked');
  assert.ok(old.revoked_at);
  const current = sqlite.prepare('SELECT * FROM agentsam_device_keys WHERE id=?').get(begun.keyId);
  assert.equal(current.rotated_from_id, null);
  assert.equal(JSON.parse(current.metadata_json).recovery.path, 'session');
});

test('compromise revokes only provenance credentials, consumes codes, expires sessions', async () => {
  const { sqlite, env } = fixture();
  const key = makeKey();
  const { begun } = await enroll(env, key);
  const now = Math.floor(Date.now() / 1000);
  sqlite.prepare(`INSERT INTO terminal_connection_credentials
    (account_id,connection_id,credential_hash,prefix,scopes_json,issued_by_device_key_id)
    VALUES ('acct-a','conn_mac','minted-hash','agsc_mint','["terminal.read"]',?)`).run(begun.keyId);
  sqlite.prepare(`INSERT INTO terminal_enrollment_tokens
    (token_hash,account_id,instance_id,connection_id,expires_at)
    VALUES ('code-hash','acct-a','tinst_mac','conn_mac',?)`).run(now + 600);
  sqlite.prepare(`INSERT INTO terminal_sessions VALUES ('term_1','acct-a','tinst_mac','conn_mac','active',?)`)
    .run(now + 3600);
  const result = await compromiseDeviceKey(env, 'acct-a', begun.keyId);
  assert.equal(result.revokedCredentials, 1);
  assert.equal(result.consumedEnrollmentCodes, 1);
  assert.equal(result.expiredSessions, 1);
  const legacy = sqlite.prepare(
    "SELECT revoked_at_unix FROM terminal_connection_credentials WHERE credential_hash='live-credential-hash'",
  ).get();
  assert.equal(legacy.revoked_at_unix, null);
  const stored = sqlite.prepare('SELECT status FROM agentsam_device_keys WHERE id=?').get(begun.keyId);
  assert.equal(stored.status, 'compromised');
  // A compromised key can never re-enroll; recovery needs a new key.
  await assert.rejects(beginDeviceEnrollment(env, session, {
    instanceId: 'tinst_mac', storageClass: 'secure_enclave', publicKeyJwk: key.publicKeyJwk,
    mode: 'recover',
  }), { code: 'device_key_revoked' });
});

test('route: enrollment code authorizes begin bound to its instance; activate needs only PoP', async () => {
  const { sqlite, env } = fixture();
  const code = 'agsm-TEST-CODE-1234';
  const hash = crypto.createHash('sha256').update(code).digest('hex');
  sqlite.prepare(`INSERT INTO terminal_enrollment_tokens
    (token_hash,account_id,instance_id,connection_id,expires_at)
    VALUES (?,'acct-a','tinst_mac','conn_mac',?)`)
    .run(hash, Math.floor(Date.now() / 1000) + 600);
  const key = makeKey();
  const beginResponse = await handleDeviceEnrollmentRoute(new Request(
    'https://studio.example.test/api/machines/device-enrollment/begin',
    {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code, instanceId: 'tinst_someone_elses', storageClass: 'keychain',
        publicKeyJwk: key.publicKeyJwk,
      }),
    },
  ), env, { sessionAccount: async () => null });
  assert.equal(beginResponse.status, 201);
  const begun = await beginResponse.json();
  // Instance came from the code row, not the body.
  assert.equal(begun.instanceId, 'tinst_mac');
  // Code is single-use.
  const reuse = await handleDeviceEnrollmentRoute(new Request(
    'https://studio.example.test/api/machines/device-enrollment/begin',
    {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, storageClass: 'keychain', publicKeyJwk: makeKey().publicKeyJwk }),
    },
  ), env, { sessionAccount: async () => null });
  assert.equal(reuse.status, 403);
  const activateResponse = await handleDeviceEnrollmentRoute(new Request(
    'https://studio.example.test/api/machines/device-enrollment/activate',
    {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        keyId: begun.keyId, popPayload: begun.popPayload, signature: key.sign(begun.popPayload),
      }),
    },
  ), env, { sessionAccount: async () => null });
  assert.equal(activateResponse.status, 200);
  assert.equal((await activateResponse.json()).state, 'active');
});
