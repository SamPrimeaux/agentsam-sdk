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

});
