import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openD1Store } from '../../src/knowledge/stores/d1.js';

// Fake wrangler: executes the SQL against an in-memory SQLite so the real SQL is exercised.
function fakeRunner() {
  const db = new DatabaseSync(':memory:');
  const calls = [];
  const runner = async (_bin, args) => {
    const sql = args.includes('--file') ? (await import('node:fs')).readFileSync(args[args.indexOf('--file') + 1], 'utf8') : args[args.indexOf('--command') + 1];
    calls.push(sql);
    const blocks = [];
    for (const stmt of sql.split(/;\n|;$/).map((x) => x.trim()).filter(Boolean)) {
      if (/^\s*(SELECT)/i.test(stmt)) blocks.push({ success: true, results: db.prepare(stmt).all(), meta: { changes: 0 } });
      else { const r = db.prepare(stmt).run(); blocks.push({ success: true, results: [], meta: { changes: Number(r.changes) } }); }
    }
    return { stdout: JSON.stringify(blocks) };
  };
  return { runner, calls, db };
}
const target = { root: process.cwd(), storage: { database: 'my-db' } };
const gen = (id, big = '') => ({ id, scope_key: 's1', created_at: '2026-11-22T00:00:00Z', files: [{ p: 'a' }], chunks: [{ text: `é'"${big}` }], config: { embedding: { provider: 'none', model: 'none' }, scope: { name: 'x' } } });

test('publish/active round trip with large, non-ASCII, quote-heavy payloads', async () => {
  const { runner, calls } = fakeRunner();
  const store = await openD1Store(target, { runner, schemaApproved:true });
  const g = gen('g1', 'x'.repeat(200_000));
  await store.publish(g, null);
  assert.deepEqual(await store.active('s1'), g);
  assert.ok(calls.every((c) => Math.max(...c.split('\n').map((l) => l.length)) < 100_000), 'every statement under D1 100KB limit');
  assert.equal((await store.scopeStatus('s1')).active_id, 'g1');
  assert.deepEqual((await store.historicalSummaries())[0], { scope_key: 's1', generation_id: 'g1', created_at: g.created_at, files: 1, chunks: 1, provider: 'none', model: 'none', embedded: false, source_scope: { name: 'x' }, active: true });
});

test('publish is compare-and-swap', async () => {
  const { runner } = fakeRunner();
  const store = await openD1Store(target, { runner, schemaApproved:true });
  await store.publish(gen('g1'), null);
  await assert.rejects(() => store.publish(gen('g2'), null), /concurrently/);
  await store.publish(gen('g2'), 'g1');
  assert.equal((await store.active('s1')).id, 'g2');
  assert.equal((await store.history('s1')).length, 2);
});

test('compare-and-swap refuses to recreate a missing active pointer when an expected generation was supplied', async () => {
  const { runner, db } = fakeRunner();
  const store = await openD1Store(target, { runner, schemaApproved:true });
  await store.publish(gen('g1'), null);
  db.prepare("DELETE FROM knowledge_active WHERE scope='s1'").run();
  await assert.rejects(() => store.publish(gen('g2'), 'g1'), /concurrently/);
  assert.equal(await store.active('s1'), null);
});

test('cache and observations', async () => {
  const { runner } = fakeRunner();
  const store = await openD1Store(target, { runner, schemaApproved:true });
  await store.cachePut('k', { v: [1, 2] });
  assert.deepEqual(await store.cacheGet('k'), { v: [1, 2] });
  assert.equal(await store.cacheGet('missing'), null);
  await store.observe('ns', { id: 'o1', created_at: '2026-01-01', note: "it's" });
  assert.deepEqual(await store.observations('ns'), [{ id: 'o1', created_at: '2026-01-01', note: "it's" }]);
});

test('read-only open of an empty database returns null; no database name is rejected', async () => {
  const { runner } = fakeRunner();
  assert.equal(await openD1Store(target, { runner, readOnly: true }), null);
  await assert.rejects(() => openD1Store({ root: '.', storage: {} }, { runner }), /requires_database/);
});

