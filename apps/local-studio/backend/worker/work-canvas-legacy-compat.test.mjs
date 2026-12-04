import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const ownership = readFileSync(new URL('../migrations/1430_design_canvas_account_ownership.sql', import.meta.url), 'utf8');
const compatibility = readFileSync(new URL('../migrations/1431_design_canvas_legacy_insert_compat.sql', import.meta.url), 'utf8');

test('legacy deployed Canvas inserts resolve to the default account until the Worker rollout completes', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      "PRAGMA foreign_keys=ON;\n" +
      "CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);\n" +
      "CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT NOT NULL);\n" +
      "CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT NOT NULL,default_account_id TEXT);\n" +
      "CREATE TABLE account_memberships(account_id TEXT NOT NULL,user_id TEXT NOT NULL,status TEXT NOT NULL);\n" +
      "CREATE TABLE agentsam_artifacts(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,tenant_id TEXT NOT NULL,name TEXT NOT NULL,artifact_type TEXT NOT NULL,updated_at INTEGER NOT NULL DEFAULT (unixepoch()));\n" +
      "INSERT INTO accounts VALUES ('account_a','active'),('account_b','active');\n" +
      "INSERT INTO auth_users VALUES ('member_a','active','account_a'),('member_b','active','account_b');\n" +
      "INSERT INTO account_memberships VALUES ('account_a','member_a','active'),('account_b','member_b','active');\n" +
      "INSERT INTO agentsam_artifacts(id,user_id,tenant_id,name,artifact_type) VALUES ('old_canvas','member_a','account_a','Old canvas','design-canvas');"
    );
    db.exec(ownership);
    db.exec(compatibility);

    db.prepare("INSERT INTO agentsam_artifacts(id,user_id,tenant_id,name,artifact_type) VALUES ('legacy_canvas','member_a','account_a','Legacy worker insert','design-canvas')").run();
    assert.equal(db.prepare("SELECT account_id FROM agentsam_artifacts WHERE id='legacy_canvas'").get().account_id, 'account_a');

    db.prepare("INSERT INTO agentsam_artifacts(id,user_id,tenant_id,account_id,name,artifact_type) VALUES ('new_canvas','member_a','account_a','account_a','New worker insert','design-canvas')").run();
    assert.equal(db.prepare("SELECT account_id FROM agentsam_artifacts WHERE id='new_canvas'").get().account_id, 'account_a');

    assert.throws(() => db.prepare("INSERT INTO agentsam_artifacts(id,user_id,tenant_id,account_id,name,artifact_type) VALUES ('wrong_account','member_a','account_b','account_b','Wrong account','design-canvas')").run(), /design_canvas_account_membership_required/);
    assert.throws(() => db.prepare("INSERT INTO agentsam_artifacts(id,user_id,tenant_id,name,artifact_type) VALUES ('no_membership','unknown_user','legacy','No membership','design-canvas')").run(), /design_canvas_account_membership_required/);
    assert.throws(() => db.prepare("UPDATE agentsam_artifacts SET account_id=NULL WHERE id='new_canvas'").run(), /design_canvas_account_required/);

    // The D1 migration runner, not the migration body, records the filename.
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM d1_migrations WHERE name='1431_design_canvas_legacy_insert_compat.sql'").get().count, 0);
  } finally {
    db.close();
  }
});
