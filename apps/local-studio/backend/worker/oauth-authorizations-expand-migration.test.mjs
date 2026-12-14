import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const expandSql = readFileSync(new URL('../migrations/1458_oauth_authorizations_expand.sql', import.meta.url), 'utf8');
const rollbackSql = readFileSync(new URL('../migrations-rollback/1458_oauth_authorizations_expand.rollback.sql', import.meta.url), 'utf8');

const MCP_AUD = 'https://mcp.example.test/mcp';
const RC_AUD = 'https://rc.example.test/mcp';
const API_AUD = 'https://api.example.test/api';

const ORIGINAL_COLUMNS = [
  'id', 'client_id', 'user_id', 'tenant_id', 'workspace_id', 'redirect_uri', 'scope', 'state',
  'code_challenge', 'code_challenge_method', 'status', 'expires_at', 'approved_at', 'denied_at',
  'authorization_code_hash', 'metadata_json', 'created_at', 'updated_at',
];

function snapshot(db) {
  return db.prepare(`SELECT ${ORIGINAL_COLUMNS.join(',')} FROM oauth_authorizations ORDER BY id`).all();
}

function insertAuth(db, row) {
  db.prepare(`INSERT INTO oauth_authorizations
    (id, client_id, user_id, tenant_id, workspace_id, redirect_uri, scope, state, code_challenge, status, expires_at, metadata_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.id, row.client_id, row.user_id, row.tenant_id ?? 'tenant_x', row.workspace_id ?? null, 'https://cb.example.test/cb',
    'mcp:tools', 's_' + row.id, 'chal', row.status ?? 'approved', 4_000_000_000, JSON.stringify(row.meta ?? {}));
}

// Mirrors the production DDL of the tables the migration touches or depends on.
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, display_name TEXT NOT NULL DEFAULT 'x', status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, default_account_id TEXT REFERENCES accounts(id));
    CREATE TABLE account_memberships (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
      PRIMARY KEY (account_id, user_id));
    CREATE TABLE oauth_clients (
      id TEXT PRIMARY KEY, client_id TEXT UNIQUE NOT NULL, name TEXT NOT NULL DEFAULT 'c', tenant_id TEXT NOT NULL DEFAULT 't');
    CREATE TABLE identity_oauth_resources (
      id TEXT PRIMARY KEY NOT NULL, audience TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL DEFAULT 'r',
      is_active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE oauth_authorizations (
      id TEXT PRIMARY KEY DEFAULT ('oaa_' || lower(hex(randomblob(8)))),
      client_id TEXT NOT NULL, user_id TEXT NOT NULL, tenant_id TEXT NOT NULL, workspace_id TEXT,
      redirect_uri TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', state TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      code_challenge_method TEXT NOT NULL DEFAULT 'S256' CHECK (code_challenge_method IN ('S256','plain')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','expired')),
      expires_at INTEGER NOT NULL, approved_at INTEGER, denied_at INTEGER, authorization_code_hash TEXT,
      metadata_json TEXT DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE INDEX idx_oauth_authorizations_client_status ON oauth_authorizations (client_id, status);
    CREATE INDEX idx_oauth_authorizations_expires ON oauth_authorizations (expires_at);
    CREATE INDEX idx_oauth_authorizations_user_status ON oauth_authorizations (user_id, status);
    CREATE TABLE oauth_refresh_tokens (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      client_id TEXT NOT NULL REFERENCES oauth_clients(id),
      authorization_id TEXT NOT NULL REFERENCES oauth_authorizations(id),
      family_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      issued_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), expires_at_unix INTEGER NOT NULL,
      used_at_unix INTEGER, replaced_by_id TEXT REFERENCES oauth_refresh_tokens(id),
      revoked_at_unix INTEGER, revoked_reason TEXT);
    CREATE TABLE oauth_access_tokens (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      client_id TEXT NOT NULL REFERENCES oauth_clients(id),
      authorization_id TEXT NOT NULL REFERENCES oauth_authorizations(id),
      audience TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
      scopes_json TEXT NOT NULL DEFAULT '[]', refresh_token_id TEXT REFERENCES oauth_refresh_tokens(id),
      issued_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), expires_at_unix INTEGER NOT NULL,
      last_used_at_unix INTEGER, revoked_at_unix INTEGER, revoked_reason TEXT);

    INSERT INTO accounts(id) VALUES ('au_a'),('au_b'),('au_c');
    INSERT INTO auth_users(id,email,default_account_id) VALUES
      ('au_a','a@t',  'au_a'), ('au_b','b@t','au_b'), ('au_c','c@t','au_c');
    -- au_a: self-membership + extra membership; au_b: self-membership; au_c: account exists but NO membership
    INSERT INTO account_memberships(account_id,user_id) VALUES ('au_a','au_a'),('au_b','au_a'),('au_b','au_b');
    INSERT INTO oauth_clients(id,client_id) VALUES ('oac_first','iam_first'),('oac_dcr','iam_dcr_ok');
    INSERT INTO identity_oauth_resources(id,audience) VALUES ('res_mcp','${MCP_AUD}'),('res_rc','${RC_AUD}');
  `);

  insertAuth(db, { id: 'a1_aud_only', client_id: 'iam_dcr_ok', user_id: 'au_a', meta: { audience: MCP_AUD } });
  insertAuth(db, { id: 'a2_res_only', client_id: 'iam_dcr_ok', user_id: 'au_a', meta: { resource: RC_AUD } });
  insertAuth(db, { id: 'a3_both_equal', client_id: 'iam_dcr_ok', user_id: 'au_b', meta: { audience: MCP_AUD, resource: MCP_AUD } });
  insertAuth(db, { id: 'a4_conflict', client_id: 'iam_dcr_ok', user_id: 'au_b', meta: { audience: MCP_AUD, resource: RC_AUD } });
  insertAuth(db, { id: 'a5_api_unregistered', client_id: 'iam_first', user_id: 'au_a', meta: { audience: API_AUD, first_party_cli: true } });
  insertAuth(db, { id: 'a6_no_audience', client_id: 'iam_dcr_ok', user_id: 'au_a', meta: { path: 'identity' }, status: 'pending' });
  insertAuth(db, { id: 'a7_orphan_dcr', client_id: 'iam_dcr_gone', user_id: 'au_a', meta: { audience: MCP_AUD } });
  insertAuth(db, { id: 'a8_cimd_url', client_id: 'https://claude.example.test/oauth/meta', user_id: 'au_b', meta: { resource: MCP_AUD, client_metadata: { client_name: 'x' } } });
  insertAuth(db, { id: 'a9_no_membership', client_id: 'iam_dcr_ok', user_id: 'au_c', meta: { audience: MCP_AUD } });
  insertAuth(db, { id: 'a10_unknown_user', client_id: 'iam_dcr_ok', user_id: 'au_missing', meta: { audience: MCP_AUD } });

  db.exec(`
    INSERT INTO oauth_refresh_tokens(id,account_id,client_id,authorization_id,family_id,token_hash,expires_at_unix)
      VALUES ('rt1','au_a','oac_dcr','a1_aud_only','fam1','h_rt1',4000000000),
             ('rt5','au_a','oac_first','a5_api_unregistered','fam5','h_rt5',4000000000);
    INSERT INTO oauth_access_tokens(id,account_id,client_id,authorization_id,audience,token_hash,prefix,refresh_token_id,expires_at_unix)
      VALUES ('at1','au_a','oac_dcr','a1_aud_only','${MCP_AUD}','h_at1','iam_at','rt1',4000000000),
             ('at5','au_a','oac_first','a5_api_unregistered','${API_AUD}','h_at5','iam_at','rt5',4000000000);
  `);
  return db;
}

