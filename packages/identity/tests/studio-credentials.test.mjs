import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { lookupAccountApiKey } from '../src/core/account-api-key.js';
import { lookupServiceApiKey } from '../src/core/service-api-key.js';
import {
  issueDelegatedCredential,
  mintStudioCredential,
  rotateStudioCredential,
  revokeStudioCredential,
} from '../src/core/studio-credentials.js';

function wrapD1(sqlite) {
  return {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const make = (args) => ({
        bind: (...next) => make([...args, ...next]),
        async first() { return statement.get(...args) ?? null; },
        async all() { return { results: statement.all(...args) }; },
        async run() {
          const result = statement.run(...args);
          return { meta: { changes: Number(result.changes || 0) } };
        },
      });
      return make([]);
    },
  };
}

function createDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE agentsam_api_credentials (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      credential_hash TEXT NOT NULL UNIQUE,
      prefix TEXT NOT NULL,
      label TEXT NOT NULL,
      authority_type TEXT NOT NULL DEFAULT 'service',
      client_type TEXT NOT NULL DEFAULT 'ci',
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      scopes_json TEXT NOT NULL DEFAULT '[]',
      created_at_unix INTEGER NOT NULL,
      expires_at_unix INTEGER,
      revoked_at_unix INTEGER,
      last_used_at_unix INTEGER,
      minted_by TEXT,
      rotated_from TEXT,
      parent_credential_id TEXT,
      delegation_max_ttl_seconds INTEGER,
      agent_run_id TEXT
    );
    CREATE TABLE agentsam_capabilities (
      capability_key TEXT PRIMARY KEY,
      domain TEXT NOT NULL,
      is_mutating INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE agentsam_account_policy (
      account_id TEXT PRIMARY KEY,
      subagents_enabled INTEGER NOT NULL DEFAULT 0,
      terminal_enabled INTEGER NOT NULL DEFAULT 0,
      mcp_enabled INTEGER NOT NULL DEFAULT 0,
      max_spawn_depth INTEGER NOT NULL DEFAULT 3
    );
    CREATE TABLE auth_event_log (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      event_type TEXT,
      status TEXT,
      provider TEXT,
      metadata_json TEXT
    );
    INSERT INTO accounts (id) VALUES ('acct_test');
    INSERT INTO agentsam_capabilities (capability_key, domain, is_mutating, is_active) VALUES
      ('models.list', 'models', 0, 1),
      ('models.invoke', 'models', 1, 1),
      ('kms.encrypt', 'kms', 1, 1);
    INSERT INTO agentsam_account_policy (account_id, subagents_enabled, terminal_enabled, mcp_enabled, max_spawn_depth)
      VALUES ('acct_test', 1, 1, 1, 3);
  `);
  return { sqlite, db: wrapD1(sqlite) };
}

describe('canonical studio credentials (mint/validate/rotate round-trip)', () => {
  it('mints an account credential that validates and is hash-only at rest', async () => {
    const { sqlite, db } = createDb();
    const minted = await mintStudioCredential({ DB: db }, { accountId: 'acct_test' });
    assert.match(minted.secret_once, /^aak_/);
    const row = sqlite.prepare('SELECT credential_hash, prefix FROM agentsam_api_credentials WHERE id = ?').get(minted.id);
    assert.equal(row.credential_hash, createHash('sha256').update(minted.secret_once).digest('hex'));
    assert.notEqual(row.credential_hash, minted.secret_once);
    const resolved = await lookupAccountApiKey(db, minted.secret_once);
    assert.equal(resolved?.accountId, 'acct_test');
    assert.equal(await lookupAccountApiKey(db, 'aak_bogus'), null);
  });

  it('keeps multiple independent account keys active with optional expiry', async () => {
    const { sqlite, db } = createDb();
    const expiresAtUnix = Math.floor(Date.now() / 1000) + 3600;
    const first = await mintStudioCredential({ DB: db }, { accountId: 'acct_test', name: 'Desktop', expiresAtUnix: null });
    const second = await mintStudioCredential({ DB: db }, { accountId: 'acct_test', name: 'CLI', expiresAtUnix });
    assert.notEqual(first.id, second.id);
    assert.equal(sqlite.prepare('SELECT expires_at_unix FROM agentsam_api_credentials WHERE id=?').get(first.id).expires_at_unix, null);
    assert.equal(sqlite.prepare('SELECT expires_at_unix FROM agentsam_api_credentials WHERE id=?').get(second.id).expires_at_unix, expiresAtUnix);
    assert.equal((await lookupAccountApiKey(db, first.secret_once))?.id, first.id);
    assert.equal((await lookupAccountApiKey(db, second.secret_once))?.id, second.id);
    await revokeStudioCredential({ DB: db }, { accountId: 'acct_test', credentialId: first.id });
    assert.equal(await lookupAccountApiKey(db, first.secret_once), null);
    assert.equal((await lookupAccountApiKey(db, second.secret_once))?.id, second.id);
  });

  it('mints a service credential, rotates it, and the old secret stops validating', async () => {
    const { db } = createDb();
    const minted = await mintStudioCredential({ DB: db }, {
      accountId: 'acct_test', kind: 'service', scopes: ['models.list'], permissions: 'custom',
    });
    assert.match(minted.secret_once, /^brk_/);
    assert.equal((await lookupServiceApiKey(db, minted.secret_once))?.accountId, 'acct_test');
    const rotated = await rotateStudioCredential({ DB: db }, {
      accountId: 'acct_test', credentialId: minted.id,
    });
    assert.match(rotated.secret_once, /^brk_/);
    assert.equal(rotated.rotated_from, minted.id);
    assert.equal((await lookupServiceApiKey(db, rotated.secret_once))?.id, rotated.id);
    assert.equal(await lookupServiceApiKey(db, minted.secret_once), null);
  });

  it('revocation ends validation immediately', async () => {
    const { db } = createDb();
    const minted = await mintStudioCredential({ DB: db }, { accountId: 'acct_test' });
    assert.ok((await lookupAccountApiKey(db, minted.secret_once))?.id);
    const revoked = await revokeStudioCredential({ DB: db }, { accountId: 'acct_test', credentialId: minted.id });
    assert.equal(revoked.ok, true);
    assert.equal(await lookupAccountApiKey(db, minted.secret_once), null);
  });

  it('a delegation root issues a child that dies with the root', async () => {
    const { db } = createDb();
    const root = await mintStudioCredential({ DB: db }, {
      accountId: 'acct_test', kind: 'service', scopes: ['models.list'],
      permissions: 'custom', delegationMaxTtlSeconds: 900,
    });
    const child = await issueDelegatedCredential({ DB: db }, {
      accountId: root.account_id, parentCredentialId: root.id, scopes: ['models.list'],
    });
    assert.match(child.secret_once, /^brk_/);
    assert.equal((await lookupServiceApiKey(db, child.secret_once))?.id, child.id);
    await revokeStudioCredential({ DB: db }, { accountId: 'acct_test', credentialId: root.id });
    assert.equal(await lookupServiceApiKey(db, child.secret_once), null);
  });
});

it('rechecks exact KMS ceiling even if persisted root changes after issuance', async () => {
  const { sqlite, db } = createDb();
  const root = await mintStudioCredential({ DB: db }, {
    accountId:'acct_test',kind:'service',scopes:['kms.encrypt'],delegationMaxTtlSeconds:900,
  });
  const child=await issueDelegatedCredential({ DB:db },{
    accountId:root.account_id,parentCredentialId:root.id,scopes:['kms.encrypt'],
  });
  assert.equal((await lookupServiceApiKey(db,child.secret_once))?.id,child.id);
  sqlite.prepare('UPDATE agentsam_api_credentials SET scopes_json=? WHERE id=?').run(JSON.stringify(['kms.*']),root.id);
  assert.equal(await lookupServiceApiKey(db,child.secret_once),null);
});

it('stages replacement without revoking working credential; rejects duplicate pending replacement and malformed expirations',async()=>{
  const {sqlite,db}=createDb();
  const env={DB:db};
  const first=await mintStudioCredential(env,{accountId:'acct_test',name:'existing'});
  const replacement=await rotateStudioCredential(env,{accountId:'acct_test',credentialId:first.id,preservePrevious:true});
  assert.equal((await lookupAccountApiKey(db,first.secret_once)).id,first.id);
  assert.equal((await lookupAccountApiKey(db,replacement.secret_once)).id,replacement.id);
  await assert.rejects(rotateStudioCredential(env,{accountId:'acct_test',credentialId:first.id,preservePrevious:true}),/credential_rotation_conflict/);
  await revokeStudioCredential(env,{accountId:'acct_test',credentialId:first.id});
  assert.equal(await lookupAccountApiKey(db,first.secret_once),null);
  assert.equal((await lookupAccountApiKey(db,replacement.secret_once)).id,replacement.id);
  for(const expiry of [0,-1,1,NaN,'not-a-date',1.5])
    await assert.rejects(mintStudioCredential(env,{accountId:'acct_test',expiresAtUnix:expiry}),/credential_expiration_invalid/);
  sqlite.close();
});
