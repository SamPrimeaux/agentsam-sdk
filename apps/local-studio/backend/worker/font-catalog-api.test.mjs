import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleFontCatalogRequest } from './font-catalog-api.js';
import { handleStudioThemes } from './studio-themes.js';

const accountA = 'au_font_user_a';
const accountB = 'au_font_user_b';
const origin = 'https://studio.example';

class D1Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return this.db.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.values) }; }
  async run() {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes) } };
  }
}

class D1Memory {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON');
    this.sqlite.exec('CREATE TABLE accounts (id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT \'active\')');
    this.sqlite.exec("CREATE TABLE auth_users (id TEXT PRIMARY KEY, is_superadmin INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active')");
    this.sqlite.exec(
      'CREATE TABLE r2_buckets (' +
      'id TEXT PRIMARY KEY, bucket_name TEXT NOT NULL, ownership_type TEXT NOT NULL DEFAULT \'platform\', ' +
      'owner_id TEXT, is_active INTEGER NOT NULL DEFAULT 1, custom_domain TEXT, public_dev_url TEXT, ' +
      'binding_name TEXT, access_mode TEXT DEFAULT \'binding\', connection_user_id TEXT, ' +
      'connection_account_identifier TEXT)',
    );
    this.sqlite.exec(readFileSync(new URL('../migrations/1412_fonts_catalog.sql', import.meta.url), 'utf8'));
    this.sqlite.prepare('INSERT INTO accounts (id) VALUES (?)').run(accountA);
    this.sqlite.prepare('INSERT INTO accounts (id) VALUES (?)').run(accountB);
    this.sqlite.prepare('INSERT INTO auth_users (id,is_superadmin) VALUES (?,1)').run(accountA);
    this.sqlite.prepare('INSERT INTO auth_users (id,is_superadmin) VALUES (?,0)').run(accountB);
    this.sqlite.prepare(
      "INSERT INTO r2_buckets (id,bucket_name,ownership_type,owner_id,binding_name,access_mode) VALUES ('r2_platform_theme_store','theme-store','platform','platform','THEME_STORE','binding')",
    ).run();
    this.sqlite.prepare(
      "INSERT INTO r2_buckets (id,bucket_name,ownership_type,owner_id,binding_name,access_mode) VALUES ('r2_user_fonts','sam-fonts','user',?,'USER_FONTS','binding')",
    ).run(accountA);
  }
  prepare(sql) { return new D1Statement(this.sqlite, sql); }
  async batch(statements) { const results = []; for (const statement of statements) results.push(await statement.run()); return results; }
  close() { this.sqlite.close(); }
}

class MemoryBucket {
  constructor() { this.objects = new Map(); }
  async put(key, body, options = {}) {
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
    this.objects.set(key, {
      bytes,
      httpMetadata: options.httpMetadata || {},
      customMetadata: options.customMetadata || {},
      uploaded: new Date(),
      etag: 'etag-' + key,
    });
    return { key };
  }
  async get(key) {
    const item = this.objects.get(key);
    if (!item) return null;
    return {
      body: new Response(item.bytes).body,
      httpMetadata: item.httpMetadata,
      httpEtag: item.etag,
      writeHttpMetadata(headers) {
        if (item.httpMetadata.contentType) headers.set('content-type', item.httpMetadata.contentType);
      },
    };
  }
  async delete(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
  async list({ prefix = '', limit = 100, cursor } = {}) {
    const keys = [...this.objects.keys()].filter(key => key.startsWith(prefix)).sort();
    const start = cursor ? Math.max(0, keys.findIndex(key => key > cursor)) : 0;
    const page = keys.slice(start, start + limit);
    const truncated = start + limit < keys.length;
    return {
      objects: page.map(key => {
        const item = this.objects.get(key);
        return { key, size: item.bytes.length, uploaded: item.uploaded, etag: item.etag, httpMetadata: item.httpMetadata };
      }),
      truncated,
      cursor: truncated ? page[page.length - 1] : undefined,
    };
  }
}

function request(method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.headers.origin ||= origin;
    init.headers['content-type'] ||= 'application/json';
    init.body = JSON.stringify(body);
  }
  return new Request(origin + path, init);
}

