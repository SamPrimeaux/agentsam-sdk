import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(new URL('../migrations/1433_repair_agentsam_rc_plugin_oauth_state_ids.sql', import.meta.url), 'utf8');

test('1433 repairs only the incorrect RC plugin-key value to the canonical plugin row id', () => {
  assert.match(sql, /UPDATE agentsam_plugin_oauth_states/);
  assert.match(sql, /SET plugin_id=\(SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-rc'/);
  assert.match(sql, /WHERE plugin_id='agentsam-rc'/);
  assert.match(sql, /AND EXISTS \(SELECT 1 FROM agentsam_plugins WHERE plugin_key='agentsam-rc'\)/);
  assert.doesNotMatch(sql, /DELETE|DROP TABLE|credentials_ciphertext|verifier_ciphertext/);
});

test('1433 repairs the legacy plugin key without changing the authorization payload', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY, plugin_key TEXT UNIQUE);
    CREATE TABLE agentsam_plugin_oauth_states (state_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, verifier_ciphertext TEXT NOT NULL);
    INSERT INTO agentsam_plugins (id, plugin_key) VALUES ('plg_canonical_rc', 'agentsam-rc');
    INSERT INTO agentsam_plugin_oauth_states VALUES ('state_bad', 'acct_a', 'agentsam-rc', 'sealed-a');
    INSERT INTO agentsam_plugin_oauth_states VALUES ('state_other', 'acct_b', 'plg_other', 'sealed-b');`);
  db.exec(sql);
  assert.deepEqual(db.prepare('SELECT state_hash, account_id, plugin_id, verifier_ciphertext FROM agentsam_plugin_oauth_states ORDER BY state_hash').all().map(row => ({ ...row })), [
    { state_hash: 'state_bad', account_id: 'acct_a', plugin_id: 'plg_canonical_rc', verifier_ciphertext: 'sealed-a' },
    { state_hash: 'state_other', account_id: 'acct_b', plugin_id: 'plg_other', verifier_ciphertext: 'sealed-b' },
  ]);
  db.close();
});
