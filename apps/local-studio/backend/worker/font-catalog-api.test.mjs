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
      'connection_account_identifier TEXT, public_access INTEGER DEFAULT 0, cors_enabled INTEGER DEFAULT 0, jurisdiction TEXT DEFAULT \'default\')',
    );
    this.sqlite.exec(readFileSync(new URL('../migrations/1412_fonts_catalog.sql', import.meta.url), 'utf8'));
    this.sqlite.prepare('INSERT INTO accounts (id) VALUES (?)').run(accountA);
    this.sqlite.prepare('INSERT INTO accounts (id) VALUES (?)').run(accountB);
    this.sqlite.prepare('INSERT INTO auth_users (id,is_superadmin) VALUES (?,1)').run(accountA);
    this.sqlite.prepare('INSERT INTO auth_users (id,is_superadmin) VALUES (?,0)').run(accountB);
    this.sqlite.prepare(
      "INSERT INTO r2_buckets (id,bucket_name,ownership_type,owner_id,custom_domain,public_access,cors_enabled,access_mode,connection_user_id,connection_account_identifier) VALUES ('r2_platform_theme_store','theme-store','platform','platform','cdn.inneranimalmedia.com',1,1,'oauth_api',?,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')",
    ).run(accountA);
    this.sqlite.prepare(
      "INSERT INTO r2_buckets (id,bucket_name,ownership_type,owner_id,access_mode,connection_user_id,connection_account_identifier) VALUES ('r2_user_fonts','sam-fonts','user',?,'oauth_api',?,'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')",
    ).run(accountA, accountA);
  }
  prepare(sql) { return new D1Statement(this.sqlite, sql); }
  async batch(statements) { const results = []; for (const statement of statements) results.push(await statement.run()); return results; }
  close() { this.sqlite.close(); }
}

function createR2Options(themeStore, userFonts) {
  const accountIds = ['a'.repeat(32), 'b'.repeat(32)];
  const grantedScopes = [
    'workers-r2.read',
    'workers-r2.write',
    'workers-r2-bucket-item.read',
    'workers-r2-bucket-item.write',
  ];
  const calls = [];
  const storeFor = bucketName => bucketName === 'theme-store' ? themeStore
    : bucketName === 'sam-fonts' ? userFonts : null;
  return {
    calls,
    listConnections: async () => accountIds.map(cloudflareAccountId => ({
      status: 'connected',
      cloudflareAccountId,
    })),
    resolveCredential: async ({ explicitAccountId }) => ({
      status: 'ready',
      bearerToken: 'test-cloudflare-oauth-token',
      accountId: explicitAccountId,
      grantedScopes,
      connectionId: 'cfoa_test_connection',
    }),
    fetchImpl: async (input, init = {}) => {
      const url = new URL(input);
      const method = String(init.method || 'GET').toUpperCase();
      const requestHeaders = new Headers(init.headers);
      calls.push({
        method,
        url: url.toString(),
        authorization: requestHeaders.get('authorization') || '',
      });
      const match = url.pathname.match(/\/accounts\/[^/]+\/r2\/buckets\/([^/]+)\/objects(?:\/(.+))?$/);
      if (!match) return new Response(null, { status: 404 });
      const bucketName = decodeURIComponent(match[1]);
      const store = storeFor(bucketName);
      if (!store) return new Response(null, { status: 404 });

      if (!match[2] && method === 'GET') {
        const prefix = url.searchParams.get('prefix') || '';
        const cursor = url.searchParams.get('cursor') || '';
        const all = [...store.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b));
        const remaining = cursor ? all.filter(([key]) => key > cursor) : all;
        const limit = Number(url.searchParams.get('per_page') || 100);
        const page = remaining.slice(0, limit);
        const truncated = page.length < remaining.length;
        return Response.json({
          success: true,
          result: page.map(([key, bytes]) => ({
            key,
            size: bytes.byteLength,
            etag: 'etag-' + key,
            httpMetadata: { contentType: key.endsWith('.json') ? 'application/json' : 'font/woff2' },
            uploaded: '2026-12-01T00:00:00.000Z',
          })),
          result_info: { truncated, cursor: truncated ? page[page.length - 1][0] : null, delimited: [] },
        });
      }

      const key = match[2].split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') {
        const bytes = store.get(key);
        if (!bytes) return new Response(null, { status: 404 });
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': key.endsWith('.json') ? 'application/json' : 'font/woff2' },
        });
      }
      if (method === 'PUT') {
        const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
        store.set(key, bytes);
        return new Response(null, { status: 200 });
      }
      if (method === 'DELETE') {
        store.delete(key);
        return Response.json({ success: true, result: {} });
      }
      return new Response(null, { status: 405 });
    },
  };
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

async function call(DB, env, method, path, body, accountId = accountA, headers = {}, r2Options = {}) {
  return handleFontCatalogRequest(request(method, path, body, headers), env, accountId, { r2Options });
}

async function json(response) {
  return { status: response.status, body: await response.json() };
}