async function call(DB, env, method, path, body, accountId = accountA, headers = {}) {
  return handleFontCatalogRequest(request(method, path, body, headers), env, accountId);
}

async function json(response) {
  return { status: response.status, body: await response.json() };
}

function fixture() {
  const DB = new D1Memory();
  const bucket = new MemoryBucket();
  const env = { DB, THEME_STORE: bucket, USER_FONTS: new MemoryBucket() };
  const latinKey = 'fonts/inter/latin-wght-normal.abc123.woff2';
  const cyrillicKey = 'fonts/inter/cyrillic-wght-normal.def456.woff2';
  DB.sqlite.prepare(
    'INSERT INTO fonts (id,account_id,slug,family,category,source,bucket_id,variable,variants_json,license) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('fnt_inter', null, 'inter', 'Inter', 'sans-serif', 'fontsource', 'r2_platform_theme_store', 1,
    JSON.stringify([
      { key: latinKey, subset: 'latin', weight: 'wght', range: '100 900', style: 'normal', bytes: 100, sha256: 'a'.repeat(64) },
      { key: cyrillicKey, subset: 'cyrillic', weight: 'wght', range: '100 900', style: 'normal', bytes: 110, sha256: 'b'.repeat(64) },
    ]), 'OFL-1.1');
  bucket.objects.set(latinKey, { bytes: new Uint8Array([1, 2, 3]), httpMetadata: { contentType: 'font/woff2' }, uploaded: new Date(), etag: 'latin-etag' });
  bucket.objects.set(cyrillicKey, { bytes: new Uint8Array([4, 5, 6]), httpMetadata: { contentType: 'font/woff2' }, uploaded: new Date(), etag: 'cyrillic-etag' });
  return { DB, env, bucket };
}

test('catalog lists platform fonts and only the current account custom fonts', async () => {
  const { DB, env } = fixture();
  try {
    DB.sqlite.prepare(
      'INSERT INTO fonts (id,account_id,slug,family,category,source,variable,variants_json) VALUES (?,?,?,?,?,?,?,?)',
    ).run('fnt_a', accountA, 'sam-sans', 'Sam Sans', 'sans-serif', 'external', 0,
      JSON.stringify([{ url: 'https://fonts.example/sam.woff2', subset: 'latin', weight: '400', style: 'normal' }]));
    DB.sqlite.prepare(
      'INSERT INTO fonts (id,account_id,slug,family,category,source,variable,variants_json) VALUES (?,?,?,?,?,?,?,?)',
    ).run('fnt_b', accountB, 'other-private', 'Other Private', 'display', 'external', 0,
      JSON.stringify([{ url: 'https://fonts.example/other.woff2', subset: 'latin', weight: '400', style: 'normal' }]));

    const a = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts', undefined, accountA));
    assert.equal(a.status, 200);
    assert.equal(a.body.page.limit, 10);
    const aSlugs = a.body.items.map(item => item.slug);
    assert.ok(aSlugs.includes('inter'));
    assert.ok(aSlugs.includes('sam-sans'));
    assert.ok(!aSlugs.includes('other-private'));

    const b = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts', undefined, accountB));
    assert.ok(!b.body.items.some(item => item.slug === 'sam-sans'));
    assert.ok(b.body.items.some(item => item.slug === 'inter'));
  } finally { DB.close(); }
});

