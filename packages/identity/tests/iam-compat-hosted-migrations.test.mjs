import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const MIGRATIONS = path.join(ROOT, 'apps/local-studio/backend/migrations');

describe('Local Studio hosted IAM-compatible D1 migrations', () => {
  it('adds durable recovery and credential-reference tables to the existing business schema', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL DEFAULT 'active');`);
    db.exec(fs.readFileSync(path.join(MIGRATIONS, '1401_identity_recovery_attempts.sql'), 'utf8'));
    db.exec(fs.readFileSync(path.join(MIGRATIONS, '1402_identity_provider_connections.sql'), 'utf8'));

    const recoveryColumns = new Set(db.prepare('PRAGMA table_info(identity_recovery_attempts)').all().map((row) => row.name));
    for (const column of ['user_id', 'email', 'channel', 'purpose', 'code_hash', 'status', 'attempt_count', 'expires_at', 'metadata_json']) {
      assert.ok(recoveryColumns.has(column), `recovery schema includes ${column}`);
    }
    const providerColumns = new Set(db.prepare('PRAGMA table_info(identity_provider_connections)').all().map((row) => row.name));
    for (const column of ['user_id', 'provider', 'credential_ref', 'granted_scopes_json', 'expires_at', 'refreshable']) {
      assert.ok(providerColumns.has(column), `provider connection schema includes ${column}`);
    }

    db.prepare('INSERT INTO accounts (id) VALUES (?)').run('acct_1');
    db.prepare(`INSERT INTO identity_recovery_attempts (id, user_id, email, channel, purpose, code_hash, status, expires_at)
      VALUES ('recovery_1', 'acct_1', 'user@example.test', 'email', 'password_reset', 'hmac', 'pending', 9999999999)`).run();
    assert.throws(() => db.prepare(`INSERT INTO identity_recovery_attempts
      (id, user_id, email, channel, purpose, code_hash, status, expires_at)
      VALUES ('recovery_2', 'acct_1', 'USER@example.test', 'email', 'password_reset', 'hmac2', 'pending', 9999999999)`).run());

    db.prepare(`INSERT INTO identity_provider_connections
      (id, user_id, provider, credential_ref) VALUES ('ipc_1', 'acct_1', 'google', 'vault:ref/google')`).run();
    assert.throws(() => db.prepare(`INSERT INTO identity_provider_connections
      (id, user_id, provider, credential_ref) VALUES ('ipc_2', 'acct_1', 'google', 'vault:ref/google-2')`).run());
    db.close();
  });


  it('preserves existing provider tokens while adding independent Local Studio ownership', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE user_oauth_tokens (
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        account_identifier TEXT NOT NULL DEFAULT '',
        expires_at INTEGER,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
        access_token_encrypted TEXT,
        refresh_token_encrypted TEXT,
        scopes TEXT,
        metadata_json TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        revoked_at INTEGER,
        last_refresh_at INTEGER,
        last_refresh_error_code TEXT,
        refresh_failure_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, provider, account_identifier)
      );
      CREATE INDEX idx_user_oauth_tokens_account_provider ON user_oauth_tokens(account_id, provider);
      CREATE INDEX idx_user_oauth_tokens_active_lookup
        ON user_oauth_tokens(account_id, provider, account_identifier, updated_at DESC)
        WHERE is_active = 1 AND revoked_at IS NULL;
      INSERT INTO user_oauth_tokens (account_id, provider, account_identifier, access_token_encrypted, metadata_json)
      VALUES
        ('acct_1', 'github', 'github-user', 'cipher-local', '{"oauth_owner":"local-studio","oauth_client_id":"local-client","product":"local-studio"}'),
        ('acct_1', 'google_drive', 'drive-user', 'cipher-legacy-local', '{"product":"agentsam-work"}'),
        ('acct_1', 'google_gmail', 'gmail-user', 'cipher-iam', '{"connect_surface":"gmail"}');
    `);
    db.exec(fs.readFileSync(path.join(MIGRATIONS, '1403_user_oauth_tokens_owner_scoping.sql'), 'utf8'));

    const columns = new Set(db.prepare('PRAGMA table_info(user_oauth_tokens)').all().map((row) => row.name));
    assert.ok(columns.has('oauth_owner'));
    assert.ok(columns.has('oauth_client_id'));
    const local = db.prepare(`SELECT oauth_owner, oauth_client_id, access_token_encrypted, metadata_json
      FROM user_oauth_tokens WHERE account_id='acct_1' AND provider='github'`).get();
    assert.equal(local.oauth_owner, 'local-studio');
    assert.equal(local.oauth_client_id, 'local-client');
    assert.equal(local.access_token_encrypted, 'cipher-local');

    const legacyLocal = db.prepare(`SELECT oauth_owner, oauth_client_id, access_token_encrypted, metadata_json
      FROM user_oauth_tokens WHERE account_id='acct_1' AND provider='google_drive'`).get();
    assert.equal(legacyLocal.oauth_owner, 'local-studio');
    assert.equal(legacyLocal.oauth_client_id, 'legacy-local-studio');
    assert.equal(JSON.parse(legacyLocal.metadata_json).product, 'local-studio');

    const iam = db.prepare(`SELECT oauth_owner, oauth_client_id, access_token_encrypted
      FROM user_oauth_tokens WHERE account_id='acct_1' AND provider='google_gmail'`).get();
    assert.equal(iam.oauth_owner, 'inneranimalmedia');
    assert.equal(iam.oauth_client_id, 'legacy-inneranimalmedia');
    assert.equal(iam.access_token_encrypted, 'cipher-iam');

    db.prepare(`INSERT INTO user_oauth_tokens (account_id, oauth_owner, oauth_client_id, provider, account_identifier)
      VALUES ('acct_1', 'local-studio', 'local-client', 'google_gmail', 'gmail-user')`).run();
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM user_oauth_tokens
      WHERE account_id='acct_1' AND provider='google_gmail' AND account_identifier='gmail-user'`).get().count, 2);
    db.close();
  });
});
