import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderRuntimeIDEWorkspace, type IDEPluginRuntimeConnection } from './remote-ide-workspace.ts';

for (const lane of ['local', 'remote', 'sandbox'] as const) {
  test(`runtime Files keeps paths and previews on the selected ${lane} connection`, async (t) => {
    const connection = {
      id: `conn_${lane}`, execution_lane: lane, default_root: null,
      operations: ['filesystem.list', 'filesystem.read', 'filesystem.preview', 'filesystem.write'],
    } as IDEPluginRuntimeConnection;

    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      assert.equal(url, '/api/work/ide/runtime/operation');
      const body = init?.body;
      assert.equal(typeof body, 'string');
      const { lane: actualLane, connection_id, operation, input } = JSON.parse(String(body));
      assert.equal(actualLane, lane);
      assert.equal(connection_id, connection.id);
      if (operation === 'filesystem.list') {
        assert.equal(input.path, 'nested');
        return Response.json({ ok: true, result: {
          root: '/home/agent/nested',
          entries: [{ kind: 'file', path: '/home/agent/nested/file.png' }],
        } });
      }
      assert.equal(input.path, 'nested/file.png');
      if (operation === 'filesystem.preview') {
        const preview = lane === 'sandbox' ? { content_base64: 'AAEC' } : { encoding: 'base64', content: 'AAEC' };
        return Response.json({ ok: true, result: { ...preview, bytes: 3, sha256: 'abc' } });
      }
      if (operation === 'filesystem.write') {
        assert.equal(input.expected_sha256, 'abc');
        return Response.json({ ok: false, error: 'version_conflict' }, { status: 409 });
      }
      throw new Error('unexpected runtime operation');
    });

    const workspace = createProviderRuntimeIDEWorkspace(connection);
    const [entry] = await workspace.list('nested');
    assert.equal(entry?.path, 'nested/file.png');
    const preview = await workspace.preview?.(entry.path);
    assert.ok(preview);
    try {
      assert.equal(preview.contentType, 'image/png');
      assert.deepEqual(new Uint8Array(await (await fetchBlob(preview.url)).arrayBuffer()), new Uint8Array([0, 1, 2]));
    } finally {
      preview.release?.();
    }
    const write = await workspace.write(entry.path, 'stale', 'abc');
    assert.equal(write.ok, false);
    if (!write.ok) assert.equal(write.code, 'version_conflict');
  });
}

const fetchBlob = globalThis.fetch;