test('account font shadows the platform slug without changing the platform row', async () => {
  const { DB, env } = fixture();
  try {
    DB.sqlite.prepare(
      'INSERT INTO fonts (id,account_id,slug,family,category,source,variable,variants_json) VALUES (?,?,?,?,?,?,?,?)',
    ).run('fnt_a_inter', accountA, 'inter', 'My Inter', 'sans-serif', 'external', 0,
      JSON.stringify([{ url: 'https://fonts.example/my-inter.woff2', subset: 'latin', weight: '400', style: 'normal' }]));
    const a = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/inter', undefined, accountA));
    const b = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/inter', undefined, accountB));
    assert.equal(a.body.font.family, 'My Inter');
    assert.equal(a.body.font.accountOwned, true);
    assert.equal(b.body.font.family, 'Inter');
    assert.equal(b.body.font.accountOwned, false);
    assert.equal(DB.sqlite.prepare('SELECT family FROM fonts WHERE id=?').get('fnt_inter').family, 'Inter');
  } finally { DB.close(); }
});

test('CSS emits the exact variable range, selects one subset and uses same-origin file delivery', async () => {
  const { DB, env } = fixture();
  try {
    const result = await call(DB, env, 'GET', '/api/studio/themes/fonts/inter.css?subset=latin', undefined, null);
    assert.equal(result.status, 200);
    const css = await result.text();
    assert.match(css, /font-weight:100 900/);
    assert.match(css, /font-display:swap/);
    assert.match(css, /\/api\/studio\/themes\/fonts\/inter\/files\/0/);
    assert.doesNotMatch(css, /cyrillic-wght/);
    assert.equal(result.headers.get('content-type'), 'text/css; charset=utf-8');
  } finally { DB.close(); }
});

test('R2 font file is streamed through the same-origin route with immutable caching', async () => {
  const { DB, env } = fixture();
  try {
    const response = await call(DB, env, 'GET', '/api/studio/themes/fonts/inter/files/0', undefined, null);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'font/woff2');
    assert.match(response.headers.get('cache-control'), /immutable/);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
  } finally { DB.close(); }
});

test('external font CRUD is account-scoped and platform records stay read-only', async () => {
  const { DB, env } = fixture();
  try {
    const created = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts', {
      family: 'Brand Display', slug: 'brand-display', category: 'display', license: 'OFL-1.1',
      variants: [{ url: 'https://cdn.example.com/brand-display.woff2', subset: 'latin', weight: '400', style: 'normal' }],
    }));
    assert.equal(created.status, 201);
    assert.equal(created.body.font.source, 'external');
    assert.equal(created.body.font.variants[0].url, 'https://cdn.example.com/brand-display.woff2');

    const hidden = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/brand-display', undefined, accountB));
    assert.equal(hidden.status, 404);

    const denied = await json(await call(DB, env, 'PATCH', '/api/studio/themes/fonts/inter', { family: 'Changed' }, accountA));
    assert.equal(denied.status, 403);

    const updated = await json(await call(DB, env, 'PATCH', '/api/studio/themes/fonts/brand-display', {
      family: 'Brand Display Updated', category: 'serif',
    }));
    assert.equal(updated.status, 200);
    assert.equal(updated.body.font.family, 'Brand Display Updated');
    assert.equal(updated.body.font.category, 'serif');

    const removed = await json(await call(DB, env, 'DELETE', '/api/studio/themes/fonts/brand-display'));
    assert.equal(removed.status, 200);
    assert.equal(removed.body.deleted, true);
    const missing = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/brand-display'));
    assert.equal(missing.status, 404);
  } finally { DB.close(); }
});


