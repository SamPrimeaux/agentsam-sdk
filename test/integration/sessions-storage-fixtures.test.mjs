import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSession, getSession } from '../../src/lib/sessions.js';
import { createLocalSession, listSessionOutbox, syncLocalSession } from '../../src/lib/local-sessions.js';
import { displayHostname, hostnameMatchKey, normalizePlatform } from '../../src/lib/terminal-local.js';

function fakeD1() {
  const rows = new Map(); const sql = [];
  return { rows, sql, prepare(q) { sql.push(q); let args = [];
    return { bind(...a) { args = a; return this; },
      async run() {
        if (q.startsWith('INSERT INTO agentsam_chat_sessions')) {
          const [conversation_id, account_id, title, created_at, updated_at] = args;
          const prev = rows.get(conversation_id);
          rows.set(conversation_id, { conversation_id, account_id, title,
            created_at: prev?.created_at ?? created_at, updated_at,
            session_kind: q.includes("'cli'") ? 'cli' : 'agent', state: 'active' });
        }
        return { success: true };
      },
      async first() { return rows.get(args[0]) || null; } };
  } };
}

test('hosted sessions use agentsam_chat_sessions, no KV, no runtime DDL', async () => {
  const DB = fakeD1();
  const s = await createSession({ env: { DB }, agent: 'orchestrator', lane: 'fullstack', goal: 'ship', accountId: 'au_1' });
  assert.equal(s.account_id, 'au_1'); assert.equal(s.goal, 'ship');
  assert.ok(DB.sql.every(q => !/CREATE TABLE|agent_sessions\b(?!_)/.test(q.replace('agentsam_chat_sessions',''))));
  const got = await getSession({ env: { DB }, sessionId: s.id, accountId: 'au_1' });
  assert.equal(got.conversation_id, s.id);
  await assert.rejects(() => createSession({ env: {}, accountId: 'au_1' }), /session_store_unavailable/);
  await assert.rejects(() => createSession({ env: { DB } }), /session_account_required/);
});

test('local session syncs to hosted graph via outbox', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-sync-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const home = path.join(cwd, 'home'); fs.mkdirSync(home);
  const session = createLocalSession({ cwd, account_id: 'au_1', title: 'CLI work' }, {home,cwd});
  assert.equal(session.sync_state, 'pending');
  assert.equal(listSessionOutbox({ cwd, home }).length, 1);
  const DB = fakeD1();
  const result = await syncLocalSession(session, { env: { DB }, cwd, home });
  assert.equal(result.synced, true);
  assert.equal(result.session.sync_state, 'synced');
  assert.equal(result.session.conversation_id, session.id);
  assert.equal(DB.rows.get(session.id).account_id, 'au_1');
  assert.equal(listSessionOutbox({ cwd, home }).length, 0);
});

test('terminal identity normalization', () => {
  assert.equal(displayHostname('Fixture-iMac.local'), 'Fixture-iMac.local');
  assert.equal(hostnameMatchKey('Fixture-iMac.local'), 'fixture-imac');
  assert.equal(normalizePlatform('darwin'), 'macos');
});

import { execFileSync } from 'node:child_process';
import { resolveSessionStorageRoot, saveLocalSessionAndSync, linkTerminalSession } from '../../src/lib/local-sessions.js';

test('any-repo fixtures: empty, non-git, git w/o agentsam, nested pkg, home', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-anyrepo-'));
  const home = path.join(base, 'home'); fs.mkdirSync(home);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const mk = (n) => { const d = path.join(base, n); fs.mkdirSync(d, { recursive: true }); return d; };
  // empty + non-git: home-scoped storage, nothing written into user dir
  for (const name of ['empty', 'plain']) {
    const cwd = mk(name);
    const s = createLocalSession({ cwd, title: name }, { home, cwd });
    assert.ok(s.project_root.startsWith(path.join(fs.realpathSync(home), '.agentsam', 'workspaces')), s.project_root);
    assert.equal(fs.existsSync(path.join(cwd, '.agentsam')), false);
    assert.equal(s.sync_state, 'local_only'); // unauthenticated
  }
  // git repo without agentsam files: git root owns state
  const repo = mk('repo'); execFileSync('git', ['init', '-q', repo]);
  const nested = path.join(repo, 'packages', 'x'); fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'package.json'), '{"name":"x"}');
  assert.equal(resolveSessionStorageRoot({ cwd: nested }, { home, cwd: nested }), fs.realpathSync(repo));
  // nested package without git: no walk-up to parent package.json
  const mono = mk('mono'); fs.writeFileSync(path.join(mono, 'package.json'), '{"name":"mono"}');
  const inner = path.join(mono, 'a', 'b'); fs.mkdirSync(inner, { recursive: true });
  assert.ok(resolveSessionStorageRoot({ cwd: inner }, { home, cwd: inner })
    .startsWith(path.join(fs.realpathSync(home), '.agentsam', 'workspaces')));
  // home/no-repo context
  assert.ok(resolveSessionStorageRoot({ cwd: home }, { home, cwd: home })
    .startsWith(path.join(fs.realpathSync(home), '.agentsam', 'workspaces')));
});

test('offline sync stays pending; terminal linkage carried', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-offline-'));
  const home = path.join(base, 'home'); fs.mkdirSync(home);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const r = await saveLocalSessionAndSync(
    { cwd: base, account_id: 'au_1', title: 'offline' },
    { home, cwd: base, fetchImpl: async () => { throw new Error('network_down'); },
      hostOrigin: 'https://example.invalid', accessToken: 'tok' });
  assert.equal(r.synced, false);
  assert.equal(r.session.sync_state, 'pending');
  const linked = linkTerminalSession(r.session, 'tsess_123', { home, cwd: base });
  assert.equal(linked.terminal_session_id, 'tsess_123');
});


test('local SQLite mirrors remote spine tables, bespoke table retired', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-mirror-'));
  const home = path.join(base, 'home'); fs.mkdirSync(home);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo'); fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  const { createLocalSqliteDatabaseSync } = await import('../../src/local/sqlite.js');
  const { runtimeDatabasePath } = await import('../../src/local/runtime-store.js');
  const s = createLocalSession({ cwd: repo, account_id: 'au_1', title: 'mirror', agent_run_id: 'run_1' }, { home, cwd: repo });
  linkTerminalSession(s, 'term_1', { home, cwd: repo });
  const db = createLocalSqliteDatabaseSync(runtimeDatabasePath(repo));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const name of ['agentsam_chat_sessions', 'agentsam_agent_run', 'terminal_sessions', 'agentsam_session_outbox'])
    assert.ok(tables.includes(name), name);
  assert.equal(tables.includes('agentsam_project_sessions'), false);
  const chat = db.prepare('SELECT * FROM agentsam_chat_sessions').get();
  assert.equal(chat.conversation_id, s.id); assert.equal(chat.account_id, 'au_1');
  assert.equal(chat.sync_state, 'pending'); assert.equal(chat.session_kind, 'chat');
  const run = db.prepare('SELECT * FROM agentsam_agent_run WHERE id = ?').get('run_1');
  assert.equal(run.conversation_id, s.id); assert.equal(run.surface, 'cli');
  const term = db.prepare('SELECT * FROM terminal_sessions WHERE id = ?').get('term_1');
  assert.equal(term.conversation_id, s.id); assert.equal(term.agent_run_id, 'run_1');
  assert.equal(term.pty_slot, 'primary');
  db.close();
});