function fakeMcpBridge({ writable = true } = {}) {
  const db = new DatabaseSync(':memory:');
  const calls = [];
  const allowedTools = ['agentsam_cf_d1_list', 'agentsam_d1_query', ...(writable ? ['agentsam_d1_write', 'agentsam_d1_delete'] : [])];
  const bridge = {
    available: true,
    source: 'mcp_oauth',
    allowedTools,
    async invoke(tool, args) {
      calls.push({ tool, args });
      if (tool === 'agentsam_d1_query') {
        return { success: true, results: db.prepare(args.sql).all(...(args.params||[])), meta: { changes: 0 } };
      }
      if (tool === 'agentsam_d1_write') {
        const result = db.prepare(args.sql).run(...(args.params||[]));
        return { success: true, results: [], meta: { changes: Number(result.changes) } };
      }
      throw new Error('unexpected_mcp_tool:' + tool);
    },
  };
  return { bridge, calls, db };
}

const mcpTarget = {
  root: process.cwd(),
  storage: {
    driver: 'd1',
    database: 'inneranimalmedia-business',
    database_id: '00000000-0000-4000-8000-000000000001',
    transport: 'mcp',
  },
};

test('MCP-backed D1 knowledge store persists generations through the authorized account database tools', async () => {
  const { bridge, calls } = fakeMcpBridge();
  const store = await openD1Store(mcpTarget, { bridge, schemaApproved:true });
  const generation = gen('mcp-g1', 'account-connected');
  await store.publish(generation, null);
  assert.deepEqual(await store.active('s1'), generation);
  assert.equal((await store.scopeStatus('s1')).active_id, 'mcp-g1');
  assert.ok(calls.some((call) => call.tool === 'agentsam_d1_query'));
  assert.ok(calls.some((call) => call.tool === 'agentsam_d1_write'));
  assert.ok(calls.every((call) => call.args.database_id === mcpTarget.storage.database_id));
});

test('Connected D1 knowledge writes require the existing grant to include write authority', async () => {
  const { bridge, calls } = fakeMcpBridge({ writable: false });
  await assert.rejects(() => openD1Store(mcpTarget, { bridge }), /d1_mcp_write_scope_required/);
  assert.equal(calls.length, 0);
});

test('MCP-backed D1 read-only open does not require write scope or create missing tables', async () => {
  const { bridge, calls } = fakeMcpBridge({ writable: false });
  assert.equal(await openD1Store(mcpTarget, { bridge, readOnly: true }), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'agentsam_d1_query');
});


test('MCP-backed D1 blob writes stay under the MCP SQL payload limit and reads are paginated', async () => {
  const { bridge, calls } = fakeMcpBridge();
  const store = await openD1Store(mcpTarget, { bridge, schemaApproved:true });
  const generation = gen('mcp-quotes', "'".repeat(90_000));
  await store.publish(generation, null);
  assert.deepEqual(await store.active('s1'), generation);
  const writes = calls.filter((call) => call.tool === 'agentsam_d1_write');
  assert.ok(writes.length > 10, 'large payload is split into multiple D1 writes');
  assert.ok(writes.every((call) => call.args.sql.length <= 12_000), 'every write fits the MCP D1 SQL input limit');
  const blobReads = calls.filter((call) => call.tool === 'agentsam_d1_query' && /SELECT body FROM knowledge_blobs/.test(call.args.sql));
  assert.ok(blobReads.length > 1, 'large payload is read in bounded pages');
  assert.ok(blobReads.every((call) => /LIMIT 8 OFFSET \d+$/.test(call.args.sql)));
});

test('D1 setup never creates tables without explicit schema approval', async () => {
  const { runner,calls }=fakeRunner();
  await assert.rejects(()=>openD1Store(target,{runner}),/schema_approval_required/);
  assert.ok(calls.every(sql=>/^SELECT/.test(sql)));
});
