import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFontCatalogClient,
  FontCatalogError,
  fontStackForCategory,
  loadFont,
} from '../src/index.js';

test('client methods target the canonical catalog routes and preserve same-origin credentials', async () => {
  const calls = [];
  const client = createFontCatalogClient({
    baseUrl: 'https://studio.example/',
    fetchImpl: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return Response.json({ ok: true, items: [], font: { slug: 'inter' } });
    },
  });

  await client.list({ q: 'Inter', category: 'sans-serif', limit: 10 });
  await client.get('inter');
  await client.create({ family: 'Brand', variants: [] });
  await client.sync();
  await client.update('brand', { category: 'display' });
  await client.remove('brand', { purge: true });
  await client.objects({ bucket_id: 'r2_fonts', prefix: 'fonts/' });

  assert.equal(calls[0].url, 'https://studio.example/api/studio/themes/fonts?q=Inter&category=sans-serif&limit=10');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[1].url, 'https://studio.example/api/studio/themes/fonts/inter');
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[3].init.method, 'POST');
  assert.equal(calls[3].url, 'https://studio.example/api/studio/themes/fonts/sync');
  assert.equal(calls[4].init.method, 'PATCH');
  assert.equal(calls[5].url, 'https://studio.example/api/studio/themes/fonts/brand?purge=true');
  assert.equal(calls[5].init.method, 'DELETE');
  assert.equal(calls[6].url, 'https://studio.example/api/studio/themes/fonts/objects?bucket_id=r2_fonts&prefix=fonts%2F');
});

test('upload sends multipart data without overriding the browser-generated content type', async () => {
  let captured;
  const client = createFontCatalogClient({
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init };
      return Response.json({ ok: true, font: { slug: 'custom' } }, { status: 201 });
    },
  });
  const file = new File([new Uint8Array([1, 2, 3])], 'custom.woff2', { type: 'font/woff2' });
  await client.upload(file, { family: 'Custom', weight: 500, bucket_id: 'r2_fonts' });
  assert.equal(captured.url, '/api/studio/themes/fonts/upload');
  assert.equal(captured.init.method, 'POST');
  assert.ok(captured.init.body instanceof FormData);
  assert.equal(captured.init.headers, undefined);
  assert.equal(captured.init.body.get('family'), 'Custom');
  assert.equal(captured.init.body.get('bucket_id'), 'r2_fonts');
});

test('client surfaces stable structured API errors', async () => {
  const client = createFontCatalogClient({
    fetchImpl: async () => Response.json({ ok: false, error: 'font_not_found' }, { status: 404 }),
  });
  await assert.rejects(client.get('missing'), error => {
    assert.ok(error instanceof FontCatalogError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'font_not_found');
    return true;
  });
});

test('loadFont fetches only the selected family and deduplicates per document and subset', async () => {
  const elements = [];
  const documentRef = {
    head: { appendChild(element) { elements.push(element); } },
    createElement(tag) { return { tag, dataset: {}, textContent: '' }; },
    fonts: { async load() { return []; } },
  };
  const urls = [];
  const fetchImpl = async url => {
    urls.push(String(url));
    return new Response('@font-face{font-family:"Inter";font-weight:100 900;}', { status: 200 });
  };

  const first = await loadFont('inter', { documentRef, fetchImpl, baseUrl: 'https://studio.example', subset: 'latin', family: 'Inter' });
  const second = await loadFont('inter', { documentRef, fetchImpl, baseUrl: 'https://studio.example', subset: 'latin', family: 'Inter' });
  assert.equal(first, second);
  assert.equal(elements.length, 1);
  assert.equal(urls.length, 1);
  assert.equal(urls[0], 'https://studio.example/api/studio/themes/fonts/inter.css?subset=latin');
  assert.equal(first.dataset.agentsamFontSlug, 'inter');
});

test('failed font loads are not cached and can be retried', async () => {
  const elements = [];
  const documentRef = {
    head: { appendChild(element) { elements.push(element); } },
    createElement(tag) { return { tag, dataset: {}, textContent: '' }; },
  };
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    return attempts === 1
      ? Response.json({ error: 'font_not_found' }, { status: 404 })
      : new Response('@font-face{}', { status: 200 });
  };
  await assert.rejects(loadFont('retry-font', { documentRef, fetchImpl }));
  await loadFont('retry-font', { documentRef, fetchImpl });
  assert.equal(attempts, 2);
  assert.equal(elements.length, 1);
});

test('font stacks use category-appropriate fallbacks', () => {
  assert.equal(fontStackForCategory('Inter', 'sans-serif'), '"Inter", sans-serif');
  assert.equal(fontStackForCategory('Fraunces', 'serif'), '"Fraunces", serif');
  assert.equal(fontStackForCategory('Handlee', 'handwriting'), '"Handlee", cursive');
});