function fixture() {
  const DB = new D1Memory();
  const themeStore = new Map();
  const userFonts = new Map();
  const r2Options = createR2Options(themeStore, userFonts);
  const env = { DB };
  const latinKey = 'fonts/inter/latin-wght-normal.abc123.woff2';
  const cyrillicKey = 'fonts/inter/cyrillic-wght-normal.def456.woff2';
  DB.sqlite.prepare(
    'INSERT INTO fonts (id,account_id,slug,family,category,source,bucket_id,variable,variants_json,license) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('fnt_inter', null, 'inter', 'Inter', 'sans-serif', 'fontsource', 'r2_platform_theme_store', 1,
    JSON.stringify([
      { key: latinKey, subset: 'latin', weight: 'wght', range: '100 900', style: 'normal', bytes: 100, sha256: 'a'.repeat(64) },
      { key: cyrillicKey, subset: 'cyrillic', weight: 'wght', range: '100 900', style: 'normal', bytes: 110, sha256: 'b'.repeat(64) },
    ]), 'OFL-1.1');
  themeStore.set(latinKey, new Uint8Array([1, 2, 3]));
  themeStore.set(cyrillicKey, new Uint8Array([4, 5, 6]));
  return { DB, env, themeStore, userFonts, r2Options };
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

test('CSS emits the exact variable range, selects one subset and uses the public theme-store CDN', async () => {
  const { DB, env } = fixture();
  try {
    const result = await call(DB, env, 'GET', '/api/studio/themes/fonts/inter.css?subset=latin', undefined, null);
    assert.equal(result.status, 200);
    const css = await result.text();
    assert.match(css, /font-weight:100 900/);
    assert.match(css, /font-display:swap/);
    assert.match(css, /https:\/\/cdn\.inneranimalmedia\.com\/fonts\/inter\/latin-wght-normal\.abc123\.woff2/);
    assert.doesNotMatch(css, /cyrillic-wght/);
    assert.equal(result.headers.get('content-type'), 'text/css; charset=utf-8');
    const detail = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/inter', undefined, null));
    assert.equal(detail.body.font.variants[0].url, 'https://cdn.inneranimalmedia.com/fonts/inter/latin-wght-normal.abc123.woff2');
  } finally { DB.close(); }
});

test('platform font delivery falls back to same-origin until R2 CORS is enabled', async () => {
  const { DB, env } = fixture();
  try {
    DB.sqlite.prepare("UPDATE r2_buckets SET cors_enabled = 0 WHERE id = 'r2_platform_theme_store'").run();
    const css = await call(DB, env, 'GET', '/api/studio/themes/fonts/inter.css?subset=latin', undefined, null);
    const cssText = await css.text();
    assert.match(cssText, /\/api\/studio\/themes\/fonts\/inter\/files\/0/);
    assert.doesNotMatch(cssText, /https:\/\/cdn\.inneranimalmedia\.com/);
    const detail = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/inter', undefined, null));
    assert.match(detail.body.font.variants[0].url, /\/api\/studio\/themes\/fonts\/inter\/files\/0/);
  } finally { DB.close(); }
});

test('OAuth R2 font file is streamed through the same-origin fallback route', async () => {
  const { DB, env, r2Options } = fixture();
  try {
    const response = await call(DB, env, 'GET', '/api/studio/themes/fonts/inter/files/0', undefined, null, {}, r2Options);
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


test('superadmin sync reads the R2 manifest through Cloudflare OAuth and is repeatable', async () => {
  const { DB, env, themeStore, r2Options } = fixture();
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
    themeStore.set('fonts/manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));

    const synced = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/sync', undefined, accountA, {}, r2Options));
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

    const repeated = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/sync', undefined, accountA, {}, r2Options));
    assert.equal(repeated.status, 200);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM fonts WHERE account_id IS NULL AND source='fontsource' AND is_active=1").get().n, 4);
  } finally { DB.close(); }
});

test('catalog sync is denied to non-superadmins before any OAuth R2 read', async () => {
  const { DB, env } = fixture();
  try {
    const denied = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/sync', undefined, accountB));
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error, 'font_catalog_sync_forbidden');
    assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM fonts').get().n, 1);
  } finally { DB.close(); }
});

test('font upload uses OAuth PUT, registers a hashed variant, lists and purges through OAuth DELETE', async () => {
  const { DB, env, themeStore, r2Options } = fixture();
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

    const uploaded = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/upload', form, accountA, {}, r2Options));
    assert.equal(uploaded.status, 201);
    assert.equal(uploaded.body.font.slug, 'my-typeface');
    assert.equal(uploaded.body.font.variants[0].weight, '700');
    assert.match(uploaded.body.font.variants[0].sha256, /^[a-f0-9]{64}$/);
    const key = [...themeStore.keys()].find(value => value.startsWith('fonts/uploads/' + accountA + '/my-typeface/'));
    assert.ok(key);

    const file = await call(DB, env, 'GET', '/api/studio/themes/fonts/my-typeface/files/0', undefined, accountA, {}, r2Options);
    assert.equal(file.status, 200);
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [7, 8, 9]);

    const objects = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/objects', undefined, accountA, {}, r2Options));
    assert.ok(objects.body.items.some(item => item.key === key));
    const otherObjects = await json(await call(DB, env, 'GET', '/api/studio/themes/fonts/objects', undefined, accountB, {}, r2Options));
    assert.equal(otherObjects.body.items.length, 0);

    const removed = await json(await call(DB, env, 'DELETE', '/api/studio/themes/fonts/my-typeface?purge=true', undefined, accountA, {}, r2Options));
    assert.equal(removed.status, 200);
    assert.equal(removed.body.objectsRetained, false);
    assert.ok(!themeStore.has(key));
    assert.ok(r2Options.calls.some(call => call.method === 'PUT'));
    assert.ok(r2Options.calls.some(call => call.method === 'DELETE'));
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

test('R2 writes require OAuth item-write scope and enforce bucket ownership', async () => {
  const { DB, env, themeStore, r2Options } = fixture();
  try {
    const noWriteScope = {
      ...r2Options,
      resolveCredential: async ({ explicitAccountId }) => ({
        status: 'ready',
        bearerToken: 'test-cloudflare-oauth-token',
        accountId: explicitAccountId,
        grantedScopes: ['workers-r2-bucket-item.read'],
      }),
    };
    const form = new FormData();
    form.set('family', 'No Write Permission');
    form.set('slug', 'no-write-permission');
    form.set('file', new File([new Uint8Array([9, 8, 7])], 'no-write.woff2', { type: 'font/woff2' }));
    const denied = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/upload', form, accountA, {}, noWriteScope));
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error, 'font_storage_permission_missing');
    assert.ok(![...themeStore.keys()].some(key => key.includes('no-write-permission')));

    const otherOwnerForm = new FormData();
    otherOwnerForm.set('family', 'Other Owner Font');
    otherOwnerForm.set('slug', 'other-owner-font');
    otherOwnerForm.set('bucket_id', 'r2_user_fonts');
    otherOwnerForm.set('file', new File([new Uint8Array([1, 1, 1])], 'other-owner.woff2', { type: 'font/woff2' }));
    const ownerDenied = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/upload', otherOwnerForm, accountB, {}, r2Options));
    assert.equal(ownerDenied.status, 403);
    assert.equal(ownerDenied.body.error, 'font_bucket_not_owned');
  } finally { DB.close(); }
});

test('custom R2 uploads use the selected account-owned Cloudflare OAuth account', async () => {
  const { DB, env, userFonts, r2Options } = fixture();
  try {
    const form = new FormData();
    form.set('family', 'Bucket Typeface');
    form.set('slug', 'bucket-typeface');
    form.set('bucket_id', 'r2_user_fonts');
    form.set('category', 'sans-serif');
    form.set('weight', '500');
    form.set('style', 'normal');
    form.set('file', new File([new Uint8Array([2, 4, 6])], 'bucket-typeface.woff2', { type: 'font/woff2' }));

    const uploaded = await json(await call(DB, env, 'POST', '/api/studio/themes/fonts/upload', form, accountA, {}, r2Options));
    assert.equal(uploaded.status, 201);
    assert.equal(DB.sqlite.prepare('SELECT bucket_id FROM fonts WHERE slug=? AND account_id=?').get('bucket-typeface', accountA).bucket_id, 'r2_user_fonts');
    const key = [...userFonts.keys()].find(value => value.startsWith('fonts/uploads/' + accountA + '/bucket-typeface/'));
    assert.ok(key);

    const file = await call(DB, env, 'GET', '/api/studio/themes/fonts/bucket-typeface/files/0', undefined, accountA, {}, r2Options);
    assert.equal(file.status, 200);
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [2, 4, 6]);

    const removed = await json(await call(DB, env, 'DELETE', '/api/studio/themes/fonts/bucket-typeface?purge=true', undefined, accountA, {}, r2Options));
    assert.equal(removed.status, 200);
    assert.ok(!userFonts.has(key));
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
    assert.ok((await css.text()).includes('https://cdn.inneranimalmedia.com/fonts/inter/latin-wght-normal.abc123.woff2'));
  } finally { DB.close(); }
});

test('Local Studio routes font catalog through OAuth APIs without a theme-store Worker binding', () => {
  const themeRouter = readFileSync(new URL('./studio-themes.js', import.meta.url), 'utf8');
  const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const api = readFileSync(new URL('./font-catalog-api.js', import.meta.url), 'utf8');
  assert.match(themeRouter, /handleFontCatalogRequest/);
  assert.match(themeRouter, /\/api\/studio\/themes\/fonts/);
  assert.doesNotMatch(config, /"binding": "THEME_STORE"/);
  assert.match(api, /resolveCloudflareCredential/);
  assert.match(api, /listCloudflareR2Objects/);
  assert.match(api, /uploadCloudflareR2Object/);
  assert.match(api, /deleteCloudflareR2Object/);
  assert.match(api, /cacheControl: 'public, max-age=31536000, immutable'/);
  assert.match(api, /Number\(row\?\.cors_enabled\) !== 1/);
});