test('superadmin sync reads the R2 manifest, updates the platform catalog and is repeatable', async () => {
  const { DB, env, bucket } = fixture();
  try {
    DB.sqlite.prepare(
      'INSERT INTO fonts (id,account_id,slug,family,category,source,variable,variants_json) VALUES (?,?,?,?,?,?,?,?)',
    ).run('fnt_old_font', null, 'old-font', 'Old Font', 'display', 'fontsource', 0,
      JSON.stringify([{ key: 'fonts/old-font/latin-400-normal.woff2', subset: 'latin', weight: '400', style: 'normal' }]));
    DB.sqlite.prepare(
      'INSERT INTO fonts (id,account_id,slug,family,category,source,variable,variants_json) VALUES (?,?,?,?,?,?,?,?)',
    ).run('fnt_account_inter', accountA, 'inter', 'Account Inter', 'serif', 'external', 0,
      JSON.stringify([{ url: 'https://account.example/inter.woff2', subset: 'latin', weight: '400', style: 'normal' }]));

    const manifest = {
      source: 'fontsource',
      updated_at: '2026-12-01T00:00:00.000Z',
      families: [
        {
          id: 'inter', family: 'Inter Updated', category: 'sans-serif', variable: true,
          weights: [100, 400, 900], license: 'OFL-1.1', license_key: 'fonts/inter/LICENSE.txt',
          files: [{ key: 'fonts/inter/latin-wght-normal.updated.woff2', subset: 'latin', weight: 'wght', style: 'normal', bytes: 200, sha256: 'c'.repeat(64) }],
        },
        {
          id: 'brand-test', family: 'Brand Test', category: 'display', variable: false,
          weights: [400], license: 'OFL-1.1',
          files: [{ key: 'fonts/brand-test/latin-400-normal.updated.woff2', subset: 'latin', weight: '400', style: 'normal', bytes: 300, sha256: 'd'.repeat(64) }],
        },
        {
          id: 'playwrite-ca', family: 'Playwrite CA', category: 'handwriting', variable: true,
          weights: [100, 200, 300, 400], license: 'OFL-1.1',
          files: [{ key: 'fonts/playwrite-ca/latin-400-normal.updated.woff2', subset: 'latin', weight: '400', style: 'normal', bytes: 400, sha256: 'f'.repeat(64) }],
        },
        {
          id: 'climate-crisis', family: 'Climate Crisis', category: 'display', variable: true,
          weights: [400], license: 'OFL-1.1',
          files: [{ key: 'fonts/climate-crisis/latin-400-normal.updated.woff2', subset: 'latin', weight: '400', style: 'normal', bytes: 500, sha256: '9'.repeat(64) }],
        },
      ],
    };
    await bucket.put('fonts/manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));

    const synced = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/sync', undefined, accountA));
    assert.equal(synced.status, 200);
    assert.equal(synced.body.families, 4);
    assert.equal(synced.body.variants, 4);
    assert.equal(synced.body.variableFamilies, 3);
    assert.equal(DB.sqlite.prepare('SELECT family FROM fonts WHERE id=?').get('fnt_inter').family, 'Inter Updated');
    assert.equal(JSON.parse(DB.sqlite.prepare('SELECT variants_json FROM fonts WHERE id=?').get('fnt_inter').variants_json)[0].range, '100 900');
    assert.equal(JSON.parse(DB.sqlite.prepare('SELECT variants_json FROM fonts WHERE id=?').get('fnt_playwrite-ca').variants_json)[0].range, '100 400');
    const playwriteCss = await call(DB, env, 'GET', '/api/studio/themes/fonts/playwrite-ca.css', undefined, null);
    assert.match(await playwriteCss.text(), /font-weight:100 400/);
    assert.equal(DB.sqlite.prepare('SELECT variable FROM fonts WHERE id=?').get('fnt_climate-crisis').variable, 1);
    assert.equal(JSON.parse(DB.sqlite.prepare('SELECT variants_json FROM fonts WHERE id=?').get('fnt_climate-crisis').variants_json)[0].range, undefined);
    assert.equal(DB.sqlite.prepare('SELECT is_active FROM fonts WHERE id=?').get('fnt_old_font').is_active, 0);
    assert.equal(DB.sqlite.prepare('SELECT family FROM fonts WHERE id=?').get('fnt_account_inter').family, 'Account Inter');

    const repeated = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/sync', undefined, accountA));
    assert.equal(repeated.status, 200);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM fonts WHERE account_id IS NULL AND source='fontsource' AND is_active=1").get().n, 4);
  } finally { DB.close(); }
});

test('catalog sync is denied to non-superadmins', async () => {
  const { DB, env, bucket } = fixture();
  try {
    await bucket.put('fonts/manifest.json', new TextEncoder().encode(JSON.stringify({
      families: [{ id: 'safe-font', family: 'Safe Font', category: 'sans-serif', files: [
        { key: 'fonts/safe-font/latin-400-normal.woff2', subset: 'latin', weight: '400', style: 'normal', bytes: 10, sha256: 'e'.repeat(64) },
      ] }],
    })));
    const denied = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/sync', undefined, accountB));
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error, 'font_catalog_sync_forbidden');
    assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM fonts').get().n, 1);
  } finally { DB.close(); }
});

