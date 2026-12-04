import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../migrations/1430_design_canvas_account_ownership.sql', import.meta.url), 'utf8');

test('Canvas ownership migration backfills only each active member default account and enforces future ownership', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      "PRAGMA foreign_keys = ON;\n" +
      "CREATE TABLE accounts (id TEXT PRIMARY KEY, status TEXT NOT NULL);\n" +
      "CREATE TABLE auth_users (id TEXT PRIMARY KEY, status TEXT NOT NULL, default_account_id TEXT);\n" +
      "CREATE TABLE account_memberships (account_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL);\n" +
      "CREATE TABLE agentsam_artifacts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, tenant_id TEXT NOT NULL, name TEXT NOT NULL, artifact_type TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT (unixepoch()));\n" +
      "INSERT INTO accounts VALUES ('account_a','active'),('account_b','active'),('account_inactive','suspended');\n" +
      "INSERT INTO auth_users VALUES ('member_a','active','account_a'),('member_b','active','account_b'),('ambiguous_member','active',NULL),('inactive_member','disabled','account_inactive');\n" +
      "INSERT INTO account_memberships VALUES ('account_a','member_a','active'),('account_b','member_b','active'),('account_b','ambiguous_member','active'),('account_inactive','inactive_member','active');\n" +
      "INSERT INTO agentsam_artifacts (id,user_id,tenant_id,name,artifact_type) VALUES ('canvas_a','member_a','legacy_tenant_a','Canvas A','design-canvas'),('canvas_b','member_b','legacy_tenant_b','Canvas B','design-canvas'),('canvas_ambiguous','ambiguous_member','legacy_tenant_unknown','Ambiguous','design-canvas'),('canvas_inactive','inactive_member','legacy_tenant_inactive','Inactive','design-canvas'),('other_artifact','member_a','legacy_tenant_a','Other','image');"
    );

    db.exec(migration);

    assert.equal(db.prepare('SELECT account_id FROM agentsam_artifacts WHERE id=?').get('canvas_a').account_id, 'account_a');
    assert.equal(db.prepare('SELECT account_id FROM agentsam_artifacts WHERE id=?').get('canvas_b').account_id, 'account_b');
    assert.equal(db.prepare('SELECT account_id FROM agentsam_artifacts WHERE id=?').get('canvas_ambiguous').account_id, null);
    assert.equal(db.prepare('SELECT account_id FROM agentsam_artifacts WHERE id=?').get('canvas_inactive').account_id, null);
    assert.equal(db.prepare('SELECT account_id FROM agentsam_artifacts WHERE id=?').get('other_artifact').account_id, null);

    assert.throws(() => db.prepare("INSERT INTO agentsam_artifacts (id,user_id,tenant_id,name,artifact_type) VALUES ('canvas_missing','member_a','account_a','Missing owner','design-canvas')").run(), /design_canvas_account_required/);
    assert.throws(() => db.prepare("UPDATE agentsam_artifacts SET account_id=NULL WHERE id='canvas_a'").run(), /design_canvas_account_required/);

    db.prepare("INSERT INTO agentsam_artifacts (id,user_id,tenant_id,name,artifact_type) VALUES ('image_without_account','member_a','legacy_tenant_a','Image','image')").run();
    assert.equal(db.prepare('SELECT account_id FROM agentsam_artifacts WHERE id=?').get('image_without_account').account_id, null);
  } finally {
    db.close();
  }
});
