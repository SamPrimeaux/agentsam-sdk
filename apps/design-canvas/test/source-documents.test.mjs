import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

async function load() {
  const result = await build({
    entryPoints: [new URL('../src/source-documents.ts', import.meta.url).pathname],
    bundle: true, platform: 'node', format: 'esm', write: false,
    loader: { '.json': 'json' },
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
}

test('documents are fetched on demand from the packaged path, once, and only if packaged', async () => {
  const docs = await load();
  const manifest = JSON.parse(await readFile(new URL('../public/sources/manifest.json', import.meta.url), 'utf8'));
  assert.equal(docs.packagedSourceKeys.length, manifest.boards.length);
  const stock = manifest.boards.find((board) => board.family === 'stock');
  const key = stock.family + '/' + stock.filename;
  assert.ok(docs.isPackagedSource(key));
  assert.equal(docs.cachedSourceDocument(key), undefined, 'nothing is loaded until it is asked for');

  const requested = [];
  const fetcher = async (url) => { requested.push(url); return { ok: true, text: async () => '<body>' + key + '</body>' }; };
  const [first, second] = await Promise.all([docs.loadSourceDocument('./sources', key, fetcher), docs.loadSourceDocument('./sources', key, fetcher)]);
  assert.equal(first, '<body>' + key + '</body>');
  assert.equal(second, first);
  assert.equal(requested.length, 1, 'concurrent callers share one request');
  assert.equal(docs.cachedSourceDocument(key), first);
  await docs.loadSourceDocument('./sources', key, fetcher);
  assert.equal(requested.length, 1, 'a loaded document is not fetched again');
  assert.equal(requested[0], './sources/stock/' + stock.filename.split('/').map(encodeURIComponent).join('/'));

  assert.equal(await docs.loadSourceDocument('./sources', '../../etc/passwd', fetcher), undefined, 'unpackaged paths are never requested');
  assert.equal(requested.length, 1);
});

test('a failed load is not cached, so the next call retries', async () => {
  const docs = await load();
  const manifest = JSON.parse(await readFile(new URL('../public/sources/manifest.json', import.meta.url), 'utf8'));
  const board = manifest.boards.find((b) => b.family === 'agentsam');
  const key = board.family + '/' + board.filename;
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls === 1) return { ok: false, text: async () => '' }; return { ok: true, text: async () => 'ok' }; };
  assert.equal(await docs.loadSourceDocument('./sources', key, flaky), undefined);
  assert.equal(await docs.loadSourceDocument('./sources', key, flaky), 'ok');
  assert.equal(calls, 2);
});

test('the bundle no longer inlines the designs', async () => {
  const app = await readFile(new URL('../dist/app.js', import.meta.url));
  assert.ok(app.length < 1.5 * 1024 * 1024, 'app.js is ' + app.length + ' bytes');
});
