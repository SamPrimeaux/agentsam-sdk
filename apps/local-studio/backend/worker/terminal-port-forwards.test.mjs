import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  createPortForward,
  getPortForward,
  listPortForwards,
  stopPortForward,
  sweepExpiredPortForwards,
} from './terminal-port-forwards.js';

const SCHEMA_1405 = readFileSync(new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url), 'utf8');
const SCHEMA_1462 = readFileSync(new URL('../migrations/1462_terminal_execution_tables_backfill.sql', import.meta.url), 'utf8');

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE tenants(id TEXT PRIMARY KEY);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT);
    CREATE TABLE cloud_provider_connections (
      id TEXT PRIMARY KEY,
      owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed'))
    );`);
  sqlite.exec(SCHEMA_1405);
  sqlite.exec(SCHEMA_1462);
  sqlite.exec(`ALTER TABLE terminal_sessions ADD COLUMN daemon_session_id TEXT;`);
  sqlite.exec(`INSERT INTO accounts(id,status) VALUES ('acct-owner','active'),('acct-other','active');`);
  sqlite.exec(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,status)
    VALUES ('tinst_imac','acct-owner','Sam iMac','local','host','ready');`);
  sqlite.exec(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,credential_ref,is_active)
    VALUES ('conn_live','acct-owner','tinst_imac','iMac','agentsamd','pairing',NULL,'connection_token','cred-1',1);`);

  const db = {
    prepare: (sql) => {
      const stmt = sqlite.prepare(sql);
      return {
        bind: (...params) => ({
          first: () => stmt.get(...params) || null,
          all: () => ({ results: stmt.all(...params) }),
          run: () => { const info = stmt.run(...params); return { meta: { changes: Number(info.changes || 0) } }; },
        }),
        first: () => stmt.get() || null,
        all: () => ({ results: stmt.all() }),
        run: (...params) => { const info = stmt.run(...params); return { meta: { changes: Number(info.changes || 0) } }; },
      };
    },
  };
  return { DB: db };
}

test('create stores an account-visible forward with defaults', async () => {
  const env = fixture();
  const row = await createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000 });
  assert.match(row.id, /^pf_/);
  assert.equal(row.visibility, 'account');
  assert.equal(row.protocol, 'http');
  assert.equal(row.local_host, 'localhost');
  assert.equal(row.public_url, null);
  assert.equal(row.status, 'active');
});

test('create rejects bad ports, protocols, and visibility', async () => {
  const env = fixture();
  await assert.rejects(createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 0 }), /forward_port_invalid/);
  await assert.rejects(createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, protocol: 'ftp' }), /forward_protocol_invalid/);
  await assertTypes();
  async function assertTypes() {
    await assert.rejects(createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, visibility: 'everyone' }), /forward_visibility_invalid/);
  }
});

test('public visibility requires an operator-supplied https url', async () => {
  const env = fixture();
  await assert.rejects(
    createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, visibility: 'public' }),
    /forward_public_url_required/,
  );
  await assert.rejects(
    createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, visibility: 'public', public_url: 'http://plain.example.com/' }),
    /forward_public_url_https_required/,
  );
  await assert.rejects(
    createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, visibility: 'public', public_url: 'https://localhost:3000/' }),
    /forward_public_url_not_public/,
  );
  const row = await createPortForward(env, 'acct-owner', {
    connection_id: 'conn_live', local_port: 3000, visibility: 'public', public_url: 'https://preview.example.com/work',
  });
  assert.equal(row.public_url, 'https://preview.example.com/work');
});

test('localhost visibility must not carry a public url', async () => {
  const env = fixture();
  await assert.rejects(
    createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, visibility: 'localhost', public_url: 'https://x.example.com/' }),
    /forward_public_url_unexpected/,
  );
});

test('session link must belong to the same connection', async () => {
  const env = fixture();
  env.DB.prepare(`INSERT INTO terminal_sessions(id,account_id,instance_id,connection_id,pty_slot,status,shell,auth_token_hash,expires_at)
    VALUES ('term_1','acct-owner','tinst_imac','conn_live','primary','active','sh','abc',9999999999)`).run();
  const linked = await createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, session_id: 'term_1' });
  assert.equal(linked.session_id, 'term_1');
  await assert.rejects(
    createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3001, session_id: 'term_missing' }),
    /terminal_session_not_found/,
  );
});

test('stop and sweep move lifecycle forward only', async () => {
  const env = fixture();
  const row = await createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3000, expires_at: 1_700_000_100 }, { now: 1_700_000_000 });
  const stopped = await stopPortForward(env, 'acct-owner', row.id, { now: 1_700_000_000 });
  assert.equal(stopped.forward.status, 'stopped');
  assert.equal(stopped.stopped, true);
  const again = await stopPortForward(env, 'acct-owner', row.id);
  assert.equal(again.stopped, false);
  await getPortForward(env, 'acct-owner', row.id);
  const listed = await listPortForwards(env, 'acct-owner', { status: 'stopped' });
  assert.equal(listed.length, 1);
  const row2 = await createPortForward(env, 'acct-owner', { connection_id: 'conn_live', local_port: 3001, expires_at: 1_700_000_100 }, { now: 1_700_000_000 });
  void row2;
  const swept = await sweepExpiredPortForwards(env, { now: 1_700_000_200 });
  assert.equal(swept.expired, 1);
  await assert.rejects(getPortForward(env, 'acct-other', row.id), /port_forward_not_found/);
});
