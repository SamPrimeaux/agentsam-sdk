import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from './work-sqlite-d1.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { toCatalogItem, payloadSlug, isWorkCadCatalogRequest, handleWorkCadCatalogRequest } from './work-cad-catalog.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const bytesFor = value => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

function r2Object(bytes, contentType = 'application/json') {
  const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    body: new Blob([copy]).stream(),
    httpMetadata: { contentType },
    arrayBuffer: async () => copy.slice().buffer,
  };
}

function makeBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, value) { objects.set(key, new Uint8Array(value)); },
    async get(key) { const value = objects.get(key); return value ? r2Object(value) : null; },
  };
}

function makeDb({ rows = [], admin = false, installation = null, defaultRow = null } = {}) {
  const records = new Map(rows.map(row => [row.id, { ...row }]));
  const statements = [];
  const DB = {
    records,
    statements,
    prepare(sql) {
      return {
        bind(...values) {
          statements.push({ sql, values });
          return {
            first: async () => {
              if (sql.includes('FROM auth_users')) return { is_superadmin: admin ? 1 : 0 };
              if (sql.includes('FROM agentsam_plugin_installations')) return installation;
              if (sql.includes('SELECT * FROM studio_templates WHERE id = ?')) return records.get(values[0]) || null;
              if (sql.includes('FROM studio_templates') && sql.includes('app_id = ?')) return defaultRow;
              return null;
            },
            all: async () => ({ results: [...records.values()].filter(row => row.status === 'active') }),
            run: async () => {
              if (sql.startsWith('INSERT INTO studio_templates')) {
                const match = sql.match(/INSERT INTO studio_templates \(([^)]+)\)/);
                const columns = match[1].split(',').map(value => value.trim());
                const row = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
                records.set(row.id, row);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith('UPDATE studio_templates SET payload_r2_key')) {
                const id = values[values.length - 3];
                const row = records.get(id);
                if (row) {
                  row.payload_r2_key = values[0];
                  row.payload_sha256 = values[1];
                  row.version = values[2];
                  if (sql.includes('title = ?')) row.title = values[3];
                }
                return { meta: { changes: row ? 1 : 0 } };
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  return DB;
}

function templateRow(overrides = {}) {
  return {
    id: 'tpl_example', status: 'active', app_id: 'design-canvas', resource_kind: 'document_template',
    category: 'documents', pack_slug: 'starter', pack_title: 'Starter', title: 'Example', description: 'Example template',
    tags_json: '["document"]', specs_json: '{}', compatible_apps_json: '["design-canvas"]',
    payload_storage_provider: 'cloudflare_r2', payload_storage_account_id: 'a'.repeat(32),
    payload_storage_bucket: 'theme-store', payload_storage_access_mode: 'plugin_oauth',
    payload_storage_binding_name: null, payload_storage_installation_id: 'pinst_cloudflare',
    payload_r2_key: 'templates/creative/design-canvas/documents/example/v1/document.json',
    payload_sha256: hash('{"type":"document","data":{"blocks":[]}}'), payload_schema_uri: null,
    preview_storage_provider: 'cloudflare_r2', preview_storage_account_id: 'a'.repeat(32),
    preview_storage_bucket: 'theme-store', preview_storage_access_mode: 'plugin_oauth',
    preview_storage_binding_name: null, preview_storage_installation_id: 'pinst_cloudflare',
    preview_r2_key: 'templates/creative/design-canvas/documents/example/v1/cover.webp',
    owner_account_id: null, created_by_user_id: null, source_template_id: null,
    renderer_key: 'design-canvas.document', version: 1, sort_order: 1,
    ...overrides,
  };
}

const installation = {
  account_id: 'au_platform_owner', enabled: 1, setup_status: 'connected',
  plugin_key: 'cloudflare', provider_key: 'cloudflare',
};

 test('catalog items derive payload and preview URLs from studio_templates storage columns', () => {
  const row = templateRow();
  const item = toCatalogItem(row, 'account_a', false, 'owner');
  assert.equal(item.tab, 'templates');
  assert.equal(item.payloadUrl, '/api/work/cad/catalog/tpl_example/payload');
  assert.equal(item.previewUrl, '/api/work/cad/catalog/tpl_example/preview');
  assert.equal(item.canMakeCopy, true);
  assert.equal(item.canEdit, false);
  assert.equal(item.ownedByAccount, false);
  const own = toCatalogItem({ ...row, owner_account_id: 'account_a' }, 'account_a', false, 'owner');
  assert.equal(own.canEdit, true);
  assert.equal(own.canMakeCopy, false);
  assert.equal(own.ownedByAccount, true);
  const adminGlobal = toCatalogItem(row, 'account_a', true, 'owner');
  assert.equal(adminGlobal.canEdit, false, 'global design templates are copied, not edited in place');
  assert.equal(adminGlobal.canMakeCopy, true);
  const sourceHtml = toCatalogItem({ ...row, resource_kind: 'source_html_template' }, 'account_a', true, 'owner');
  assert.equal(sourceHtml.canEdit, true, 'source HTML remains editable through Source Library');
  assert.equal(sourceHtml.canMakeCopy, false);
  assert.equal(payloadSlug('studio-templates/cad-creator/platform/modern_villa/v1/project.json'), 'modern_villa');
});

test('catalog list is account scoped and no longer joins bucket or storage-route registries', async () => {
  const row = templateRow();
  const DB = makeDb({ rows: [row] });
  const response = await handleWorkCadCatalogRequest(
    new Request('https://studio.test/api/work/cad/catalog?app=design-canvas'),
    { DB }, 'actor_a', { accountId: 'account_a', accountRole: 'owner' },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].canMakeCopy, true);
  const query = DB.statements.find(item => item.sql.includes('SELECT s.* FROM studio_templates'));
  assert.ok(query);
  assert.match(query.sql, /owner_account_id IS NULL OR s\.owner_account_id = \?/);
  assert.doesNotMatch(query.sql, /r2_buckets|r2_storage_routes/);
  assert.deepEqual(query.values, ['account_a', 'design-canvas', 'design-canvas']);
});

test('OAuth payload reads resolve credentials through the exact plugin installation stored on the template', async () => {
  const payload = { type: 'document', data: { title: 'Loaded from R2', blocks: [] } };
  const bytes = bytesFor(payload);
  const row = templateRow({ payload_sha256: hash(bytes) });
  const DB = makeDb({ rows: [row], installation });
  let resolvedOwner = '', resolvedConnection = '', resolvedInstallation = '', requestedUrl = '', authorization = '';
  const options = {
    resolveAccessToken: async (ownerId, args) => {
      resolvedOwner = ownerId;
      resolvedConnection = args.connectionId;
      resolvedInstallation = args.installationId;
      return { bearerToken: 'oauth-test-token', accountId: row.payload_storage_account_id,
        connectionId: row.payload_storage_account_id, grantedScopes: ['workers-r2-bucket-item.read'] };
    },
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      authorization = init.headers.authorization;
      return new Response(bytes, { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  const response = await handleWorkCadCatalogRequest(
    new Request('https://studio.test/api/work/cad/catalog/tpl_example/payload'),
    { DB }, 'actor_a', { accountId: 'requesting_account', accountRole: 'owner' }, options,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), payload);
  assert.equal(resolvedOwner, 'au_platform_owner');
  assert.equal(resolvedConnection, row.payload_storage_account_id);
  assert.equal(resolvedInstallation, row.payload_storage_installation_id);
  assert.equal(authorization, 'Bearer oauth-test-token');
  assert.equal(requestedUrl, 'https://api.cloudflare.com/client/v4/accounts/' + row.payload_storage_account_id +
    '/r2/buckets/theme-store/objects/' + row.payload_r2_key.split('/').map(encodeURIComponent).join('/'));
  assert.ok(DB.statements.every(item => !/r2_buckets|r2_storage_routes/.test(item.sql)));
});

test('worker-binding payload reads use the binding declared on the template row', async () => {
  const manifest = '{"schema":"agentsam.cad.bim-starter.v1","id":"example"}';
  const row = templateRow({
    id: 'tpl_bim_example', app_id: 'cad-creator', resource_kind: 'bim_starter',
    payload_storage_access_mode: 'worker_binding', payload_storage_account_id: null,
    payload_storage_bucket: 'cad', payload_storage_binding_name: 'CAD_PROJECT_ASSETS',
    payload_storage_installation_id: null, payload_r2_key: 'library/bim-starters/example/manifest.json',
    payload_sha256: null, preview_r2_key: null,
  });
  const DB = makeDb({ rows: [row] });
  const bucket = makeBucket();
  bucket.objects.set(row.payload_r2_key, bytesFor(manifest));
  const response = await handleWorkCadCatalogRequest(
    new Request('https://studio.test/api/work/cad/catalog/tpl_bim_example/payload'),
    { DB, CAD_PROJECT_ASSETS: bucket }, 'actor_a', { accountId: 'account_a', accountRole: 'owner' },
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), manifest);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.ok(DB.statements.every(item => !/r2_buckets|r2_storage_routes/.test(item.sql)));
});

test('3D asset endpoint streams only model_3d payloads', async () => {
  const key = 'models/oak.glb';
  const row = templateRow({ id: 'model_oak', resource_kind: 'model_3d', payload_r2_key: key, payload_sha256: null,
    payload_storage_access_mode: 'worker_binding', payload_storage_bucket: 'cad',
    payload_storage_binding_name: 'CAD_PROJECT_ASSETS', payload_storage_installation_id: null,
    preview_r2_key: null });
  const bucket = makeBucket();
  bucket.objects.set(key, new Uint8Array([1, 2, 3]));
  const response = await handleWorkCadCatalogRequest(
    new Request('https://studio.test/api/work/cad/catalog/model_oak/asset'),
    { DB: makeDb({ rows: [row] }), CAD_PROJECT_ASSETS: bucket }, 'actor_a', { accountId: 'account_a', accountRole: 'owner' },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'model/gltf-binary');
  assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())), [1, 2, 3]);
});

test('template copy creates an account-owned version in the same catalog and revision saves are durable', async () => {
  const source = templateRow({
    id: 'tpl_global_document',
    payload_storage_access_mode: 'worker_binding', payload_storage_account_id: null,
    payload_storage_bucket: 'theme-store', payload_storage_binding_name: 'TEMPLATE_BINDING', payload_storage_installation_id: null,
    preview_storage_access_mode: 'worker_binding', preview_storage_account_id: null,
    preview_storage_bucket: 'theme-store', preview_storage_binding_name: 'TEMPLATE_BINDING', preview_storage_installation_id: null,
  });
  const DB = makeDb({ rows: [source], admin: false });
  const bucket = makeBucket();
  const payload = { type: 'document', data: { title: 'My own document', blocks: [] } };
  const create = await handleWorkCadCatalogRequest(new Request('https://studio.test/api/work/cad/catalog', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sourceTemplateId: source.id, app: 'design-canvas', kind: source.resource_kind,
      title: 'My own document', packTitle: 'My templates', payload,
    }),
  }), { DB, TEMPLATE_BINDING: bucket }, 'actor_a', { accountId: 'account_a', accountRole: 'owner' });
  assert.equal(create.status, 201);
  const created = await create.json();
  assert.equal(created.item.ownedByAccount, true);
  assert.equal(created.item.canEdit, true);
  assert.equal(created.item.canMakeCopy, false);
  assert.equal(created.item.sourceTemplateId, source.id);
  assert.match(created.item.payloadUrl, /\/payload$/);
  const stored = DB.records.get(created.item.id);
  assert.equal(stored.owner_account_id, 'account_a');
  assert.equal(stored.created_by_user_id, 'actor_a');
  assert.equal(stored.source_template_id, source.id);
  assert.equal(stored.payload_storage_bucket, 'theme-store');
  assert.match(stored.payload_r2_key, /templates\/accounts\/account_a\//);
  assert.ok(bucket.objects.has(stored.payload_r2_key));

  const revisedPayload = { type: 'document', data: { title: 'Revised', blocks: [{ id: 'b1', text: 'Saved' }] } };
  const oldHash = created.item.payloadHash;
  const update = await handleWorkCadCatalogRequest(new Request('https://studio.test/api/work/cad/catalog/' + created.item.id + '/payload', {
    method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': '"' + oldHash + '"' },
    body: JSON.stringify({ payload: revisedPayload, title: 'My revised document' }),
  }), { DB, TEMPLATE_BINDING: bucket }, 'actor_a', { accountId: 'account_a', accountRole: 'owner' });
  assert.equal(update.status, 200);
  const updated = await update.json();
  assert.equal(updated.item.version, 2);
  assert.notEqual(updated.item.payloadHash, oldHash);
  assert.equal(DB.records.get(created.item.id).title, 'My revised document');
  assert.match(DB.records.get(created.item.id).payload_r2_key, /\/v2\/document\.json$/);
  assert.ok(bucket.objects.has(DB.records.get(created.item.id).payload_r2_key));

  const conflict = await handleWorkCadCatalogRequest(new Request('https://studio.test/api/work/cad/catalog/' + created.item.id + '/payload', {
    method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': '"' + oldHash + '"' },
    body: JSON.stringify({ payload: revisedPayload }),
  }), { DB, TEMPLATE_BINDING: bucket }, 'actor_a', { accountId: 'account_a', accountRole: 'owner' });
  assert.equal(conflict.status, 409);
});

test('Save as Template inherits the storage target from a canonical studio_templates row', async () => {
  const defaultRow = templateRow({
    id: 'tpl_storage_source', payload_storage_access_mode: 'worker_binding',
    payload_storage_account_id: null, payload_storage_bucket: 'theme-store',
    payload_storage_binding_name: 'TEMPLATE_BINDING', payload_storage_installation_id: null,
    preview_storage_access_mode: 'worker_binding', preview_storage_account_id: null,
    preview_storage_bucket: 'theme-store', preview_storage_binding_name: 'TEMPLATE_BINDING',
    preview_storage_installation_id: null, preview_r2_key: null,
  });
  const DB = makeDb({ defaultRow });
  const bucket = makeBucket();
  const response = await handleWorkCadCatalogRequest(new Request('https://studio.test/api/work/cad/catalog', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app: 'design-canvas', kind: 'document_template', title: 'New saved template', payload: { type: 'document', data: { blocks: [] } } }),
  }), { DB, TEMPLATE_BINDING: bucket }, 'actor_a', { accountId: 'account_a', accountRole: 'owner' });
  assert.equal(response.status, 201);
  const item = (await response.json()).item;
  const row = DB.records.get(item.id);
  assert.equal(row.owner_account_id, 'account_a');
  assert.equal(row.source_template_id, null);
  assert.equal(row.payload_storage_bucket, 'theme-store');
  assert.equal(row.payload_storage_binding_name, 'TEMPLATE_BINDING');
  assert.ok(bucket.objects.has(row.payload_r2_key));
  assert.ok(DB.statements.every(statement => !/r2_buckets|r2_storage_routes/.test(statement.sql)));
});

