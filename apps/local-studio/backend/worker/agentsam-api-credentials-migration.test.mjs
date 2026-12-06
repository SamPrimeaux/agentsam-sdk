import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = readFileSync(
  new URL('../migrations/1450_agentsam_api_credential_identity.sql', import.meta.url),
  'utf8',
);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts(id) VALUES (\'acct-a\');');
  return db;
}

test('AgentSam credential migration creates the canonical credential and service registries', () => {
  const db = fixture();
  try {
    db.exec(migration);
    const credentialColumns = new Set(db.prepare('PRAGMA table_info(agentsam_api_credentials)').all().map((row) => row.name));
    for (const column of [
      'account_id', 'credential_hash', 'authority_type', 'client_type', 'subject_type',
      'subject_id', 'scopes_json', 'minted_by', 'rotated_from',
    ]) assert.ok(credentialColumns.has(column), column);

    const service = db.prepare("SELECT label, kind, metadata_json FROM agentsam_service_registry WHERE service_name='agentsam'").get();
    assert.equal(service.label, 'AgentSam');
    assert.equal(service.kind, 'platform');
    const metadata = JSON.parse(service.metadata_json);
    assert.equal(metadata.credential_kind, 'agentsam_api_credential');
    assert.equal(metadata.credential_storage, 'agentsam_api_credentials');
    assert.deepEqual(metadata.subject_types, ['account', 'repo', 'instance', 'connection']);
    assert.equal(metadata.secret_storage, false);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('AgentSam service registration is idempotent and preserves the legacy service row and existing credentials', () => {
  const db = fixture();
  try {
    db.exec(migration);
    db.prepare('INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json) VALUES (?,?,?,?)')
      .run('inneranimalmedia', 'Inner Animal Media', 'platform', JSON.stringify({ existing: true }));
    db.prepare(`INSERT INTO agentsam_api_credentials(
      id,account_id,credential_hash,prefix,label,authority_type,client_type,subject_type,subject_id,scopes_json,minted_by
    ) VALUES ('cred-a','acct-a','hash-a','aak_123456…','CLI','delegated','cli','account','acct-a','["account:read"]','user-a')`).run();

    db.exec(migration);

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agentsam_api_credentials').get().n, 1);
    assert.equal(db.prepare("SELECT id FROM agentsam_api_credentials WHERE id='cred-a'").get().id, 'cred-a');
    const legacy = JSON.parse(db.prepare("SELECT metadata_json FROM agentsam_service_registry WHERE service_name='inneranimalmedia'").get().metadata_json);
    assert.equal(legacy.existing, true);
    assert.equal(legacy.canonical_service_name, 'agentsam');
    assert.equal(legacy.legacy_alias, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agentsam_service_registry WHERE service_name='agentsam'").get().n, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});
