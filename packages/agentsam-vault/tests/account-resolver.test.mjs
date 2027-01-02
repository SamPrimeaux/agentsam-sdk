import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encryptVaultSecret,
  importVaultMasterKey,
  mintVaultMasterKeyV1,
  openVaultRow,
  resolveAccountCredential,
  resolveAccountCredentialById,
  storeAccountCredential,
} from '../src/index.js';

function makeDb(rows = []) {
  const audits = [];
  const writes = [];
  return {
    rows,
    audits,
    writes,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (!sql.includes('FROM user_secrets')) return { results: [] };
              let found = rows.filter((row) => row.account_id === args[0]
                && String(row.service_name).toLowerCase() === String(args[1]).toLowerCase()
                && row.kind === args[2] && row.is_active === 1);
              if (sql.includes('AND id = ?')) found = found.filter((row) => row.id === args[3]);
              if (sql.includes('AND secret_name = ?')) found = found.filter((row) => row.secret_name === args.at(-1));
              return { results: found.slice(0, 10) };
            },
            async first() {
              if (sql.includes('SELECT id, service_name, kind FROM user_secrets')) {
                return rows.find((row) => row.id === args[0] && row.account_id === args[1] && row.is_active === 1) || null;
              }
              if (sql.includes('SELECT id, kind, secret_type, is_active, scopes_json, metadata_json FROM user_secrets')) {
                return rows.find((row) => row.account_id === args[0]
                  && String(row.service_name).toLowerCase() === String(args[1]).toLowerCase()
                  && row.secret_name === args[2]) || null;
              }
              if (sql.includes('SELECT id FROM user_secrets')) {
                return rows.find((row) => row.account_id === args[0]
                  && row.secret_name === args[1] && row.service_name === args[2]) || null;
              }
              return null;
            },
            async run() {
              writes.push({ sql, args });
              if (sql.includes('INSERT INTO user_secrets')) {
                const [id, account_id, secret_name, secret_value_encrypted, secret_type, kind,
                  description, service_name, scopes_json, created_at, updated_at, metadata_json] = args;
                const existing = rows.find((row) => row.account_id === account_id
                  && row.secret_name === secret_name && row.service_name === service_name);
                if (existing) return {meta:{changes:0}};
                else rows.push({ id, account_id, secret_name, secret_value_encrypted, secret_type, kind,
                  description, service_name, is_active: 1, scopes_json, created_at, updated_at, metadata_json });
              }
              if (sql.includes('INSERT INTO secret_audit_log')) audits.push(args);
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

async function rowFor({ accountId, id, name, value, masterKey, kind = 'provider_key', purpose = null }) {
  const aad = `${accountId}:completeful:${name}`;
  return {
    id, account_id: accountId, secret_name: name, service_name: 'completeful',
    secret_value_encrypted: await encryptVaultSecret(await importVaultMasterKey(masterKey), value, aad),
    secret_type: kind === 'credential_bundle' ? 'token' : 'api_key', kind,
    scopes_json: '[]', is_active: 1, expires_at: null,
    metadata_json: JSON.stringify({ key_version: 1, aad_bound: true, last4: value.slice(-4), ...(purpose ? { purpose } : {}) }),
  };
}

test('resolveAccountCredential decrypts only the authenticated account record and audits use', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const rows = [await rowFor({ accountId: 'acct_a', id: 'usec_a', name: 'capp', value: 'capp_test_account_a', masterKey })];
  const db = makeDb(rows);
  const result = await resolveAccountCredential({ env: { VAULT_MASTER_KEY: masterKey }, db,
    accountId: 'acct_a', provider: 'Completeful', kind: 'provider_api_key', actor: 'workflow:run_1' });
  assert.equal(result.value, 'capp_test_account_a');
  assert.equal(result.credentialId, 'usec_a');
  assert.equal(result.connectionId, 'usec_a');
  assert.equal(result.accountId, 'acct_a');
  assert.equal(db.writes.some((write) => write.sql.includes('usage_count')), true);
  assert.equal(db.audits.length, 1);
});

test('resolveAccountCredentialById resolves the provider from an account-owned opaque reference', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const rows = [await rowFor({ accountId: 'acct_a', id: 'usec_runtime', name: 'runtime-token', value: 'runtime-secret', masterKey })];
  const db = makeDb(rows);
  const result = await resolveAccountCredentialById({ env: { VAULT_MASTER_KEY: masterKey }, db,
    accountId: 'acct_a', credentialId: 'usec_runtime', actor: 'agentsamd:runtime' });
  assert.equal(result.value, 'runtime-secret');
  assert.equal(result.provider, 'completeful');
  assert.equal(result.credentialId, 'usec_runtime');
  assert.equal(db.audits.length, 1);
  assert.equal(await resolveAccountCredentialById({ env: { VAULT_MASTER_KEY: masterKey }, db,
    accountId: 'acct_b', credentialId: 'usec_runtime' }), null);
});

