import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const app = new URL('../', import.meta.url);
const json = async (rel) => JSON.parse(await readFile(new URL(rel, app), 'utf8'));
const exists = (rel) => stat(new URL(rel, app)).then(() => true, () => false);

test('app is split into frontend/ and backend/ with nothing left at the old root locations', async () => {
  for (const rel of ['frontend/index.html', 'frontend/src/main.tsx', 'frontend/public/sources/manifest.json', 'backend/server.mjs', 'backend/store.mjs', 'backend/config.mjs', 'bin/primetech.mjs']) assert.ok(await exists(rel), rel + ' exists');
  for (const rel of ['src', 'public', 'index.html', 'bin/agentsam-design-canvas.mjs']) assert.equal(await exists(rel), false, rel + ' moved');
  const pkg = await json('package.json');
  assert.equal(pkg.bin.primetech, './bin/primetech.mjs');
  assert.equal(pkg.bin['agentsam-design-canvas'], './bin/primetech.mjs');
  for (const entry of ['frontend/dist/**', 'backend/**', 'bin/**']) assert.ok(pkg.files.includes(entry));
});

test('manifest declares the PrimeTech product, one backend config source and the split entrypoints', async () => {
  const manifest = await json('agentsam.app.json');
  assert.equal(manifest.name, 'PrimeTech');
  assert.equal(manifest.id, 'design-canvas'); // registry identity stays stable while the brand changes
  assert.deepEqual(manifest.entrypoints, { frontend: './frontend/dist', backend: './backend/server.mjs', cli: './bin/primetech.mjs' });
  assert.equal(manifest.backend.api, '/api/work/canvases');
  assert.equal(manifest.backend.storage.kind, 'file');
  assert.equal(manifest.routes.mounts[0].shell, 'frontend/dist/index.html');
  assert.equal(manifest.embed.build.output, 'frontend/dist');
});

test('every P colorway is complete, every entry point resolves, and generated icons match the brand source', async () => {
  const brand = await json('frontend/src/brand/primetech-brand.json');
  assert.equal(Object.keys(brand.colorways).length, 8);
  for (const [key, way] of Object.entries(brand.colorways)) {
    for (const facet of [...brand.facets, 'tile']) assert.match(way[facet], /^#[0-9a-f]{6}$/i, key + '.' + facet);
    const slug = key.replace(/^prime-/, '');
    const tile = await readFile(new URL('frontend/public/brand/primetech/icons/p-prime-' + slug + '-tile.svg', app), 'utf8');
    const symbol = await readFile(new URL('frontend/public/brand/primetech/icons/p-prime-' + slug + '.svg', app), 'utf8');
    for (const facet of brand.facets) { assert.ok(symbol.includes(way[facet]), slug + ' symbol ' + facet); assert.ok(tile.includes(way[facet]), slug + ' tile ' + facet); }
    assert.ok(tile.includes(way.tile));
  }
  for (const [entry, way] of Object.entries(brand.entryPoints)) assert.ok(brand.colorways[way], entry + ' -> ' + way);
  for (const entry of ['design', 'slides', 'document', 'spreadsheet', 'system', 'code', 'page', 'whiteboard', 'gallery']) assert.ok(brand.entryPoints[entry], entry + ' has a mark');
  assert.deepEqual(['top', 'right', 'left', 'bottom', 'mid'].map((f) => brand.colorways['prime-spectrum'][f]), ['#ff2d3d', '#ff7a1f', '#8a4fff', '#22c55e', '#00b3f0']);
  const ico = await readFile(new URL('frontend/public/favicon.ico', app));
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 3);
  const index = await readFile(new URL('frontend/index.html', app), 'utf8');
  assert.match(index, /<title>PrimeTech<\/title>/);
  assert.ok(index.includes('favicon.svg') && index.includes('favicon.ico') && index.includes('apple-touch-icon.png') && index.includes('site.webmanifest'));
});

