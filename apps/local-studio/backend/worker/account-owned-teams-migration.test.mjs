import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const retired = readFileSync(new URL('../migrations/1507_retire_superadmin_group_id.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/1508_account_owned_teams.sql', import.meta.url), 'utf8');

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
  PRAGMA foreign_keys=ON;
  CREATE TABLE accounts(id TEXT PRIMARY KEY);
  CREATE TABLE auth_users(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active', superadmin_group_id TEXT);
  CREATE TABLE account_memberships(account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, user_id TEXT REFERENCES auth_users(id) ON DELETE CASCADE, role TEXT, status TEXT, PRIMARY KEY(account_id,user_id));
  CREATE TABLE auth_sessions(id TEXT PRIMARY KEY, user_id TEXT REFERENCES auth_users(id) ON DELETE CASCADE);
  CREATE TABLE teams(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL, description TEXT, team_type TEXT, avatar_url TEXT, color TEXT, settings_json TEXT, permissions_json TEXT, is_active INTEGER, is_public INTEGER, member_count INTEGER, owner_id TEXT, created_by TEXT, created_at INTEGER, updated_at INTEGER, UNIQUE(tenant_id,slug));
  CREATE TABLE team_members(id TEXT PRIMARY KEY, team_id TEXT REFERENCES teams(id) ON DELETE CASCADE, user_id TEXT, tenant_id TEXT, role TEXT, permissions_json TEXT, joined_at INTEGER NOT NULL, invited_by TEXT, status TEXT, UNIQUE(team_id,user_id));
  INSERT INTO accounts VALUES ('a'),('b');
  INSERT INTO auth_users VALUES ('owner','active','obsolete'),('member','active',NULL),('outsider','active',NULL);
  INSERT INTO account_memberships VALUES ('a','owner','owner','active'),('a','member','member','active'),('b','outsider','owner','active'),('b','member','member','active');
  INSERT INTO auth_sessions VALUES ('session','owner');
  INSERT INTO teams VALUES ('t','a','Team','team','description','functional',NULL,NULL,'{}','{}',1,0,99,'owner','owner',1,2);
  INSERT INTO team_members VALUES ('m','t','member','a','admin','{}',2,'owner','active');
  `);
  return db;
}
test('retired column drops without deleting users, account memberships or sessions', () => {
  const db = fixture();
  db.exec(retired);
  assert.equal(db.prepare("SELECT count(*) n FROM auth_users").get().n, 3);
  assert.equal(db.prepare("SELECT count(*) n FROM account_memberships").get().n, 4);
  assert.equal(db.prepare("SELECT count(*) n FROM auth_sessions").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM pragma_table_info('auth_users') WHERE name='superadmin_group_id'").get().n, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
test('team owner account and members are constrained; existing role and owner preserved', () => {
  const db = fixture();
  db.exec(migration);
  assert.deepEqual(db.prepare("SELECT account_id,user_id,role FROM team_members ORDER BY user_id").all().map(r=>({...r})), [
    {account_id:'a',user_id:'member',role:'admin'},
    {account_id:'a',user_id:'owner',role:'owner'},
  ]);
  assert.equal(db.prepare("SELECT member_count FROM teams WHERE id='t'").get().member_count, 2);
  assert.throws(()=>db.exec("INSERT INTO team_members(id,team_id,account_id,user_id) VALUES ('x','t','a','outsider')"), /FOREIGN KEY/);
  assert.throws(()=>db.exec("INSERT INTO team_members(id,team_id,account_id,user_id) VALUES ('x','t','b','outsider')"), /FOREIGN KEY/);
  assert.throws(()=>db.exec("INSERT INTO team_members(id,team_id,account_id,user_id) VALUES ('x','t','a','missing')"), /FOREIGN KEY/);
  assert.throws(()=>db.exec("INSERT INTO teams(id,account_id,name,slug) VALUES ('x','missing','X','x')"), /FOREIGN KEY/);
  db.exec("UPDATE team_members SET status='inactive' WHERE id='m'");
  assert.equal(db.prepare("SELECT member_count FROM teams WHERE id='t'").get().member_count,1);
  db.exec("UPDATE team_members SET status='active' WHERE id='m'");
  db.exec("DELETE FROM account_memberships WHERE account_id='a' AND user_id='member'");
  assert.equal(db.prepare("SELECT member_count FROM teams WHERE id='t'").get().member_count,1);
  assert.equal(db.prepare("SELECT count(*) n FROM team_members WHERE user_id='member'").get().n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM account_memberships WHERE account_id='b'").get().n,2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
test('unreconciled tenant and orphan members fail rather than silently obtaining access', () => {
  for (const unresolved of ["UPDATE teams SET tenant_id='system'","UPDATE team_members SET user_id='missing'"]) {
    const db = fixture();
    db.exec(unresolved);
    db.exec('BEGIN');
    assert.throws(()=>db.exec(migration), /FOREIGN KEY/);
    db.exec('ROLLBACK');
    assert.equal(db.prepare("SELECT count(*) n FROM teams").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM team_members").get().n,1);
    db.close();
  }
});
