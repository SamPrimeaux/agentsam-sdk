import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSession, getSession } from '../src/lib/sessions.js';
import { createLocalSession, listSessionOutbox, syncLocalSession } from '../src/lib/local-sessions.js';
import { normalizeHostname, normalizePlatform } from '../src/lib/terminal-local.js';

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
  const session = createLocalSession({ cwd, account_id: 'au_1', title: 'CLI work' });
  assert.equal(session.sync_state, 'pending');
  assert.equal(listSessionOutbox({ cwd }).length, 1);
  const DB = fakeD1();
  const result = await syncLocalSession(session, { env: { DB }, cwd });
  assert.equal(result.synced, true);
  assert.equal(result.session.sync_state, 'synced');
  assert.equal(result.session.conversation_id, session.id);
  assert.equal(DB.rows.get(session.id).account_id, 'au_1');
  assert.equal(listSessionOutbox({ cwd }).length, 0);
});

test('terminal identity normalization', () => {
  assert.equal(normalizeHostname('Sams-iMac.local'), 'sams-imac');
  assert.equal(normalizePlatform('darwin'), 'macos');
});