test('UI shows the brand P in the gallery header and a per-type starter icon in the gallery, editor header, Create menus and empty chat', async () => {
  const appSource = await readFile(new URL('frontend/src/DesignCanvasApp.tsx', app), 'utf8');
  const menus = await readFile(new URL('frontend/src/components/EditorMenus.tsx', app), 'utf8');
  assert.ok(appSource.includes('<PrimeMark entry="gallery"'));
  assert.ok(appSource.includes('entry={active.type}'));
  assert.ok(appSource.includes('primeIconUrl(entry'));
  assert.ok(menus.includes('<StarterIcon entry="spreadsheet"'));
  const starter = await readFile(new URL('frontend/src/brand/StarterIcon.tsx', app), 'utf8');
  for (const type of ['slides', 'design', 'system', 'whiteboard']) assert.ok(starter.includes(type + ': CREATIVE_WIDGET_COVERS'), 'cover-backed starter icon for ' + type);
  for (const type of ['document', 'spreadsheet', 'page', 'data']) assert.ok(new RegExp(type + ': ').test(starter), 'glyph fallback for ' + type);
  const chat = await readFile(new URL('frontend/src/StudioChatPane.tsx', app), 'utf8');
  assert.ok(chat.includes('<StarterIcon entry={chat.kind}'));
  const main = await readFile(new URL('frontend/src/main.tsx', app), 'utf8');
  assert.ok(main.includes('/api/primetech/health') && main.includes("storage={hosted ? 'hosted' : 'local'}"));
});

test('file store enforces revisions, If-Match and recoverable archive', async () => {
  const { createStore, StoreError } = await import(new URL('backend/store.mjs', app));
  const dir = await mkdtemp(join(tmpdir(), 'primetech-store-'));
  try {
    const store = createStore(dir);
    await store.ready();
    const created = await store.create('canvas_a', { name: 'A', host: 'design' });
    assert.equal(created.revision, 1);
    await assert.rejects(store.create('canvas_a', { name: 'again' }), (e) => e instanceof StoreError && e.status === 409);
    await assert.rejects(store.update('canvas_a', { name: 'B' }, undefined), (e) => e.status === 428);
    await assert.rejects(store.update('canvas_a', { name: 'B' }, '"stale"'), (e) => e.status === 412);
    const updated = await store.update('canvas_a', { name: 'B', host: 'design' }, '"' + created.contentHash + '"');
    assert.equal(updated.revision, 2);
    assert.notEqual(updated.contentHash, created.contentHash);
    assert.equal((await store.get('canvas_a')).document.name, 'B');
    await assert.rejects(store.get('../evil'), (e) => e.status === 400);
    await store.archive('canvas_a', '"' + updated.contentHash + '"');
    assert.deepEqual(await store.list(), []);
    assert.equal((await readdir(join(dir, 'archive'))).length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('backend serves the document API and the built frontend from one process', async () => {
  const { createPrimeTech } = await import(new URL('backend/server.mjs', app));
  const { resolveConfig } = await import(new URL('backend/config.mjs', app));
  const dir = await mkdtemp(join(tmpdir(), 'primetech-server-'));
  const config = { ...resolveConfig({ data: dir }), host: '127.0.0.1', port: 0 };
  const instance = createPrimeTech(config);
  const server = await instance.listen();
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const health = await (await fetch(base + '/api/primetech/health')).json();
    assert.equal(health.ok, true); assert.equal(health.name, 'PrimeTech');
    const post = await fetch(base + '/api/work/canvases', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'canvas_http', document: { name: 'H', host: 'slides' } }) });
    assert.equal(post.status, 201);
    const etag = post.headers.get('etag');
    assert.equal((await fetch(base + '/api/work/canvases/canvas_http', { method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': '"nope"' }, body: JSON.stringify({ document: { name: 'x' } }) })).status, 412);
    const put = await fetch(base + '/api/work/canvases/canvas_http', { method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': etag }, body: JSON.stringify({ document: { name: 'H2', host: 'slides' } }) });
    assert.equal(put.status, 200);
    const list = await (await fetch(base + '/api/work/canvases?workspace=creative')).json();
    assert.equal(list.canvases[0].name, 'H2');
    const shell = await fetch(base + '/');
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /PrimeTech/);
    assert.equal((await fetch(base + '/design/canvas_deep_link')).status, 200); // SPA fallback
    assert.equal((await fetch(base + '/missing.js')).status, 404);
    assert.equal((await fetch(base + '/favicon.ico')).headers.get('content-type'), 'image/x-icon');
    const traversal = await fetch(base + '/%2e%2e/%2e%2e/package.json');
    assert.ok(traversal.status === 403 || traversal.status === 404);
  } finally { await new Promise((ok) => server.close(ok)); await rm(dir, { recursive: true, force: true }); }
});