test('resolveAccountCredential refuses cross-account references and ambiguous connections', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const rows = [
    await rowFor({ accountId: 'acct_a', id: 'usec_a', name: 'capp-a', value: 'capp_test_a', masterKey }),
    await rowFor({ accountId: 'acct_a', id: 'usec_b', name: 'capp-b', value: 'capp_test_b', masterKey }),
  ];
  const db = makeDb(rows);
  assert.equal(await resolveAccountCredential({ env: { VAULT_MASTER_KEY: masterKey }, db,
    accountId: 'acct_b', provider: 'completeful', credentialId: 'usec_a' }), null);
  await assert.rejects(() => resolveAccountCredential({ env: { VAULT_MASTER_KEY: masterKey }, db,
    accountId: 'acct_a', provider: 'completeful' }), /provider_connection_required/);
  const selected = await resolveAccountCredential({ env: { VAULT_MASTER_KEY: masterKey }, db,
    accountId: 'acct_a', provider: 'completeful', connectionId: 'usec_b' });
  assert.equal(selected.value, 'capp_test_b');
});

test('storeAccountCredential encrypts generated app secrets and purpose-scopes resolution', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const db = makeDb([]);
  const env = { DB: db, VAULT_MASTER_KEY: masterKey };
  const secret = ['whsec', 'test_generated_signing_secret'].join('_');
  const stored = await storeAccountCredential({ env, accountId: 'acct_a', provider: 'completeful',
    secretName: 'webhook:shop_1:order:created', value: secret, kind: 'app_secret',
    purpose: 'webhook_signing', resourceScope: 'shop_1:order:created', description: 'Webhook signing secret' });
  assert.equal(stored.reused, false);
  const row = db.rows[0];
  assert.notEqual(row.secret_value_encrypted, secret);
  const opened = await openVaultRow(env, row, 'acct_a:completeful:webhook:shop_1:order:created');
  assert.equal(opened.value, secret);
  const resolved = await resolveAccountCredential({ env, db, accountId: 'acct_a', provider: 'completeful',
    kind: 'app_secret', purpose: 'webhook_signing', secretName: 'webhook:shop_1:order:created' });
  assert.equal(resolved.value, secret);
  assert.equal(resolved.purpose, 'webhook_signing');
  const reused = await storeAccountCredential({ env, accountId: 'acct_a', provider: 'completeful',
    secretName: 'webhook:shop_1:order:created', value: 'different-value', kind: 'app_secret',
    purpose: 'webhook_signing', resourceScope: 'shop_1:order:created' });
  assert.equal(reused.reused, true);
  assert.equal(db.rows.length, 1);
});

test('writes isolate service names, deny inactive reuse, and preserve scope', async () => {
  const db = makeDb([]);
  const env = {DB:db,VAULT_MASTER_KEY:mintVaultMasterKeyV1()};
  const base = {env,accountId:'acct_a',secretName:'default',value:'a-credential-value',kind:'provider_key',secretType:'api_key'};
  const a = await storeAccountCredential({...base,provider:'google'});
  const b = await storeAccountCredential({...base,provider:'gemini',value:'b-credential-value'});
  assert.notEqual(a.credentialId,b.credentialId);
  const before = db.rows[0].secret_value_encrypted;
  await assert.rejects(()=>storeAccountCredential({...base,provider:'google',resourceScope:'other'}), /vault_secret_scope_conflict/);
  assert.equal(db.rows[0].secret_value_encrypted,before);
  db.rows[0].is_active=0;
  await assert.rejects(()=>storeAccountCredential({...base,provider:'google'}), /vault_secret_inactive_conflict/);
  assert.equal(db.rows[1].is_active,1);
});
test('concurrent creator cannot overwrite the winning ciphertext', async () => {
  const db = makeDb([]);
  const env = {DB:db,VAULT_MASTER_KEY:mintVaultMasterKeyV1()};
  const base = {env,accountId:'acct_a',provider:'completeful',secretName:'race',kind:'provider_key',secretType:'api_key'};
  const results = await Promise.all([storeAccountCredential({...base,value:'first-secret'}),storeAccountCredential({...base,value:'second-secret'})]);
  assert.equal(db.rows.length,1);
  assert.equal(results[0].credentialId,results[1].credentialId);
  assert.equal(results.filter(x=>x.reused).length,1);
});

test('scoped resolution denies missing, empty, malformed and differently scoped grants before decrypting', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const row = await rowFor({ accountId: 'acct_a', id: 'usec_scope', name: 'token', value: 'test_secret', masterKey });
  const db = makeDb([row]);
  const input = { env: { VAULT_MASTER_KEY: masterKey }, db, accountId: 'acct_a', provider: 'completeful', credentialId: row.id, scope: 'read' };
  for (const invalid of [null, '[]', '{}', '"read"', '[1]', '[', '["write"]', '["read",null]']) {
    row.scopes_json = invalid;
    await assert.rejects(() => resolveAccountCredential(input), /credential_scope_not_granted/);
  }
  assert.equal(db.audits.length, 0);
  row.scopes_json = '["read"]';
  assert.equal((await resolveAccountCredential(input)).value, 'test_secret');
  await assert.rejects(() => resolveAccountCredential({...input, connectionId: 'other'}), /credential_selector_conflict/);
});
