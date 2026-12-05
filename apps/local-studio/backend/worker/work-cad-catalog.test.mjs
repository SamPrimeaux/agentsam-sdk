import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { toCatalogItem, payloadSlug, isWorkCadCatalogRequest, handleWorkCadCatalogRequest } from './work-cad-catalog.js';

test('tab comes from specs.tab, else a structural rule, and no kind is dropped', () => {
  const base = { id: 'a', app_id: 'shared', category: 'seating', title: 'Sofa', specs_json: '{"w":84}' };
  assert.equal(toCatalogItem({ ...base, resource_kind: 'cad_stock_object' }).tab, 'objects');
  assert.equal(toCatalogItem({ ...base, resource_kind: 'cad_project_template' }).tab, 'templates');
  assert.equal(toCatalogItem({ ...base, resource_kind: 'scene_composition' }).tab, 'scenes');
  assert.equal(toCatalogItem({ ...base, resource_kind: 'bim_starter' }).tab, 'scenes');
  assert.equal(toCatalogItem({ ...base, resource_kind: 'moviemode_clip' }).tab, 'objects');
  assert.equal(toCatalogItem({ ...base, resource_kind: 'moviemode_clip', specs_json: '{"tab":"scenes"}' }).tab, 'scenes');
  assert.deepEqual(toCatalogItem({ ...base, resource_kind: 'x', compatible_apps_json: '["*","a"]' }).compatibleApps, ['*', 'a']);
  const business = toCatalogItem({ ...base, resource_kind: 'document_template', pack_slug: 'saas-founder-starter-kit', pack_title: 'SaaS Founder Starter Kit', use_case: 'Create a concise brief.', version: '3' });
  assert.equal(business.packSlug, 'saas-founder-starter-kit');
  assert.equal(business.version, 3);
  assert.equal(business.useCase, 'Create a concise brief.');
  assert.equal(business.updatedAt, null);
});

test('Page, Document, Spreadsheet, Slides, Image and Automation templates all use the template catalog tab', () => {
  for (const kind of [
    'page_template', 'page', 'document_template', 'code_template', 'spreadsheet_template',
    'sheet_template', 'presentation_template', 'slide_template',
    'image_generation_template', 'image_template', 'automation_template',
  ]) {
    const item = toCatalogItem({
      id: 'tpl_example', app_id: 'design-canvas', resource_kind: kind,
      category: 'creative', title: 'Example', payload_bucket_id: 'r2_platform_theme_store',
      payload_r2_key: 'templates/example.json', specs_json: '{}',
    });
    assert.equal(item.tab, 'templates', kind);
  }
});

test('payload slug and preview url come from the row', () => {
  assert.equal(payloadSlug('studio-templates/cad-creator/platform/modern_villa/v1/project.json'), 'modern_villa');
  const item = toCatalogItem({ id: 'tpl_x', app_id: 'samsketch', resource_kind: 'source_part', category: 'p', title: 'T', preview_bucket_id: 'r2_cad', preview_r2_key: 'k.webp', specs_json: 'not json' });
  assert.equal(item.previewUrl, '/api/work/cad/catalog/tpl_x/preview');
  assert.equal(item.sortOrder, 0);
  assert.deepEqual(item.specs, {});
  const bim = toCatalogItem({ id: 'tpl_bim_example', app_id: 'shared', resource_kind: 'bim_starter', category: 'bim', title: 'Example', payload_bucket_id: 'r2_cad', payload_r2_key: 'library/bim-starters/example/manifest.json', specs_json: '{"tab":"scenes"}' });
  assert.equal(bim.ref, null);
  assert.equal(bim.payloadUrl, '/api/work/cad/catalog/tpl_bim_example/payload');
  const model = toCatalogItem({ id: 'model_x', app_id: 'cad-creator', resource_kind: 'model_3d', category: 'nature', title: 'Oak', payload_bucket_id: 'r2_cad', payload_r2_key: 'models/oak.glb', specs_json: '{}' });
  assert.equal(model.assetUrl, '/api/work/cad/catalog/model_x/asset');
});

