import assert from 'node:assert/strict';
import test from 'node:test';
import { syncSessionToRemote, mergeSessionLists } from '../src/lib/remote-session-sync.js';
import { runWranglerNative } from '../src/cloudflare/wrangler.js';

test('CLI session syncs to existing remote chat route, no fabricated transcript', async () => {
  const calls = [];
  const result = await syncSessionToRemote(
    { id: 'asess_b19d758d-0eed-4ba8-98c9-8a9987c64e87', title: 'Agent Sam session', model_key: 'cloudflare:gpt-oss' },
    { force: true, context: { token: 'x', origin: 'https://example.test' },
      hostedRequestImpl: async (ctx, path, init) => { calls.push([path, init]); return { ok: true }; } },
  );
  assert.equal(result.ok, true);
  assert.match(calls[0][0], /\/api\/studio\/chats\/asess_b19d758d.*\/messages/);
  assert.deepEqual(calls[0][1].body.messages, []);
});

test('mergeSessionLists keeps remote-only sessions visible', () => {
  const merged = mergeSessionLists(
    [{ id: 'asess_11111111-1111-4111-8111-111111111111', title: 'local', updated_at: '2026-12-23T00:00:00Z' }],
    [{ id: 'asess_22222222-2222-4222-8222-222222222222', title: 'remote', updated_at: '2026-12-23T01:00:00Z' }],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].remote_only, true);
});

test('wrangler live bindings are not truncated at 50 (WEBSITE_ASSETS regression)', async () => {
  const bindings = Array.from({ length: 51 }, (_, i) => ({ name: i === 50 ? 'WEBSITE_ASSETS' : `BINDING_${i}`, type: 'r2_bucket' }));
  const result = await runWranglerNative('versions.view', { cwd: '/tmp', name: 'agentsam-sdk', version_id: 'v1' }, {
    run: async () => ({ code: 0, stdout: JSON.stringify({ resources: { bindings } }), stderr: '' }),
  });
  assert.equal(result.data.resources.bindings.length, 51);
  assert.equal(result.data.resources.bindings[50].name, 'WEBSITE_ASSETS');
});
