import test from 'node:test';
import assert from 'node:assert/strict';
import { runDb } from '../../src/commands/db.js';

function fakeHost() {
  const calls = [];
  const sources = [{ id: 'cf-d1:acc:11111111-1111-1111-1111-111111111111', label: 'shop', database_id: '11111111-1111-1111-1111-111111111111', account_id: 'a'.repeat(32), writable: true }];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url); const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path: u.pathname + u.search, method: init.method || 'GET', body, auth: init.headers.authorization });
    const ok = (data) => ({ ok: true, status: 200, json: async () => ({ ok: true, ...data }) });
    if (u.pathname === '/api/database/sources') return ok({ sources, accounts: [{ id: 'a'.repeat(32), name: 'Main', writable: true }] });
    if (u.pathname === '/api/database/resources') return ok({ result: { uuid: '22222222-2222-2222-2222-222222222222', name: body.name } });
    if (u.pathname === '/api/database/tables') return ok({ tables: [{ name: 'products' }] });
    if (u.pathname === '/api/database/query') {
      if (/drop/i.test(body.sql) && !body.destructive_confirmed) return { ok: false, status: 409, json: async () => ({ ok: false, error: 'destructive_sql_requires_confirmation', requires_destructive_confirmation: true }) };
      return ok({ rows: [] });
    }
    return { ok: false, status: 404, json: async () => ({ ok: false, error: 'not_found' }) };
  };
  return { calls, opts: { fetchImpl, hostedContext: { token: 'tok', origin: 'https://studio.test' }, write: () => {} } };
}

test('databases lists account D1 through the hosted API', async () => {
  const h = fakeHost();
  const r = await runDb(['databases'], h.opts);
  assert.equal(r.sources.length, 1);
  assert.equal(h.calls[0].auth, 'Bearer tok');
});

test('create resolves the single connected account and posts a create action', async () => {
  const h = fakeHost();
  const r = await runDb(['create', 'newdb', '--location', 'wnam'], h.opts);
  const post = h.calls.find((c) => c.path === '/api/database/resources');
  assert.deepEqual(post.body, { action: 'create', account_id: 'a'.repeat(32), name: 'newdb', primary_location_hint: 'wnam' });
  assert.equal(r.database.name, 'newdb');
});

test('remove requires the exact name and then sends a confirmed delete', async () => {
  const h = fakeHost();
  await assert.rejects(runDb(['remove', 'shop'], h.opts), /exact_database_name_confirmation_required/);
  await runDb(['remove', 'shop', '--confirm', 'shop'], h.opts);
  const post = h.calls.filter((c) => c.path === '/api/database/resources').pop();
  assert.equal(post.body.action, 'delete');
  assert.equal(post.body.destructive_confirmed, true);
});

test('sql forwards approval flags; destructive SQL needs --confirm-destructive', async () => {
  const h = fakeHost();
  await assert.rejects(runDb(['sql', 'shop', 'DROP TABLE products', '--yes'], h.opts), /destructive/);
  await runDb(['sql', 'shop', 'DROP TABLE products', '--yes', '--confirm-destructive'], h.opts);
  const last = h.calls.filter((c) => c.path === '/api/database/query').pop();
  assert.equal(last.body.studio_approved, true);
  assert.equal(last.body.destructive_confirmed, true);
});

test('tables lists tables for a named database', async () => {
  const h = fakeHost();
  const r = await runDb(['tables', 'shop'], h.opts);
  assert.equal(r.tables[0].name, 'products');
});
