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
    'page_template', 'page', 'document_template', 'code_template', 'design_template',
    'design_system_template', 'whiteboard_template', 'source_html_template', 'spreadsheet_template',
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
  assert.equal((await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog', { method: 'POST' }), env)).status, 403);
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
    status: 'active', resource_kind: 'slide_template', payload_r2_key: 'studio-templates/deck/cover.json',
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
    resolveAccessToken: async (accountId, input) => {
      assert.equal(accountId, 'account_viewer');
      assert.equal(input.connectionId, account);
      return {bearerToken:'test-token', accountId:account, connectionId:account, grantedScopes:['workers-r2-bucket-item.read']};
    },
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/'+account+'/r2/buckets/creative-assets/objects/studio-templates/deck/cover.json');
      assert.equal(init.headers.authorization, 'Bearer test-token');
      return new Response('{"type":"slides","data":{"slides":[]}}');
    },
  };
  const request = new Request('https://studio.test/api/work/cad/catalog/cover/payload');
  const context = { accountId: 'account_viewer' };
  const response = await handleWorkCadCatalogRequest(request, env, 'viewer', context, options);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).type, 'slides');
  row.payload_ownership = 'user'; row.payload_owner = 'someone_else';
  assert.equal((await handleWorkCadCatalogRequest(request, env, 'viewer', context, options)).status, 404);
  row.payload_ownership = 'platform'; row.payload_owner = 'platform';
  const denied = await handleWorkCadCatalogRequest(request, env, 'viewer', context, {...options,
    resolveAccessToken: async () => ({bearerToken:'test-token', accountId:account, connectionId:account, grantedScopes:[]}),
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
      status: 'active', resource_kind: 'page_template',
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
    resolveAccessToken: async (requestedAccountId, accessOptions) => {
      assert.equal(requestedAccountId, owner);
      assert.equal(accessOptions.connectionId, accountId);
      return { bearerToken: 'oauth-test-token', accountId, connectionId: accountId, grantedScopes: ['workers-r2-bucket-item.read'] };
    },
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      authorization = init.headers.authorization;
      return new Response('{"type":"page","data":{"title":"To-do List","blocks":[]}}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  const response = await handleWorkCadCatalogRequest(new Request('https://x/api/work/cad/catalog/tpl_page_todo/payload'), env, owner, { accountId: owner }, options);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /To-do List/);
  assert.equal(authorization, 'Bearer oauth-test-token');
  assert.equal(requestedUrl, 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/r2/buckets/theme-store/objects/templates/creative/design-canvas/pages/to-do-list/v1/page.json');
});

test('Brand Development templates use the same OAuth R2 reader and verify the studio_templates hash', async () => {
  const accountId = 'b'.repeat(32);
  const owner = 'platform_template_owner';
  const key = 'templates/creative/design-canvas/documents/brand-development/vision-statement/v1/document.json';
  const bytes = new TextEncoder().encode(JSON.stringify({ type: 'document', data: { blocks: [] } }));
  const hash = createHash('sha256').update(bytes).digest('hex');
  let row = {
    id: 'tpl_bd_vision_statement_v1', status: 'active', resource_kind: 'document_template',
    pack_slug: 'brand-development', payload_r2_key: key, payload_bucket_id: 'r2_platform_theme_store',
    payload_bucket_name: 'theme-store', payload_access_mode: 'oauth_api',
    payload_connection_user_id: owner, payload_account: accountId,
    payload_ownership: 'platform', payload_owner: 'platform', payload_sha256: hash, version: 1,
  };
  let storageReads = 0;
  const env = {
    DB: { prepare: sql => ({ bind: () => ({ first: async () => {
      if (sql.includes('auth_users')) return { is_superadmin: 1 };
      return row;
    } }) }) },
    PLATFORM_TEMPLATE_PAYLOADS: { get: () => { throw Error('Template payloads must use Cloudflare OAuth R2'); } },
  };
  const options = {
    resolveAccessToken: async (requestedAccountId, accessOptions) => {
      assert.equal(requestedAccountId, owner);
      assert.equal(accessOptions.connectionId, accountId);
      return { status: 'ready', bearerToken: 'theme-store-oauth', accountId, connectionId: accountId, grantedScopes: ['workers-r2-bucket-item.read'] };
    },
    fetchImpl: async (url, init) => {
      storageReads++;
      assert.match(String(url), /r2\/buckets\/theme-store\/objects\/templates\/creative\/design-canvas\/documents\/brand-development/);
      assert.equal(init.headers.authorization, 'Bearer theme-store-oauth');
      return new Response(bytes, { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  const request = () => new Request('https://studio.example/api/work/cad/catalog/tpl_bd_vision_statement_v1/payload');
  const response = await handleWorkCadCatalogRequest(request(), env, owner, { accountId: owner }, options);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { type: 'document', data: { blocks: [] } });
  assert.equal(response.headers.get('etag'), '"' + hash + '"');
  assert.equal(storageReads, 1);

  row = { ...row, payload_sha256: '0'.repeat(64) };
  const invalid = await handleWorkCadCatalogRequest(request(), env, owner, { accountId: owner }, options);
  assert.equal(invalid.status, 502);
  assert.equal((await invalid.json()).error, 'template_payload_invalid');
  assert.equal(storageReads, 2);
});

test('template creation and revisions write verified versioned payloads through the account Cloudflare plugin grant', async () => {
  const actorId = 'au_template_owner';
  const accountId = actorId;
  const cloudflareAccountId = 'c'.repeat(32);
  const bucket = {
    id: 'r2_platform_theme_store', bucket_name: 'theme-store', access_mode: 'oauth_api',
    ownership_type: 'platform', owner_id: 'platform', connection_user_id: actorId,
    connection_account_identifier: cloudflareAccountId,
  };
  let row = null;
  const uploadedKeys = [];
  const env = {
    DB: {
      prepare(sql) {
        const first = async () => {
          if (sql.includes('auth_users')) return { is_superadmin: 1 };
          if (sql.includes('r2_storage_routes')) return bucket;
          if (sql.includes('FROM studio_templates')) return row;
          return null;
        };
        const run = async (...values) => {
          if (sql.includes('INSERT INTO studio_templates')) {
            row = {
              id: values[0], app_id: 'design-canvas', resource_kind: values[1], pack_slug: values[2],
              pack_title: values[3], category: values[4], title: values[5], description: values[6],
              use_case: values[7], tags_json: values[8], specs_json: values[9],
              payload_bucket_id: values[10], payload_r2_key: values[11], payload_sha256: values[12],
              payload_schema_uri: values[13], renderer_key: values[14], compatible_apps_json: values[15],
              source_refs_json: '[]', version: 1, status: 'active', sort_order: values[16],
              payload_bucket_name: bucket.bucket_name, payload_access_mode: bucket.access_mode,
              payload_connection_user_id: actorId, payload_account: cloudflareAccountId,
              payload_ownership: 'platform', payload_owner: 'platform', payload_binding_name: null,
            };
            return { meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE studio_templates SET payload_r2_key')) {
            row = { ...row, payload_r2_key: values[0], payload_sha256: values[1], version: values[2] };
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        };
        return { first, bind: (...values) => ({ first, run: () => run(...values) }) };
      },
    },
  };
  const options = {
    resolveAccessToken: async (requestedAccountId, accessOptions) => {
      assert.equal(requestedAccountId, accountId);
      assert.equal(accessOptions.connectionId, cloudflareAccountId);
      return {
        bearerToken: 'plugin-oauth-token', accountId: cloudflareAccountId,
        connectionId: cloudflareAccountId,
        grantedScopes: ['workers-r2-bucket-item.read', 'workers-r2-bucket-item.write'],
      };
    },
    uploadObject: async (_client, bucketName, key, bytes, metadata) => {
      assert.equal(bucketName, 'theme-store');
      assert.equal(metadata.contentType, 'application/json');
      uploadedKeys.push(key);
      assert.ok(bytes.byteLength > 0);
    },
    fetchImpl: async (_url, init) => {
      assert.equal(init.headers.authorization, 'Bearer plugin-oauth-token');
      const latestBytes = new TextEncoder().encode(JSON.stringify(currentPayload));
      return new Response(latestBytes, { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  let currentPayload = { type: 'design', data: { artboards: [{ id: 'board_1', name: 'Cover', objects: [] }] } };
  const create = await handleWorkCadCatalogRequest(new Request('https://studio.test/api/work/cad/catalog', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'design_template', title: 'Brand Cover', packTitle: 'Brand Development', payload: currentPayload }),
  }), env, actorId, { accountId }, options);
  assert.equal(create.status, 201);
  const created = await create.json();
  assert.equal(created.item.kind, 'design_template');
  assert.equal(created.item.canEdit, true);
  assert.equal(created.item.version, 1);
  assert.match(created.item.payloadUrl, /\/payload$/);
  assert.match(uploadedKeys[0], /\/v1\/design.json$/);

  const oldHash = created.item.payloadHash;
  currentPayload = { type: 'design', data: { artboards: [{ id: 'board_1', name: 'Updated cover', objects: [] }] } };
  const update = await handleWorkCadCatalogRequest(new Request('https://studio.test/api/work/cad/catalog/' + created.item.id + '/payload', {
    method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': '"' + oldHash + '"' },
    body: JSON.stringify({ payload: currentPayload }),
  }), env, actorId, { accountId }, options);
  assert.equal(update.status, 200);
  const revised = await update.json();
  assert.equal(revised.item.version, 2);
  assert.notEqual(revised.item.payloadHash, oldHash);
  assert.match(uploadedKeys[1], /\/v2\/design.json$/);
  assert.equal(row.payload_r2_key, uploadedKeys[1]);

  const conflict = await handleWorkCadCatalogRequest(new Request('https://studio.test/api/work/cad/catalog/' + created.item.id + '/payload', {
    method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': '"' + oldHash + '"' },
    body: JSON.stringify({ payload: currentPayload }),
  }), env, actorId, { accountId }, options);
  assert.equal(conflict.status, 409);
});
