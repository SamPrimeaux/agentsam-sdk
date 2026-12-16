import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const migration = fs.readFileSync(new URL('../migrations/1473_agentsam_rc_dcr_filesystem_scope_catchup.sql', import.meta.url), 'utf8');
const audience = 'https://agentsam.inneranimalmedia.com/mcp';

test('RC DCR scope catch-up enables filesystem re-consent without widening existing grants', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE oauth_clients (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL UNIQUE,
      allowed_scopes TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE identity_oauth_resources (
      id TEXT PRIMARY KEY,
      audience TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE identity_oauth_scopes (
      scope TEXT PRIMARY KEY,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE identity_oauth_resource_scopes (
      resource_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      required INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE oauth_client_grants (client_id TEXT NOT NULL, granted_scopes_json TEXT NOT NULL);
    CREATE TABLE oauth_access_tokens (client_id TEXT NOT NULL, scopes_json TEXT NOT NULL);
  `);

  db.prepare('INSERT INTO identity_oauth_resources (id,audience,is_active) VALUES (?,?,1)').run('res_rc', audience);
  const scopes = [
    ['terminal.read', 1, 0], ['terminal.execute', 1, 0], ['file.read', 1, 0], ['file.write', 1, 0],
    ['iam:profile', 1, 1], ['mcp:userinfo', 1, 1], ['mcp:tools', 1, 1], ['retired.scope', 0, 0],
  ];
  for (const [scope, active, required] of scopes) {
    db.prepare('INSERT INTO identity_oauth_scopes (scope,is_active) VALUES (?,?)').run(scope, active);
    db.prepare('INSERT INTO identity_oauth_resource_scopes (resource_id,scope,required) VALUES (?,?,?)').run('res_rc', scope, required);
  }

  const insertClient = db.prepare('INSERT INTO oauth_clients (id,client_id,allowed_scopes) VALUES (?,?,?)');
  insertClient.run('oac_read', 'agentsam_dcr_read', JSON.stringify(['terminal.read']));
  insertClient.run('oac_exec', 'agentsam_dcr_exec', JSON.stringify(['terminal.read', 'terminal.execute']));
  insertClient.run('oac_open', 'agentsam_dcr_open', '[]');
  insertClient.run('oac_external', 'external_dcr_read', JSON.stringify(['terminal.read']));
  db.prepare('INSERT INTO oauth_client_grants VALUES (?,?)').run('oac_read', JSON.stringify(['terminal.read']));
  db.prepare('INSERT INTO oauth_access_tokens VALUES (?,?)').run('oac_read', JSON.stringify(['terminal.read']));

  db.exec(migration);
  const readScopes = JSON.parse(db.prepare("SELECT allowed_scopes FROM oauth_clients WHERE id='oac_read'").get().allowed_scopes);
  const execScopes = JSON.parse(db.prepare("SELECT allowed_scopes FROM oauth_clients WHERE id='oac_exec'").get().allowed_scopes);
  for (const scope of ['terminal.read', 'file.read', 'file.write', 'iam:profile', 'mcp:userinfo', 'mcp:tools']) {
    assert.ok(readScopes.includes(scope), `read client can request ${scope} after re-consent`);
    assert.ok(execScopes.includes(scope), `execution client can request ${scope} after re-consent`);
  }
  assert.equal(readScopes.includes('terminal.execute'), false, 'the migration does not silently add terminal execution');
  assert.equal(execScopes.includes('terminal.execute'), true, 'previously allowed terminal execution is preserved');
  assert.equal(readScopes.includes('retired.scope'), false, 'inactive resource scopes are not added');
  assert.deepEqual(JSON.parse(db.prepare("SELECT allowed_scopes FROM oauth_clients WHERE id='oac_open'").get().allowed_scopes), [], 'unrestricted DCR clients stay unrestricted');
  assert.deepEqual(JSON.parse(db.prepare("SELECT allowed_scopes FROM oauth_clients WHERE id='oac_external'").get().allowed_scopes), ['terminal.read'], 'other clients are untouched');
  assert.deepEqual(JSON.parse(db.prepare("SELECT granted_scopes_json FROM oauth_client_grants WHERE client_id='oac_read'").get().granted_scopes_json), ['terminal.read'], 'existing consent is not expanded');
  assert.deepEqual(JSON.parse(db.prepare("SELECT scopes_json FROM oauth_access_tokens WHERE client_id='oac_read'").get().scopes_json), ['terminal.read'], 'existing access tokens are not expanded');

  const firstRun = [...readScopes].sort();
  db.exec(migration);
  const secondRun = JSON.parse(db.prepare("SELECT allowed_scopes FROM oauth_clients WHERE id='oac_read'").get().allowed_scopes).sort();
  assert.deepEqual(secondRun, firstRun, 'migration is idempotent and adds no duplicate scopes');
  db.close();
});