test('route matching and list handler', async () => {
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog'));
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog/tpl_cad_stock_desk/preview'));
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog/tpl_bim_example/payload'));
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog/model_x/asset'));
  assert.ok(!isWorkCadCatalogRequest('/api/work/cad/catalog/../x'));
  let sql = '', binds = [];
  const env = { DB: { prepare: (q) => ({ bind: (...b) => { sql = q; binds = b; return ({ all: async () => ({ results: [{ id: 'i', app_id: 'cad-creator', resource_kind: 'cad_stock_object', category: 'office', title: 'Desk', specs_json: '{}' }] }) , first: async () => null }); } }) } };
  const res = await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog'), env);
  const body = await res.json();
  assert.equal(body.schema, 'agentsam.cad.quick-add-catalog.v2');
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].tab, 'objects');
  assert.ok(!/app_id IN/.test(sql));
  assert.deepEqual(binds, []);
  await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog?app=samsketch&kind=source_part'), env);
  assert.deepEqual(binds, ['source_part', 'samsketch', 'samsketch']);
  assert.equal((await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog?app=a%20b'), env)).status, 400);
  assert.equal((await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog', { method: 'POST' }), env)).status, 405);
});


test('BIM source manifest resolves through the registered R2 bucket and is never a hardcoded runtime preset', async () => {
  const manifest = '{"schema":"agentsam.cad.bim-starter.v1","id":"example"}';
  let queried = '', objectKey = '', record = 'library/bim-starters/example/manifest.json';
  const env = {
    DB: { prepare: (sql) => ({ bind: () => ({ first: async () => {
      queried = sql;
      return { resource_kind: 'bim_starter', payload_r2_key: record, payload_binding_name: 'CAD_PROJECT_ASSETS' };
    } }) }) },
    CAD_PROJECT_ASSETS: { get: async (key) => {
      objectKey = key;
      return key ? { body: new TextEncoder().encode(manifest), httpMetadata: {} } : null;
    } },
  };
  const url = 'https://x/api/work/cad/catalog/tpl_bim_example/payload';
  const res = await handleWorkCadCatalogRequest(new Request(url), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), manifest);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('cache-control'), /private/);
  assert.match(queried, /payload_bucket_id/);
  assert.equal(objectKey, record);
  record = null;
  const missing = await handleWorkCadCatalogRequest(new Request(url), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'payload_not_found');
});


test('3D asset endpoint streams only model_3d payloads with the correct GLB media type', async () => {
  let requestedKey = '';
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({
      resource_kind: 'model_3d', payload_r2_key: 'studio-templates/cad-creator/models/oak/v1/model.glb',
      payload_binding_name: 'CAD_PROJECT_ASSETS',
    }) }) }) },
    CAD_PROJECT_ASSETS: { get: async (key) => { requestedKey = key; return { body: new Uint8Array([1, 2, 3]), httpMetadata: {} }; } },
  };
  const response = await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog/model_oak/asset'), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(response.headers.get('content-disposition'), 'inline');
  assert.equal(requestedKey, 'studio-templates/cad-creator/models/oak/v1/model.glb');
  assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())), [1, 2, 3]);
});

test('asset endpoint rejects non-model catalog records', async () => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ resource_kind: 'cad_project_template', payload_r2_key: 'project.json', payload_binding_name: 'CAD_PROJECT_ASSETS' }) }) }) } };
  const response = await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog/template_x/asset'), env);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, 'asset_not_available');
});


test('OAuth catalog payloads honor recorded access mode and never use an ambient Worker binding', async () => {
  const account = 'a'.repeat(32);
  const row = {
    resource_kind: 'slide_template', payload_r2_key: 'studio-templates/deck/cover.json',
    payload_access_mode: 'oauth_api', payload_bucket_name: 'creative-assets',
    payload_connection_user_id: 'platform_connector_owner', payload_account: account,
    payload_ownership: 'platform', payload_owner: 'platform',
    payload_binding_name: 'AMBIENT_BINDING',
  };
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => row }) }) },
    AMBIENT_BINDING: { get() { throw Error('OAuth must not fall back to a binding'); } },
  };
  const options = {
    listConnections: async (_env, owner) => {
      assert.equal(owner, 'platform_connector_owner');
      return [{status:'connected', cloudflareAccountId:account}];
    },
    resolveCredential: async (input) => {
      assert.equal(input.ownerId, 'platform_connector_owner');
      assert.equal(input.authMode, 'oauth');
      return {status:'ready', bearerToken:'test-token', accountId:account, grantedScopes:['workers-r2-bucket-item.read']};
    },
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/'+account+'/r2/buckets/creative-assets/objects/studio-templates/deck/cover.json');
      assert.equal(init.headers.authorization, 'Bearer test-token');
      return new Response('{"type":"slides","data":{"slides":[]}}');
    },
  };
  const request = new Request('https://studio.test/api/work/cad/catalog/cover/payload');
  const response = await handleWorkCadCatalogRequest(request, env, 'viewer', options);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).type, 'slides');
  row.payload_ownership = 'user'; row.payload_owner = 'someone_else';
  assert.equal((await handleWorkCadCatalogRequest(request, env, 'viewer', options)).status, 404);
  row.payload_ownership = 'platform'; row.payload_owner = 'platform';
  const denied = await handleWorkCadCatalogRequest(request, env, 'viewer', {...options,
    resolveCredential: async () => ({status:'ready', bearerToken:'test-token', accountId:account, grantedScopes:[]}),
    fetchImpl: async () => { throw Error('missing scope must prevent provider request'); },
  });
  assert.equal(denied.status, 403);
  assert.equal((await handleWorkCadCatalogRequest(request, env)).status, 401);
});