test('account-owned templates cannot be read or changed from another account', async () => {
  const row = templateRow({ owner_account_id: 'account_a', created_by_user_id: 'actor_a' });
  const DB = makeDb({ rows: [row] });
  const response = await handleWorkCadCatalogRequest(
    new Request('https://studio.test/api/work/cad/catalog/tpl_example/payload'),
    { DB }, 'actor_b', { accountId: 'account_b', accountRole: 'owner' },
  );
  assert.equal(response.status, 404);
});

test('catalog route matching remains bounded', () => {
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog'));
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog/tpl_cad_stock_desk/preview'));
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog/tpl_bim_example/payload'));
  assert.ok(isWorkCadCatalogRequest('/api/work/cad/catalog/model_x/asset'));
  assert.ok(!isWorkCadCatalogRequest('/api/work/cad/catalog/../x'));
});


test('two accounts can use the same registered platform template and independently create, edit, read and archive their copies', async t => {
  const DB = createSqliteD1();
  t.after(() => DB.close());
  const schema = readFileSync(new URL('../../../../scripts/platform-resource-rebuild/sql/002_create_canonical_tables.sql', import.meta.url), 'utf8');
  const table = schema.match(/CREATE TABLE IF NOT EXISTS studio_templates \([\s\S]*?\n\);/)[0];
  DB.exec(table + `; CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT,is_superadmin INTEGER);
    INSERT INTO auth_users VALUES ('sam','active',1),('user124','active',0),('viewer','active',0);
    CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY,plugin_key TEXT,provider_key TEXT);
    INSERT INTO agentsam_plugins VALUES ('plg_cf','cloudflare','cloudflare');
    CREATE TABLE agentsam_plugin_installations(id TEXT PRIMARY KEY,account_id TEXT,plugin_id TEXT,enabled INTEGER,setup_status TEXT);
    INSERT INTO agentsam_plugin_installations VALUES ('pinst_cloudflare','platform_account','plg_cf',1,'connected');`);
  const original = { type: 'document', data: { title: 'Brand Strategy', blocks: [{ id: 'original', text: 'Original' }] } };
  const initial = bytesFor(original);
  const row = templateRow({ payload_sha256: hash(initial), preview_r2_key: null });
  const columns = Object.keys(row);
  await DB.prepare('INSERT INTO studio_templates (' + columns.join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')').bind(...Object.values(row)).run();
  const storage = new Map([[row.payload_r2_key, initial]]);
  const options = {
    resolveAccessToken: async (owner, args) => {
      assert.equal(owner, 'platform_account');
      assert.equal(args.installationId, 'pinst_cloudflare');
      assert.equal(args.connectionId, row.payload_storage_account_id);
      return { bearerToken: 'fixture-only', accountId: row.payload_storage_account_id, connectionId: row.payload_storage_account_id,
        grantedScopes: ['workers-r2-bucket-item.read', 'workers-r2-bucket-item.write'] };
    },
    fetchImpl: async (url) => {
      const key = new URL(url).pathname.split('/objects/')[1].split('/').map(decodeURIComponent).join('/');
      const bytes = storage.get(key);
      return bytes ? new Response(bytes) : new Response(null, { status: 404 });
    },
    uploadObject: async (_client, bucket, key, bytes) => { assert.equal(bucket, 'theme-store'); storage.set(key, bytes.slice()); },
  };
  const env = { DB };
  const call = (actor, account, method, path='', body, revision, role='owner') => handleWorkCadCatalogRequest(
    new Request('https://studio.test/api/work/cad/catalog' + path, {
      method, headers: { 'content-type':'application/json', ...(revision ? { 'if-match':revision } : {}) },
      ...(body === undefined ? {} : { body:JSON.stringify(body) }),
    }), env, actor, {accountId:account,accountRole:role}, options);
  const read = async (actor, account, path) => {
    const response = await call(actor,account,'GET',path);
    assert.equal(response.status,200); return response.json();
  };
  const copy = async (actor, account) => {
    const response = await call(actor,account,'POST','',{sourceTemplateId:row.id,kind:row.resource_kind,title:'My strategy',payload:original});
    assert.equal(response.status,201); const {item}=await response.json();
    assert.equal(item.ownerAccountId,account); assert.equal(item.canManage,true); assert.equal(item.canEdit,true); return item;
  };
  assert.deepEqual(await read('sam','account_a','/'+row.id+'/payload'),original);
  assert.deepEqual(await read('user124','account_b','/'+row.id+'/payload'),original);
  const a=await copy('sam','account_a'), b=await copy('user124','account_b');
  assert.notEqual(a.id,b.id);
  const listed=await read('user124','account_b','?app=design-canvas');
  assert.deepEqual(listed.items.map(i=>i.id).sort(),[row.id,b.id].sort());
  const viewer=await call('viewer','account_b','GET','/'+row.id,undefined,undefined,'viewer');
  assert.equal((await viewer.json()).item.canMakeCopy,false);
  assert.equal((await call('viewer','account_b','POST','',{kind:row.resource_kind,title:'Denied',payload:original},undefined,'viewer')).status,403);
  assert.equal((await call('user124','account_b','GET','/'+a.id+'/payload')).status,404);
  assert.equal((await call('user124','account_b','PATCH','/'+a.id,{title:'Denied'},a.payloadHash)).status,404);
  assert.equal((await call('user124','account_b','DELETE','/'+row.id,undefined,row.payload_sha256)).status,403);
  const edited={type:'document',data:{title:'Edited by user124',blocks:[{id:'b',text:'B'}]}};
  const response=await call('user124','account_b','PUT','/'+b.id+'/payload',{payload:edited},b.payloadHash);
  assert.equal(response.status,200); const saved=(await response.json()).item;
  assert.equal(saved.version,2);
  assert.deepEqual(await read('user124','account_b','/'+b.id+'/payload'),edited);
  assert.deepEqual(await read('user124','account_b','/'+b.id+'/payload?version=1'),original);
  assert.deepEqual(await read('sam','account_a','/'+a.id+'/payload'),original);
  assert.deepEqual(await read('sam','account_a','/'+row.id+'/payload'),original);
  assert.equal((await call('user124','account_b','PUT','/'+b.id+'/payload',{payload:original},b.payloadHash)).status,409);
  const rename=await call('user124','account_b','PATCH','/'+b.id,{title:'My revised strategy',description:'Reusable'},saved.payloadHash);
  assert.equal(rename.status,200); assert.equal((await rename.json()).item.title,'My revised strategy');
  assert.equal((await call('user124','account_b','DELETE','/'+b.id,undefined,saved.payloadHash)).status,200);
  assert.equal((await read('user124','account_b','?app=design-canvas')).items.some(i=>i.id===b.id),false);
  assert.equal((await call('user124','account_b','PUT','/'+b.id+'/payload',{payload:original},saved.payloadHash)).status,404);
  assert.deepEqual(await read('sam','account_a','/'+row.id+'/payload'),original);
});