test('font upload writes to R2, registers a hashed variant, and supports purge delete', async () => {
  const { DB, env, bucket } = fixture();
  try {
    const form = new FormData();
    form.set('family', 'My Typeface');
    form.set('slug', 'my-typeface');
    form.set('category', 'display');
    form.set('weight', '700');
    form.set('style', 'italic');
    form.set('subset', 'latin');
    form.set('license', 'OFL-1.1');
    form.set('file', new File([new Uint8Array([7, 8, 9])], 'my-typeface.woff2', { type: 'font/woff2' }));

    const uploaded = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/upload', form));
    assert.equal(uploaded.status, 201);
    assert.equal(uploaded.body.font.slug, 'my-typeface');
    assert.equal(uploaded.body.font.variants[0].weight, '700');
    assert.match(uploaded.body.font.variants[0].sha256, /^[a-f0-9]{64}$/);
    const key = [...bucket.objects.keys()].find(value => value.startsWith('fonts/uploads/' + accountA + '/my-typeface/'));
    assert.ok(key);

    const file = await call(DB, env, 'GET', '/api/studio/themes/fonts/my-typeface/files/0');
    assert.equal(file.status, 200);
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [7, 8, 9]);

    const objects = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/objects'));
    assert.ok(objects.body.items.some(item => item.key === key));
    const otherObjects = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/objects', undefined, accountB));
    assert.equal(otherObjects.body.items.length, 0);

    const removed = await json(await call(DB, env, 'DELETE', '/api/studio/themes/fonts/my-typeface?purge=true'));
    assert.equal(removed.status, 200);
    assert.equal(removed.body.objectsRetained, false);
    assert.ok(!bucket.objects.has(key));
  } finally { DB.close(); }
});


test('variable fonts with non-weight axes retain the variable flag without inventing a weight range', async () => {
  const { DB, env } = fixture();
  try {
    const created = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts', {
      family: 'Variable Width', slug: 'variable-width', category: 'sans-serif', variable: true,
      variants: [{ url: 'https://cdn.example.com/variable-width.woff2', subset: 'latin', weight: '400', style: 'normal', axes: { wdth: [75, 125] } }],
    }));
    assert.equal(created.status, 201);
    assert.equal(created.body.font.variable, true);
    assert.deepEqual(created.body.font.variants[0].axes, { wdth: [75, 125] });

    const updated = await json(await call(DB, env, 'PATCH', '/api/studio/themes/fonts/variable-width', { category: 'display' }));
    assert.equal(updated.status, 200);
    assert.equal(updated.body.font.variable, true);
    assert.equal(updated.body.font.variants[0].weight, '400');
  } finally { DB.close(); }
});