const row = (db, id) => db.prepare('SELECT * FROM oauth_authorizations WHERE id=?').get(id);

test('expand preserves every historical row, original column and token relationship', () => {
  const db = fixture();
  const before = snapshot(db);
  const tokenCounts = ['oauth_access_tokens', 'oauth_refresh_tokens'].map((t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n);

  db.exec(expandSql);

  assert.deepEqual(snapshot(db), before, 'original columns must be byte-for-byte unchanged');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM oauth_authorizations').get().n, 10);
  assert.deepEqual(['oauth_access_tokens', 'oauth_refresh_tokens'].map((t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n), tokenCounts);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('account ownership requires membership evidence, not string equality', () => {
  const db = fixture();
  db.exec(expandSql);
  assert.equal(row(db, 'a1_aud_only').account_id, 'au_a');
  assert.equal(row(db, 'a3_both_equal').account_id, 'au_b');
  assert.equal(row(db, 'a9_no_membership').account_id, null, 'account exists but no active membership proof');
  assert.equal(row(db, 'a10_unknown_user').account_id, null, 'no such account');
});

test('client_pk resolves only registered clients; public client_id keeps its meaning', () => {
  const db = fixture();
  db.exec(expandSql);
  assert.equal(row(db, 'a1_aud_only').client_pk, 'oac_dcr');
  assert.equal(row(db, 'a5_api_unregistered').client_pk, 'oac_first');
  assert.equal(row(db, 'a7_orphan_dcr').client_pk, null);
  assert.equal(row(db, 'a7_orphan_dcr').client_id, 'iam_dcr_gone');
  assert.equal(row(db, 'a8_cimd_url').client_pk, null, 'CIMD client is not fabricated');
  assert.equal(row(db, 'a8_cimd_url').client_id, 'https://claude.example.test/oauth/meta');
  // Every token still agrees with its authorization on account and client.
  const mismatches = db.prepare(`SELECT t.id FROM oauth_access_tokens t JOIN oauth_authorizations a ON a.id = t.authorization_id
    WHERE t.account_id IS NOT a.account_id OR t.client_id IS NOT a.client_pk`).all();
  assert.deepEqual(mismatches, []);
});

test('resource_id is derived only from unambiguous registered audiences', () => {
  const db = fixture();
  db.exec(expandSql);
  assert.equal(row(db, 'a1_aud_only').resource_id, 'res_mcp');
  assert.equal(row(db, 'a2_res_only').resource_id, 'res_rc');
  assert.equal(row(db, 'a3_both_equal').resource_id, 'res_mcp');
  assert.equal(row(db, 'a4_conflict').resource_id, null, 'audience/resource disagreement is reported, not chosen');
  assert.equal(row(db, 'a5_api_unregistered').resource_id, null, 'unregistered audience is not invented');
  assert.equal(row(db, 'a6_no_audience').resource_id, null);
  // Original audience evidence is intact.
  assert.equal(JSON.parse(row(db, 'a5_api_unregistered').metadata_json).audience, API_AUD);
  const conflicts = db.prepare(`SELECT id FROM oauth_authorizations
    WHERE json_extract(metadata_json,'$.audience') IS NOT NULL AND json_extract(metadata_json,'$.resource') IS NOT NULL
      AND json_extract(metadata_json,'$.audience') <> json_extract(metadata_json,'$.resource')`).all();
  assert.deepEqual(conflicts.map((r) => r.id), ['a4_conflict']);
});

test('transition triggers keep deployed writers consistent without overriding explicit values', () => {
  const db = fixture();
  db.exec(expandSql);

  insertAuth(db, { id: 'n1', client_id: 'iam_dcr_ok', user_id: 'au_b', meta: { audience: RC_AUD } });
  assert.deepEqual(
    { a: row(db, 'n1').account_id, c: row(db, 'n1').client_pk, r: row(db, 'n1').resource_id },
    { a: 'au_b', c: 'oac_dcr', r: 'res_rc' });

  insertAuth(db, { id: 'n2', client_id: 'iam_dcr_ok', user_id: 'au_b', meta: { audience: MCP_AUD, resource: RC_AUD } });
  assert.equal(row(db, 'n2').resource_id, null, 'conflicting metadata is not resolved silently');

  insertAuth(db, { id: 'n3', client_id: 'iam_unknown', user_id: 'au_nobody', meta: {} });
  assert.deepEqual({ a: row(db, 'n3').account_id, c: row(db, 'n3').client_pk }, { a: null, c: null }, 'invalid refs yield NULL, not an FK failure');

  // Explicit new-style writer values are preserved.
  db.prepare(`INSERT INTO oauth_authorizations (id,client_id,user_id,tenant_id,redirect_uri,state,code_challenge,expires_at,metadata_json,account_id,client_pk,resource_id)
              VALUES ('n4','iam_dcr_ok','au_a','t','https://cb.example.test/cb','s4','c',4000000000,'{"audience":"${MCP_AUD}"}','au_b','oac_first','res_rc')`).run();
  assert.deepEqual({ a: row(db, 'n4').account_id, c: row(db, 'n4').client_pk, r: row(db, 'n4').resource_id },
    { a: 'au_b', c: 'oac_first', r: 'res_rc' });

  // Approval/consent updates do not disturb the derived columns.
  const before = row(db, 'n1');
  db.prepare("UPDATE oauth_authorizations SET status='approved', approved_at=1, authorization_code_hash='h' WHERE id='n1'").run();
  const after = row(db, 'n1');
  assert.deepEqual([after.account_id, after.client_pk, after.resource_id], [before.account_id, before.client_pk, before.resource_id]);

  // Changing the legacy actor / public client re-derives instead of leaving stale values.
  db.prepare("UPDATE oauth_authorizations SET user_id='au_a' WHERE id='n1'").run();
  assert.equal(row(db, 'n1').account_id, 'au_a');
  db.prepare("UPDATE oauth_authorizations SET user_id='au_c' WHERE id='n1'").run();
  assert.equal(row(db, 'n1').account_id, null, 'actor without membership proof loses ownership instead of keeping stale value');
  db.prepare("UPDATE oauth_authorizations SET client_id='iam_first' WHERE id='n1'").run();
  assert.equal(row(db, 'n1').client_pk, 'oac_first');

  // Late metadata fills an empty resource only.
  db.prepare(`UPDATE oauth_authorizations SET metadata_json='{"audience":"${MCP_AUD}"}' WHERE id='a6_no_audience'`).run();
  assert.equal(row(db, 'a6_no_audience').resource_id, 'res_mcp');
  db.prepare(`UPDATE oauth_authorizations SET metadata_json='{"audience":"${RC_AUD}"}' WHERE id='a6_no_audience'`).run();
  assert.equal(row(db, 'a6_no_audience').resource_id, 'res_mcp', 'a populated resource_id is never rewritten by metadata');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('retention sweep still removes only expired unissued authorizations', () => {
  const db = fixture();
  db.exec(expandSql);
  db.prepare("UPDATE oauth_authorizations SET expires_at=1 WHERE id IN ('a6_no_audience','a1_aud_only')").run();
  // Same statement the midnight job runs: approved rows (and their tokens) are not touched.
  const res = db.prepare(`DELETE FROM oauth_authorizations WHERE expires_at IS NOT NULL AND expires_at < unixepoch()
    AND status IN ('pending','denied','expired')`).run();
  assert.equal(res.changes, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM oauth_access_tokens').get().n, 2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('rollback restores the exact pre-migration shape and loses nothing', () => {
  const db = fixture();
  const before = snapshot(db);
  const cols = db.prepare('PRAGMA table_info(oauth_authorizations)').all().map((c) => c.name);
  db.exec(expandSql);
  db.exec(rollbackSql);
  assert.deepEqual(db.prepare('PRAGMA table_info(oauth_authorizations)').all().map((c) => c.name), cols);
  assert.deepEqual(snapshot(db), before);
  const leftovers = db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%expand_compat%'
    OR name IN ('idx_oauth_authorizations_account_status','idx_oauth_authorizations_client_pk','idx_oauth_authorizations_resource')`).all();
  assert.deepEqual(leftovers, []);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM oauth_access_tokens').get().n, 2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('expand is idempotent-safe for triggers and indexes on re-run guard (second apply is rejected, not silently duplicated)', () => {
  const db = fixture();
  db.exec(expandSql);
  assert.throws(() => db.exec(expandSql), /duplicate column name/);
});