test('creative template payloads in theme-store use the connected Cloudflare OAuth R2 reader', async () => {
  const accountId = 'a'.repeat(32);
  const owner = 'owner_platform_templates';
  let requestedUrl = '', authorization = '';
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({
      resource_kind: 'page_template',
      payload_r2_key: 'templates/creative/design-canvas/pages/to-do-list/v1/page.json',
      payload_binding_name: null,
      payload_bucket_name: 'theme-store',
      payload_access_mode: 'oauth_api',
      payload_connection_user_id: owner,
      payload_account: accountId,
      payload_ownership: 'platform',
      payload_owner: 'platform',
    }) }) }) },
  };
  const options = {
    listConnections: async (_env, requestedOwner) => {
      assert.equal(requestedOwner, owner);
      return [{ status: 'connected', cloudflareAccountId: accountId }];
    },
    resolveCredential: async ({ ownerId, explicitAccountId }) => {
      assert.equal(ownerId, owner);
      assert.equal(explicitAccountId, accountId);
      return { status: 'ready', bearerToken: 'oauth-test-token', accountId, grantedScopes: ['workers-r2-bucket-item.read'] };
    },
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      authorization = init.headers.authorization;
      return new Response('{"type":"page","data":{"title":"To-do List","blocks":[]}}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  const response = await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog/tpl_page_todo/payload'), env, owner, options);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /To-do List/);
  assert.equal(authorization, 'Bearer oauth-test-token');
  assert.equal(requestedUrl, 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/r2/buckets/theme-store/objects/templates/creative/design-canvas/pages/to-do-list/v1/page.json');
});

test('Brand Development uses the registered OAuth connection and verifies catalog integrity', async () => {
  const key = 'templates/creative/design-canvas/documents/brand-development/vision-statement/v1/document.json';
  const bytes = new TextEncoder().encode(JSON.stringify({ blocks: [] }));
  const accountId = 'b'.repeat(32);
  const connectionOwner = 'owner_platform_templates';
  let body = bytes;
  const valid = {
    resource_kind: 'document_template', pack_slug: 'brand-development', payload_r2_key: key,
    payload_bucket_id: 'r2_platform_theme_store', payload_bucket_name: 'theme-store',
    payload_ownership: 'platform', payload_owner: 'platform', payload_access_mode: 'oauth_api',
    payload_connection_user_id: connectionOwner, payload_account: accountId,
    payload_sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  let row = valid;
  let storageReads = 0;
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => row }) }) } };
  const options = {
    listConnections: async (_env, owner) => {
      assert.equal(owner, connectionOwner);
      return [{ status: 'connected', cloudflareAccountId: accountId }];
    },
    resolveCredential: async ({ ownerId, explicitAccountId }) => {
      assert.equal(ownerId, connectionOwner);
      assert.equal(explicitAccountId, accountId);
      return { status: 'ready', bearerToken: 'oauth-test-token', accountId, grantedScopes: ['workers-r2-bucket-item.read'] };
    },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/r2/buckets/theme-store/objects/' + key);
      assert.equal(init.headers.authorization, 'Bearer oauth-test-token');
      storageReads++;
      return new Response(body);
    },
  };
  const request = () => new Request('https://studio.example/api/work/cad/catalog/tpl_bd_vision_statement_v1/payload');
  const run = (opts = options, owner = 'actor_a') => handleWorkCadCatalogRequest(request(), env, owner, opts);
  const correctlyServed = await run();
  assert.equal(correctlyServed.status, 200);
  assert.deepEqual(await correctlyServed.json(), { blocks: [] });
  assert.equal((await run(options, '')).status, 401);
  const denied = await run({ ...options, listConnections: async () => [] });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'cloudflare_connection_not_authorized');
  for (const patch of [{ payload_ownership: 'account' }, { payload_r2_key: 'fonts/private.json' }, { payload_access_mode: 'binding' }]) {
    row = { ...valid, ...patch };
    assert.equal((await run()).status, 404);
  }
  assert.equal(storageReads, 1);
  row = { ...valid, payload_sha256: '0'.repeat(64) };
  const bad = await run();
  assert.equal(bad.status, 502);
  assert.equal((await bad.json()).error, 'template_payload_invalid');
  row = valid;
  body = new Uint8Array(512 * 1024 + 1);
  assert.equal((await run()).status, 502);
});