test('custom R2 uploads use the selected account-owned bucket binding', async () => {
  const { DB, env } = fixture();
  try {
    const form = new FormData();
    form.set('family', 'Bucket Typeface');
    form.set('slug', 'bucket-typeface');
    form.set('bucket_id', 'r2_user_fonts');
    form.set('category', 'sans-serif');
    form.set('weight', '500');
    form.set('style', 'normal');
    form.set('file', new File([new Uint8Array([2, 4, 6])], 'bucket-typeface.woff2', { type: 'font/woff2' }));

    const uploaded = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/upload', form));
    assert.equal(uploaded.status, 201);
    assert.equal(DB.sqlite.prepare('SELECT bucket_id FROM fonts WHERE slug=? AND account_id=?').get('bucket-typeface', accountA).bucket_id, 'r2_user_fonts');
    const key = [...env.USER_FONTS.objects.keys()].find(value => value.startsWith('fonts/uploads/' + accountA + '/bucket-typeface/'));
    assert.ok(key);

    const file = await call(DB, env, 'GET', '/api/studio/themes/fonts/bucket-typeface/files/0');
    assert.equal(file.status, 200);
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [2, 4, 6]);

    const removed = await json(await call(DB, env, 'DELETE', '/api/studio/themes/fonts/bucket-typeface?purge=true'));
    assert.equal(removed.status, 200);
    assert.ok(!env.USER_FONTS.objects.has(key));
  } finally { DB.close(); }
});

test('font input rejects unsafe external URLs, object traversal and cross-origin writes', async () => {
  const { DB, env } = fixture();
  try {
    const unsafeUrl = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts', {
      family: 'Bad Font', slug: 'bad-font', variants: [{ url: 'http://example.com/font.woff2', weight: '400', style: 'normal' }],
    }));
    assert.equal(unsafeUrl.status, 400);
    assert.equal(unsafeUrl.body.error, 'font_external_url_invalid');

    const unsafeKey = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts', {
      family: 'Bad R2 Font', slug: 'bad-r2-font', bucket_id: 'r2_platform_theme_store',
      variants: [{ key: 'fonts/uploads/' + accountA + '/../escape.woff2', weight: '400', style: 'normal' }],
    }));
    assert.equal(unsafeKey.status, 400);

    const crossOrigin = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts', {
      family: 'Cross Origin', slug: 'cross-origin',
      variants: [{ url: 'https://example.com/cross.woff2', weight: '400', style: 'normal' }],
    }, accountA, { origin: 'https://evil.example' }));
    assert.equal(crossOrigin.status, 403);
  } finally { DB.close(); }
});

test('unauthenticated callers can browse platform fonts but cannot mutate or enumerate account R2 objects', async () => {
  const { DB, env } = fixture();
  try {
    const list = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts', undefined, null));
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some(item => item.slug === 'inter'));

    const create = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts', {
      family: 'Nope', slug: 'nope', variants: [{ url: 'https://example.com/nope.woff2', weight: '400', style: 'normal' }],
    }, null));
    assert.equal(create.status, 401);

    const objects = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/objects', undefined, null));
    assert.equal(objects.status, 401);
  } finally { DB.close(); }
});



test('existing theme Worker entrypoint serves the public font catalog without a session', async () => {
  const { DB, env } = fixture();
  try {
    const list = await json(await handleStudioThemes(
      request('GET', '/api/studio/themes/fonts'),
      env,
      null,
    ));
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some(item => item.slug === 'inter'));

    const css = await handleStudioThemes(
      request('GET', '/api/studio/themes/fonts/inter.css?subset=latin'),
      env,
      null,
    );
    assert.equal(css.status, 200);
    assert.ok((await css.text()).includes('/api/studio/themes/fonts/inter/files/0'));
  } finally { DB.close(); }
});

test('Local Studio Worker routes the catalog to the Worker and binds the theme-store bucket', () => {
  const themeRouter = readFileSync(new URL('./studio-themes.js', import.meta.url), 'utf8');
  const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(themeRouter, /handleFontCatalogRequest/);
  assert.match(themeRouter, /\/api\/studio\/themes\/fonts/);
  assert.match(config, /"binding": "THEME_STORE"/);
});
