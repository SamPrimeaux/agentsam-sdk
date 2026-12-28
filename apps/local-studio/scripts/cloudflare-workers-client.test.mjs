import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';

// Test the real portable TypeScript HTTP client, without a browser or network.
const source = await readFile(new URL('../frontend/src/lib/runtime-cloudflare.ts', import.meta.url), 'utf8');
const { code } = await transform(source, { loader: 'ts', format: 'esm' });
const { loadCloudflareWorkers, loadCloudflareRuntime } = await import(
  'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
);

const fixture = { ok: true, checked_at: 1, account: { id: 'account', label: 'Authorized account' },
  connection: { state: 'connected' }, inventory: { state: 'ready', items: [] }, detail: null };

test('Workers HTTP client sends account-neutral same-origin reads and forwards cancel signals', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  const paths = [];
  try {
    globalThis.fetch = async (path, options) => {
      paths.push(path);
      assert.equal(options.signal, controller.signal);
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.headers.accept, 'application/json');
      return Response.json(path.includes('worker=') ? { ...fixture, inventory: null, detail: { state: 'missing' } } : fixture);
    };
    await loadCloudflareWorkers({ page: 2 }, controller.signal);
    await loadCloudflareWorkers({ worker: 'worker_name' }, controller.signal);
    assert.deepEqual(paths, ['/api/runtime/cloudflare/workers?page=2', '/api/runtime/cloudflare/workers?worker=worker_name']);
    assert.equal(paths.some((path) => path.includes('account_id')), false);
  } finally { globalThis.fetch = originalFetch; }
});

test('Workers HTTP client differentiates session errors and incomplete connected responses', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({}, { status: 401 });
    await assert.rejects(loadCloudflareWorkers({ page: 1 }), /Sign in again/);
    globalThis.fetch = async () => Response.json({ ...fixture, inventory: null });
    await assert.rejects(loadCloudflareWorkers({ page: 1 }), /incomplete resource response/);
    const repair = { ...fixture, connection: { state: 'repair', repair: { kind: 'connect' } }, inventory: null };
    globalThis.fetch = async () => Response.json(repair);
    assert.equal((await loadCloudflareWorkers({ page: 1 })).connection.state, 'repair');
  } finally { globalThis.fetch = originalFetch; }
});

test('existing runtime client preserves compatibility while forwarding optional cancellation', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  try {
    globalThis.fetch = async (path, options) => {
      assert.equal(path, '/api/runtime/cloudflare?range=7d');
      assert.equal(options.signal, controller.signal);
      return Response.json({ connection: { state: 'connected' }, sections: {} });
    };
    assert.deepEqual((await loadCloudflareRuntime('7d', controller.signal)).sections, {});
  } finally { globalThis.fetch = originalFetch; }
});
