import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { assertApprovalStepUp, handlePasskeyRoutes, vaultAction, vaultStepUp } from './passkeys.js';
import { handleStudioAgentSettings } from './studio-agents-settings.js';

const migration = readFileSync(new URL('../../../../migrations/d1/20261227_account_passkeys.sql', import.meta.url), 'utf8');
const ORIGIN = 'https://studio.example.test';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY, meta_json TEXT NOT NULL DEFAULT '{}');
    INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b');
    CREATE TABLE agentsam_approval_queue(
      id TEXT PRIMARY KEY, account_id TEXT, status TEXT DEFAULT 'pending', risk_level TEXT,
      tool_key TEXT, action_summary TEXT, sanitized_input_json TEXT DEFAULT '{}',
      metadata_json TEXT DEFAULT '{}', expires_at INTEGER);
    INSERT INTO agentsam_approval_queue(id,account_id,risk_level,tool_key,action_summary) VALUES
      ('high1','acct-a','high','terminal','Run deploy'),
      ('high2','acct-a','high','terminal','Run deploy'),
      ('low1','acct-a','low','notify','Send note');
  `);
  sqlite.exec(migration);
  sqlite.exec(readFileSync(new URL('../../../../migrations/d1/20261227_account_passkeys_device_keys.sql', import.meta.url), 'utf8'));
  const DB = { prepare(sql) {
    const stmt = sqlite.prepare(sql); let params = [];
    const bound = {
      bind(...v) { params = v; return bound; },
      first: async () => stmt.get(...params) || null,
      all: async () => ({ results: stmt.all(...params) }),
      run: async () => ({ meta: { changes: stmt.run(...params).changes } }),
    };
    return bound;
  } };
  return { sqlite, env: { DB } };
}

// Minimal CBOR for a "none" attestation: a software authenticator.
function cbor(value) {
  const head = (major, n) => n < 24 ? Buffer.from([(major << 5) | n])
    : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -value - 1);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

function authenticator() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const id = crypto.randomBytes(16);
  let counter = 0;
  const authData = (flags, extra = Buffer.alloc(0)) => {
    const count = Buffer.alloc(4); count.writeUInt32BE(++counter);
    return Buffer.concat([crypto.createHash('sha256').update('studio.example.test').digest(), Buffer.from([flags]), count, extra]);
  };
  const client = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin }));
  const shell = (response) => ({
    id: id.toString('base64url'), rawId: id.toString('base64url'), type: 'public-key',
    clientExtensionResults: {}, response,
  });
  return {
    create(options, origin = ORIGIN) {
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1],
        [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
      const length = Buffer.alloc(2); length.writeUInt16BE(id.length);
      const data = authData(0x45, Buffer.concat([Buffer.alloc(16), length, id, cose]));
      return shell({
        clientDataJSON: client('webauthn.create', options.challenge, origin).toString('base64url'),
        attestationObject: cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', data]])).toString('base64url'),
        transports: ['internal'],
      });
    },
    get(options, { origin = ORIGIN, flags = 0x05 } = {}) {
      const data = authData(flags);
      const json = client('webauthn.get', options.challenge, origin);
      const signed = Buffer.concat([data, crypto.createHash('sha256').update(json).digest()]);
      return shell({
        clientDataJSON: json.toString('base64url'), authenticatorData: data.toString('base64url'),
        signature: crypto.sign('sha256', signed, privateKey).toString('base64url'),
      });
    },
  };
}

const call = async (env, path, body, accountId = 'acct-a') => {
  const request = new Request(`${ORIGIN}/api/security/passkeys${path}`,
    body ? { method: 'POST', body: JSON.stringify(body) } : {});
  const response = await handlePasskeyRoutes(request, env, { accountId, email: 'a@example.test' });
  return { status: response.status, ...await response.json() };
};
const request = () => new Request(`${ORIGIN}/api/approve`, { method: 'POST' });
const approve = (env, id, assertion) => assertApprovalStepUp(request(), env, 'acct-a', id, assertion);

async function register(env, device) {
  const { options } = await call(env, '/register-options', {});
  return call(env, '/register', { response: device.create(options), label: 'Test phone' });
}

test('no passkey: approvals behave exactly as before', async () => {
  const { env } = fixture();
  await approveWith(env, 'high1');
});

test('high risk needs a passkey assertion bound to that one approval', async () => {
  const { env, sqlite } = fixture();
  const device = authenticator();
  assert.equal((await register(env, device)).status, 201);
  await assert.rejects(approveWith(env, 'high1'), { code: 'passkey_required' });
  await assert.rejects(assertApprovalStepUp(null, env, 'acct-a', 'high1'), { code: 'passkey_required' });
  await approveWith(env, 'low1');

  const { options } = await call(env, '/approval-options', { approvalId: 'high1' });
  const assertion = device.get(options);
  // Not usable for a different approval with identical text.
  await call(env, '/approval-options', { approvalId: 'high2' });
  await assert.rejects(approveWith(env, 'high2', assertion), { code: 'passkey_verification_failed' });
  await approveWith(env, 'high1', assertion);
  // Single use.
  await assert.rejects(approveWith(env, 'high1', assertion), { code: 'passkey_challenge_expired' });
  assert.match(sqlite.prepare("SELECT metadata_json m FROM agentsam_approval_queue WHERE id='high1'").get().m, /step_up_verified/);
});

test('changed action, wrong origin and no user verification are refused', async () => {
  const { env, sqlite } = fixture();
  const device = authenticator();
  await register(env, device);
  let { options } = await call(env, '/approval-options', { approvalId: 'high1' });
  const assertion = device.get(options);
  sqlite.exec(`UPDATE agentsam_approval_queue SET sanitized_input_json='{"cmd":"rm"}' WHERE id='high1'`);
  await assert.rejects(approveWith(env, 'high1', assertion), { code: 'passkey_action_changed' });
  ({ options } = await call(env, '/approval-options', { approvalId: 'high1' }));
  await assert.rejects(approveWith(env, 'high1', device.get(options, { origin: 'https://evil.test' })), { code: 'passkey_verification_failed' });
  await assert.rejects(approveWith(env, 'high1', device.get(options, { flags: 0x01 })), { code: 'passkey_verification_failed' });
});

test('a session alone cannot add, remove or weaken once a passkey exists', async () => {
  const { env } = fixture();
  const device = authenticator();
  await register(env, device);
  assert.equal((await call(env, '/register-options', {})).error, 'passkey_required');
  const [{ id }] = (await call(env, '')).passkeys;
  assert.equal((await call(env, '/remove', { id })).error, 'passkey_required');
  assert.equal((await call(env, '/level', { level: 'all' })).error, 'passkey_required');
  // Another account cannot see or remove it.
  assert.equal((await call(env, '', null, 'acct-b')).passkeys.length, 0);

  let { options } = await call(env, '/manage-options', { action: 'level:all' });
  assert.equal((await call(env, '/level', { level: 'all', assertion: device.get(options) })).level, 'all');
  await assert.rejects(approveWith(env, 'low1'), { code: 'passkey_required' });
  ({ options } = await call(env, '/manage-options', { action: `remove:${id}` }));
  assert.equal((await call(env, '/remove', { id, assertion: device.get(options) })).status, 200);
  await approveWith(env, 'high1');
});

test('loosening the execution policy needs the passkey', async () => {
  const { env, sqlite } = fixture();
  sqlite.exec("CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY, approval_mode TEXT, version INTEGER DEFAULT 1, updated_at TEXT)");
  sqlite.exec("INSERT INTO agentsam_account_policy(account_id,approval_mode) VALUES ('acct-a','ask')");
  const device = authenticator();
  await register(env, device);
  const put = async (body) => (await handleStudioAgentSettings(new Request(`${ORIGIN}/api/settings/agents/policy`, {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body),
  }), env, 'acct-a')).json();
  assert.equal((await put({ approvalMode: 'auto' })).error, 'passkey_required');
  const { options } = await call(env, '/manage-options', { action: 'policy:auto' });
  assert.equal((await put({ approvalMode: 'auto', passkey: device.get(options) })).policy.approvalMode, 'auto');
  assert.equal((await put({ approvalMode: 'ask' })).policy.approvalMode, 'ask');
});

/** Stands in for the Secure Enclave: P-256, raw r||s over the challenge bytes. */
function deviceKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    jwk: JSON.stringify(publicKey.export({ format: 'jwk' })),
    assert: (thumbprint, challenge) => ({ type: 'device', id: thumbprint,
      signature: crypto.sign('sha256', Buffer.from(challenge, 'base64url'),
        { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }),
  };
}

const approveWith = (env, id, assertion, accountId = 'acct-a') => assertApprovalStepUp(
  new Request(`${ORIGIN}/api/x`, { method: 'POST' }), env, accountId, id, assertion);

test('a first device key enrolls directly and approves one action with a signature', async () => {
  const { env } = fixture();
  const mac = deviceKey();
  const enrolled = await call(env, '/device-request', { publicKeyJWK: mac.jwk });
  assert.equal(enrolled.enrolled, true);
  const options = async (id) => (await call(env, '/approval-options', { approvalId: id, method: 'device' })).options;

  const proof = mac.assert(enrolled.thumbprint, (await options('high1')).challenge);
  await assert.rejects(approveWith(env, 'high2', proof), { code: 'passkey_challenge_expired' });
  await approveWith(env, 'high1', proof);

  const forged = deviceKey().assert(enrolled.thumbprint, (await options('high2')).challenge);
  await assert.rejects(approveWith(env, 'high2', forged), { code: 'passkey_verification_failed' });
});

test('with a passkey on file, a new device key needs that passkey to authorize it', async () => {
  const { env, sqlite } = fixture();
  const phone = authenticator();
  const registration = await call(env, '/register-options', {});
  await call(env, '/register', { response: phone.create(registration.options), label: 'Phone' });

  const mac = deviceKey();
  const request = await call(env, '/device-request', { publicKeyJWK: mac.jwk });
  assert.equal(request.enrolled, false);
  const count = () => sqlite.prepare("SELECT COUNT(*) n FROM account_passkeys WHERE kind='device'").get().n;
  assert.equal(count(), 0);

  const denied = await call(env, '/device-authorize', { thumbprint: request.thumbprint });
  assert.equal(denied.status, 409);
  assert.equal(count(), 0);

  const { options } = await call(env, '/manage-options', { action: `device:${request.thumbprint}` });
  const ok = await call(env, '/device-authorize', { thumbprint: request.thumbprint, assertion: phone.get(options) });
  assert.equal(ok.status, 201);
  assert.equal(count(), 1);
});

test('a device key works only for the account that enrolled it', async () => {
  const { env } = fixture();
  const mac = deviceKey();
  const enrolled = await call(env, '/device-request', { publicKeyJWK: mac.jwk });
  const response = await call(env, '/approval-options', { approvalId: 'high1', method: 'device' }, 'acct-b');
  assert.equal(response.status, 409);
  assert.equal(enrolled.enrolled, true);
  assert.equal((await call(env, '/device-request', { publicKeyJWK: '{"kty":"EC"}' })).status, 400);
});

test('browser options preserve the exact credential allowlist and UV without stale transport hints', async () => {
  const { env, sqlite } = fixture();
  const browser = authenticator();
  assert.equal((await register(env, browser)).status, 201);
  const [{ credential_id, transports_json }] = sqlite.prepare("SELECT credential_id,transports_json FROM account_passkeys WHERE account_id='acct-a'").all();
  assert.deepEqual(JSON.parse(transports_json), ['internal']);
  const { options } = await call(env, '/approval-options', { approvalId: 'high1' });
  assert.equal(options.rpId, 'studio.example.test');
  assert.equal(options.userVerification, 'required');
  assert.deepEqual(options.allowCredentials.map(key => key.id), [credential_id]);
  assert.equal(options.allowCredentials[0].transports, undefined);
  // Retrying gets a new challenge, never a reusable approval.
  const retry = await call(env, '/approval-options', { approvalId: 'high1' });
  assert.notEqual(retry.options.challenge, options.challenge);
  await assert.rejects(approveWith(env, 'high1', browser.get(options)), { code: 'passkey_verification_failed' });
  await approveWith(env, 'high1', browser.get(retry.options));
});

test('a browser cannot replace a valid native challenge when only a desktop key is enrolled', async () => {
  const { env } = fixture();
  const mac = deviceKey();
  const enrolled = await call(env, '/device-request', { publicKeyJWK: mac.jwk });
  const native = await call(env, '/approval-options', { approvalId: 'high1', method: 'device' });
  const unavailable = await call(env, '/approval-options', { approvalId: 'high1' });
  assert.equal(unavailable.status, 409);
  assert.equal(unavailable.error, 'passkey_not_registered');
  await approveWith(env, 'high1', mac.assert(enrolled.thumbprint, native.options.challenge));

  const management = await call(env, '/manage-options', { action: 'level:all', method: 'device' });
  assert.equal((await call(env, '/manage-options', { action: 'level:all' })).error, 'passkey_not_registered');
  const result = await call(env, '/level', { level: 'all', assertion: mac.assert(enrolled.thumbprint, management.options.challenge) });
  assert.equal(result.level, 'all');
});

test('unavailable native method cannot replace valid browser challenge; expired rows cannot be confirmed', async () => {
  const { env, sqlite } = fixture();
  const browser = authenticator();
  await register(env, browser);
  const { options } = await call(env, '/approval-options', { approvalId: 'high1' });
  assert.equal((await call(env, '/approval-options', { approvalId: 'high1', method: 'device' })).error, 'device_key_not_enrolled');
  await approveWith(env, 'high1', browser.get(options));
  const second = await call(env, '/approval-options', { approvalId: 'high2' });
  sqlite.exec("UPDATE agentsam_approval_queue SET expires_at=1 WHERE id='high2'");
  await assert.rejects(approveWith(env, 'high2', browser.get(second.options)), { code: 'approval_expired' });
  assert.equal((await call(env, '/approval-options', { approvalId: 'high2' })).error, 'approval_expired');
});

test('a saved-key change is confirmed for that exact change, once', async () => {
  const { env } = fixture();
  const step = (action, assertion, account = 'acct-a') => vaultStepUp(
    new Request(`${ORIGIN}/api/vault/unwrap`, { method: 'POST' }), env, account, action, assertion);
  // No key registered: nothing changes for the account.
  assert.equal(await step(vaultAction.reveal('usec_1')), null);

  const mac = deviceKey();
  const enrolled = await call(env, '/device-request', { publicKeyJWK: mac.jwk });
  const refused = await step(vaultAction.reveal('usec_1'));
  assert.deepEqual(refused, { status: 409, body: { ok: false, error: 'passkey_required', action: 'vault:reveal:usec_1' } });

  const confirm = async (action) => {
    const { options } = await call(env, '/manage-options', { action, method: 'device' });
    return mac.assert(enrolled.thumbprint, options.challenge);
  };
  const proof = await confirm(refused.body.action);
  // Proof for reading one key cannot delete it, or read another.
  assert.equal((await step(vaultAction.remove('usec_1'), proof)).body.error, 'passkey_challenge_expired');
  assert.equal((await step(vaultAction.reveal('usec_2'), proof)).body.error, 'passkey_challenge_expired');
  assert.equal(await step(vaultAction.reveal('usec_1'), proof), null);
  assert.equal((await step(vaultAction.reveal('usec_1'), proof)).status, 409);

  const replace = vaultAction.replace('openai', 'Main');
  assert.equal(await step(replace, await confirm(replace)), null);
  assert.equal(await step(vaultAction.remove('usec_1'), undefined, 'acct-b'), null);
});
