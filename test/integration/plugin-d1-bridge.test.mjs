import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginD1Bridge } from '../../src/capabilities/plugin-d1-bridge.js';
import { resolveD1Storage } from '../../src/knowledge/store-discovery.js';
import { openD1Store } from '../../src/knowledge/stores/d1.js';

test('knowledge D1 runs through the connected Cloudflare plugin, including writes', async () => {
  const id = '00000000-0000-4000-8000-000000000009';
  const calls = [];
  const request = async (pathname, options) => {
    calls.push({ pathname, body: options.body });
    if (pathname === '/api/database/sources') {
      return { ok: true, sources: [{ id: 'cf-d1:acct:' + id, provider: 'cloudflare-d1', database_id: id, database_name: 'elsewhere' }] };
    }
    return { ok: true, objects: [], meta: {} };
  };
  const bridge = createPluginD1Bridge({ request });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-plugin-d1-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"plugin-d1"}');
  const storage = await resolveD1Storage(root, 'elsewhere', { bridge });
  await assert.rejects(()=>openD1Store({root,storage},{bridge}),/schema_approval_required/);
  await openD1Store({ root, storage }, { bridge, schemaApproved:true });
  const writes = calls.filter((c) => c.body?.studio_approved);
  assert.ok(writes.length > 0);
  assert.ok(writes.every((c) => c.body.source_id === 'cf-d1:acct:' + id));
  assert.ok(writes.every(c=>c.body.destructive_confirmed===undefined));
  await assert.rejects(()=>bridge.invoke('agentsam_d1_write', {database_id:id,sql:'DELETE FROM customers WHERE id IN (SELECT id FROM knowledge_generations)'}),/outside_store/);
  await assert.rejects(()=>bridge.invoke('agentsam_d1_write',{database_id:id,sql:'DROP TABLE knowledge_cache'}),/outside_store/);
  await assert.rejects(()=>bridge.invoke('agentsam_d1_write',{database_id:id,sql:'CREATE TABLE IF NOT EXISTS knowledge_cache (key TEXT)'}),/schema_approval_required/);
  await assert.rejects(()=>bridge.invoke('agentsam_d1_write',{database_id:id,sql:'UPDATE knowledge_active SET id=1; DROP TABLE customers'}),/statement_not_allowed/);
});
