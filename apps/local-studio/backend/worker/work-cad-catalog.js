import { CloudflareApiClient } from '@inneranimalmedia/agentsam-connector-cloudflare/api-client';
import { uploadCloudflareR2Object } from '@inneranimalmedia/agentsam-connector-cloudflare/families/media';
import { createCloudflarePluginOAuthStore } from './cloudflare-plugin-oauth.js';

/**
 * Shared studio template catalog transport for Design Canvas, CAD Creator and AgentSam.
 *
 * studio_templates is the catalog authority. Versioned payloads and previews live
 * in their registered R2 buckets. Platform theme-store reads and writes use the
 * connected Cloudflare OAuth grant; no template-specific Worker binding exists.
 */
const BASE = /^\/api\/work\/cad\/catalog(?:\/([A-Za-z0-9_-]{3,100})(?:\/(preview|payload|asset))?)?$/;
const TABS = ['templates', 'objects', 'scenes'];
const TEMPLATE_KINDS = new Set([
  'cad_project_template',
  'code_template',
  'design_template', 'design_system_template', 'whiteboard_template', 'source_html_template',
  'page_template', 'page',
  'document_template',
  'spreadsheet_template', 'sheet_template',
  'presentation_template', 'slide_template',
  'image_generation_template', 'image_template',
  'automation_template',
]);
const MAX_TEMPLATE_BYTES = 2 * 1024 * 1024;
const CANVAS_EDITABLE_TEMPLATE_KINDS = new Set([
  'page_template', 'page', 'document_template', 'spreadsheet_template', 'sheet_template',
  'presentation_template', 'slide_template', 'design_template', 'design_system_template',
  'whiteboard_template', 'source_html_template', 'image_generation_template', 'image_template',
]);
const SLUG = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
const PRIVATE_HEADERS = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
const json = (body, status = 200, headers = {}) => Response.json(body, {
  status,
  headers: { ...PRIVATE_HEADERS, ...headers },
});
const clean = value => typeof value === 'string' ? value.trim() : '';
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const sha256 = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
  .map(value => value.toString(16).padStart(2, '0')).join('');

export const tabFor = (kind, specs = {}) => {
  const resourceKind = String(kind || '');
  if (TABS.includes(specs?.tab)) return specs.tab;
  if (TEMPLATE_KINDS.has(resourceKind)) return 'templates';
  if (resourceKind === 'model_3d') return 'scenes';
  return /(composition|scene|bim_project|bim_starter)/.test(resourceKind) ? 'scenes' : 'objects';
};

export const isWorkCadCatalogRequest = pathname => BASE.test(pathname);

function parseJson(text) {
  try { const value = JSON.parse(text || '{}'); return isObject(value) || Array.isArray(value) ? value : {}; }
  catch { return {}; }
}

function parseList(text) {
  try { const value = JSON.parse(text || '[]'); return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []; }
  catch { return []; }
}

/** `studio-templates/cad-creator/platform/modern_villa/v1/project.json` -> `modern_villa` */
export const payloadSlug = key => (String(key || '').match(/\/platform\/([^/]+)\/v\d+\//) || [])[1] || null;

function storageFromRow(row, prefix = 'payload') {
  return {
    provider: row?.[prefix + '_storage_provider'] || '',
    accountId: row?.[prefix + '_storage_account_id'] || '',
    bucket: row?.[prefix + '_storage_bucket'] || '',
    accessMode: row?.[prefix + '_storage_access_mode'] || '',
    bindingName: row?.[prefix + '_storage_binding_name'] || '',
    installationId: row?.[prefix + '_storage_installation_id'] || '',
  };
}

function storageIsConfigured(storage) {
  if (storage?.provider !== 'cloudflare_r2' || !clean(storage.bucket)) return false;
  if (storage.accessMode === 'worker_binding') return Boolean(bindingNameIsValid(storage.bindingName));
  return storage.accessMode === 'plugin_oauth' && /^[a-f0-9]{32}$/i.test(String(storage.accountId || ''))
    && Boolean(clean(storage.installationId));
}

function bindingNameIsValid(value) {
  return /^[A-Z][A-Z0-9_]{1,63}$/.test(value || '');
}

function canEditRow(row, accountId, canManage, accountRole = '') {
  if (row?.owner_account_id) {
    return row.owner_account_id === accountId && ['owner', 'admin', 'editor'].includes(accountRole);
  }
  return Boolean(canManage && accountId);
}

export function toCatalogItem(row, accountId = '', canManage = false, accountRole = '') {
  const specs = parseJson(row.specs_json);
  const hasPayload = Boolean(row.payload_r2_key && storageIsConfigured(storageFromRow(row, 'payload')));
  const hasPreview = Boolean(row.preview_r2_key && storageIsConfigured(storageFromRow(row, 'preview')));
  const isModel = row.resource_kind === 'model_3d';
  const editableKind = CANVAS_EDITABLE_TEMPLATE_KINDS.has(row.resource_kind);
  const ownedByAccount = Boolean(row.owner_account_id && row.owner_account_id === accountId);
  const canEdit = editableKind && (ownedByAccount
    ? ['owner', 'admin', 'editor'].includes(accountRole)
    : row.resource_kind === 'source_html_template' && Boolean(canManage));
  const canManageTemplate = TEMPLATE_KINDS.has(row.resource_kind) && canEditRow(row, accountId, canManage, accountRole);
  const canMakeCopy = Boolean(hasPayload && row.status === 'active' && !ownedByAccount && editableKind &&
    canCreateAccountTemplate(accountRole, canManage) && !(row.resource_kind === 'source_html_template' && canManage));
  return {
    id: row.id,
    tab: tabFor(row.resource_kind, specs),
    kind: row.resource_kind,
    app: row.app_id,
    category: row.category,
    pack: row.pack_title || row.pack_slug || null,
    packSlug: row.pack_slug || null,
    title: row.title,
    description: row.description || '',
    useCase: row.use_case || '',
    updatedAt: row.updated_at || null,
    version: Number(row.version || 1),
    specs,
    tags: parseList(row.tags_json),
    compatibleApps: parseList(row.compatible_apps_json),
    renderer: row.renderer_key || null,
    sortOrder: Number(row.sort_order || 0),
    ref: payloadSlug(row.payload_r2_key),
    payloadHash: row.payload_sha256 || null,
    ownerAccountId: row.owner_account_id || null,
    sourceTemplateId: row.source_template_id || null,
    ownedByAccount,
    canEdit,
    canManage: Boolean(canManageTemplate && row.status === 'active'),
    canMakeCopy,
    previewUrl: hasPreview ? `/api/work/cad/catalog/${row.id}/preview` : null,
    payloadUrl: hasPayload ? `/api/work/cad/catalog/${row.id}/payload` : null,
    assetUrl: isModel && hasPayload ? `/api/work/cad/catalog/${row.id}/asset` : null,
  };
}

function bindingFor(env, bindingName) {
  return /^[A-Z][A-Z0-9_]{1,63}$/.test(bindingName || '') ? env[bindingName] : null;
}

function contentTypeFor(key, fallback = 'application/octet-stream') {
  const lower = String(key || '').toLowerCase();
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.scad')) return 'text/plain; charset=utf-8';
  if (lower.endsWith('.glb')) return 'model/gltf-binary';
  if (lower.endsWith('.gltf')) return 'model/gltf+json';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return fallback;
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_TEMPLATE_BYTES * 2) return { error: 'template_payload_too_large', status: 413 };
  try {
    const value = JSON.parse(text || '{}');
    return isObject(value) ? { value } : { error: 'invalid_request_body', status: 400 };
  } catch {
    return { error: 'invalid_request_json', status: 400 };
  }
}

function slugify(value) {
  const slug = clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
  return slug || 'untitled';
}

function familyForKind(kind) {
  const families = {
    cad_project_template: 'cad-projects', code_template: 'code', design_template: 'designs',
    design_system_template: 'design-systems', whiteboard_template: 'whiteboards', source_html_template: 'source-html',
    page_template: 'pages', page: 'pages', document_template: 'documents',
    spreadsheet_template: 'spreadsheets', sheet_template: 'spreadsheets',
    presentation_template: 'presentations', slide_template: 'slides',
    image_generation_template: 'image-generation', image_template: 'image-generation',
    automation_template: 'automations',
  };
  return families[kind] || '';
}

function filenameForKind(kind) {
  const names = {
    cad_project_template: 'project.json', code_template: 'code.json', design_template: 'design.json',
    design_system_template: 'design-system.json', whiteboard_template: 'whiteboard.json', source_html_template: 'source.html.json',
    page_template: 'page.json', page: 'page.json', document_template: 'document.json',
    spreadsheet_template: 'spreadsheet.json', sheet_template: 'spreadsheet.json',
    presentation_template: 'presentation.json', slide_template: 'slide.json',
    image_generation_template: 'prompt.json', image_template: 'prompt.json',
    automation_template: 'workflow.json',
  };
  return names[kind] || 'template.json';
}

function versionedPayloadKey(currentKey, version) {
  const parts = String(currentKey || '').split('/');
  const versionIndex = parts.findIndex(part => /^v\d+$/.test(part));
  if (versionIndex >= 0) parts[versionIndex] = 'v' + version;
  else parts.splice(Math.max(0, parts.length - 1), 0, 'v' + version);
  return parts.join('/');
}

async function isPlatformTemplateAdmin(DB, owner) {
  if (!owner) return false;
  const row = await DB.prepare(
    "SELECT is_superadmin FROM auth_users WHERE id = ? AND status = 'active' LIMIT 1",
  ).bind(owner).first();
  return Number(row?.is_superadmin) === 1;
}

async function getTemplateRow(DB, id) {
  return DB.prepare('SELECT * FROM studio_templates WHERE id = ?').bind(id).first();
}

async function resolvePluginCloudflareAccess(env, storage, options = {}) {
  if (!storageIsConfigured(storage) || storage.accessMode !== 'plugin_oauth') {
    return { error: 'template_storage_not_configured', status: 503 };
  }
  const installation = await env.DB.prepare(
    `SELECT i.account_id, i.enabled, i.setup_status, p.plugin_key, p.provider_key
       FROM agentsam_plugin_installations i
       JOIN agentsam_plugins p ON p.id = i.plugin_id
      WHERE i.id = ? LIMIT 1`,
  ).bind(storage.installationId).first();
  if (!installation || installation.plugin_key !== 'cloudflare' || installation.provider_key !== 'cloudflare' ||
      Number(installation.enabled) !== 1 || installation.setup_status !== 'connected') {
    return { error: 'cloudflare_plugin_connection_required', status: 401 };
  }
  const store = options.pluginOAuthStore || env.pluginOAuthStore || createCloudflarePluginOAuthStore(env);
  if (!store?.resolveAccessToken && !options.resolveAccessToken) {
    return { error: 'cloudflare_plugin_connection_unavailable', status: 503 };
  }
  let credential;
  try {
    const resolve = options.resolveAccessToken || store.resolveAccessToken.bind(store);
    credential = await resolve(installation.account_id, {
      connectionId: storage.accountId,
      installationId: storage.installationId,
      fetchImpl: options.fetchImpl || fetch,
    });
  } catch (error) {
    const code = String(error?.code || error?.message || 'cloudflare_plugin_connection_required');
    const status = /selection_required/.test(code) ? 409 : /disabled|not_connected|reconnect/.test(code) ? 401 : 502;
    return { error: code, status };
  }
  if (!credential?.bearerToken) return { error: 'cloudflare_plugin_connection_required', status: 401 };
  if (credential.accountId !== storage.accountId) return { error: 'cloudflare_account_mismatch', status: 403 };
  return { credential };
}

async function readPluginR2Artifact(env, storage, key, options = {}) {
  if (!storageIsConfigured(storage) || storage.accessMode !== 'plugin_oauth' || !clean(key)) {
    return json({ ok: false, error: 'template_storage_not_configured' }, 503);
  }
  const access = await resolvePluginCloudflareAccess(env, storage, options);
  if (access.error) return json({ ok: false, error: access.error }, access.status);
  if (!access.credential.grantedScopes?.includes('workers-r2-bucket-item.read')) {
    return json({ ok: false, error: 'cloudflare_r2_read_permission_missing' }, 403);
  }
  const objectPath = key.split('/').map(encodeURIComponent).join('/');
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + storage.accountId +
    '/r2/buckets/' + encodeURIComponent(storage.bucket) + '/objects/' + objectPath;
  const response = await (options.fetchImpl || fetch)(url, {
    headers: { authorization: 'Bearer ' + access.credential.bearerToken },
  });
  if (!response.ok) {
    return json({ ok: false, error: response.status === 404 ? 'file_unavailable' : 'cloudflare_r2_read_failed' },
      response.status === 404 ? 404 : response.status === 403 ? 403 : 502);
  }
  return { body: response.body, httpMetadata: { contentType: response.headers.get('content-type') || '' } };
}

async function readTemplateStorageObject(env, storage, key, options = {}) {
  if (!storageIsConfigured(storage)) return json({ ok: false, error: 'template_storage_not_configured' }, 503);
  if (storage.accessMode === 'worker_binding') {
    const bucket = bindingFor(env, storage.bindingName);
    if (typeof bucket?.get !== 'function') return json({ ok: false, error: 'template_storage_binding_unavailable' }, 503);
    const object = await bucket.get(key);
    return object || null;
  }
  return readPluginR2Artifact(env, storage, key, options);
}

async function templateWriteClient(env, storage, options = {}) {
  if (!storageIsConfigured(storage) || storage.accessMode !== 'plugin_oauth') {
    return { error: 'template_storage_not_configured', status: 503 };
  }
  const access = await resolvePluginCloudflareAccess(env, storage, options);
  if (access.error) return access;
  const credential = access.credential;
  if (!credential.grantedScopes?.includes('workers-r2-bucket-item.write')) {
    return { error: 'template_storage_write_permission_missing', status: 403 };
  }
  return {
    client: new CloudflareApiClient({
      apiToken: credential.bearerToken,
      accountId: credential.accountId,
      authSource: 'oauth',
      connectionId: credential.connectionId || credential.accountId,
      grantedScopes: credential.grantedScopes,
      capabilityId: 'cloudflare.r2',
      fetchImpl: options.fetchImpl || fetch,
      env: {},
    }),
  };
}

async function writeVerifiedTemplatePayload(env, storage, key, payload, options = {}) {
  const serialized = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(serialized);
  if (!bytes.byteLength || bytes.byteLength > MAX_TEMPLATE_BYTES) {
    return { error: 'template_payload_size_invalid', status: 413 };
  }
  try {
    if (storage?.accessMode === 'worker_binding') {
      if (!storageIsConfigured(storage)) return { error: 'template_storage_not_configured', status: 503 };
      const bucket = bindingFor(env, storage.bindingName);
      if (typeof bucket?.put !== 'function' || typeof bucket?.get !== 'function') {
        return { error: 'template_storage_binding_unavailable', status: 503 };
      }
      await bucket.put(key, bytes, { httpMetadata: { contentType: 'application/json', cacheControl: 'private, no-store' } });
      const readback = await bucket.get(key);
      if (!readback) return { error: 'template_payload_readback_failed', status: 502 };
      const readBytes = readback.arrayBuffer ? await readback.arrayBuffer() : await new Response(readback.body).arrayBuffer();
      const hash = await sha256(bytes);
      if (await sha256(readBytes) !== hash) return { error: 'template_payload_verification_failed', status: 502 };
      return { key, hash, size: bytes.byteLength };
    }

    const access = await templateWriteClient(env, storage, options);
    if (access.error) return access;
    await (options.uploadObject || uploadCloudflareR2Object)(access.client, storage.bucket, key, bytes, {
      contentType: 'application/json',
      cacheControl: 'private, no-store',
      size: bytes.byteLength,
    });
    const readback = await readPluginR2Artifact(env, storage, key, options);
    if (readback instanceof Response) {
      const failure = await readback.json().catch(() => ({}));
      return { error: failure.error || 'template_payload_readback_failed', status: readback.status };
    }
    const readBytes = await new Response(readback.body).arrayBuffer();
    const hash = await sha256(bytes);
    if (await sha256(readBytes) !== hash) return { error: 'template_payload_verification_failed', status: 502 };
    return { key, hash, size: bytes.byteLength };
  } catch (error) {
    const code = String(error?.code || error?.message || 'template_payload_write_failed');
    const status = /permission|forbidden|scope/i.test(code) ? 403 : /reconnect|authorization|credential/i.test(code) ? 401 : 502;
    return { error: code, status };
  }
}

async function defaultTemplateStorage(DB, appId, kind = '') {
  const row = await DB.prepare(
    `SELECT * FROM studio_templates
      WHERE app_id = ? AND owner_account_id IS NULL AND status = 'active'
        AND payload_r2_key IS NOT NULL AND payload_storage_provider IS NOT NULL
        AND (payload_storage_access_mode = 'worker_binding' OR payload_storage_installation_id IS NOT NULL)
      ORDER BY CASE WHEN resource_kind = ? THEN 0 ELSE 1 END, sort_order, id
      LIMIT 1`,
  ).bind(appId, kind).first();
  return row ? { payload: storageFromRow(row, 'payload'), preview: storageFromRow(row, 'preview'), source: row } : null;
}

function canCreateAccountTemplate(accountRole, canManage) {
  return canManage || ['owner', 'admin', 'editor'].includes(accountRole);
}

function ifMatchValue(request) {
  return String(request.headers.get('if-match') || '').trim().replace(/^"|"$/g, '');
}

async function listCatalog(request, env, owner, accountId, accountRole = '') {
  const params = new URL(request.url).searchParams;
  const app = params.get('app'), kind = params.get('kind');
  if ((app && !SLUG.test(app)) || (kind && !SLUG.test(kind))) return json({ ok: false, error: 'bad_filter' }, 400);
  const where = ["s.status = 'active'", '(s.owner_account_id IS NULL OR s.owner_account_id = ?)'];
  const binds = [accountId];
  if (kind) { where.push('s.resource_kind = ?'); binds.push(kind); }
  if (app) {
    where.push(`(s.app_id = ? OR (json_valid(s.compatible_apps_json) AND EXISTS (SELECT 1 FROM json_each(s.compatible_apps_json) WHERE value IN (?, '*'))))`);
    binds.push(app, app);
  }
  const rows = await env.DB.prepare(
    `SELECT s.* FROM studio_templates s
      WHERE ${where.join(' AND ')} ORDER BY s.sort_order, s.title`,
  ).bind(...binds).all();
  const canManage = await isPlatformTemplateAdmin(env.DB, owner);
  return json({
    ok: true,
    schema: 'agentsam.cad.quick-add-catalog.v2',
    items: (rows.results || []).map(row => toCatalogItem(row, accountId, canManage, accountRole)),
  });
}

async function createTemplate(request, env, owner, accountId, accountRole = '', options = {}) {
  const canManage = await isPlatformTemplateAdmin(env.DB, owner);
  if (!canCreateAccountTemplate(accountRole, canManage)) return json({ ok: false, error: 'template_edit_forbidden' }, 403);
  const parsed = await readBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
  const body = parsed.value;
  const kind = clean(body.kind || body.resourceKind);
  const title = clean(body.title);
  if (!TEMPLATE_KINDS.has(kind) || !title || title.length > 160 || !isObject(body.payload)) {
    return json({ ok: false, error: 'template_definition_invalid' }, 400);
  }

  const sourceTemplateId = clean(body.sourceTemplateId);
  let sourceRow = null;
  if (sourceTemplateId) {
    sourceRow = await getTemplateRow(env.DB, sourceTemplateId);
    if (!sourceRow || (sourceRow.owner_account_id && sourceRow.owner_account_id !== accountId) || sourceRow.status !== 'active') {
      return json({ ok: false, error: 'source_template_not_found' }, 404);
    }
    if (sourceRow.resource_kind !== kind) return json({ ok: false, error: 'source_template_kind_mismatch' }, 400);
  }

  const appId = clean(body.app || body.appId || sourceRow?.app_id || 'design-canvas');
  if (!SLUG.test(appId)) return json({ ok: false, error: 'template_app_invalid' }, 400);
  const defaults = sourceRow
    ? { payload: storageFromRow(sourceRow, 'payload'), preview: storageFromRow(sourceRow, 'preview'), source: sourceRow }
    : await defaultTemplateStorage(env.DB, appId, kind);
  if (!defaults || !storageIsConfigured(defaults.payload)) {
    return json({ ok: false, error: 'template_storage_not_configured' }, 503);
  }

  const payloadStorage = defaults.payload;
  const previewStorage = storageIsConfigured(defaults.preview) ? defaults.preview : payloadStorage;
  const packSlug = slugify(body.packSlug || body.packTitle || sourceRow?.pack_slug || 'custom');
  const slug = slugify(body.slug || title);
  const family = familyForKind(kind) || 'templates';
  const id = 'tpl_' + appId.replace(/[^a-z0-9]/gi, '_') + '_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20);
  const key = 'templates/accounts/' + accountId + '/' + appId + '/' + family + '/' + packSlug + '/' + slug + '/' + id + '/v1/' + filenameForKind(kind);
  const uploaded = await writeVerifiedTemplatePayload(env, payloadStorage, key, body.payload, options);
  if (uploaded.error) return json({ ok: false, error: uploaded.error }, uploaded.status);

  const tags = Array.isArray(body.tags) ? body.tags.filter(item => typeof item === 'string').slice(0, 40)
    : parseList(sourceRow?.tags_json);
  const specs = isObject(body.specs) ? body.specs : parseJson(sourceRow?.specs_json);
  const compatibleApps = Array.isArray(body.compatibleApps) ? body.compatibleApps.filter(item => typeof item === 'string')
    : parseList(sourceRow?.compatible_apps_json).length ? parseList(sourceRow.compatible_apps_json) : [appId];
  const previewKey = sourceRow?.preview_r2_key || null;
  const values = [
    id, appId, kind, packSlug, clean(body.packTitle || sourceRow?.pack_title || packSlug).slice(0, 120),
    clean(body.category || sourceRow?.category || 'custom').slice(0, 80), title,
    clean(body.description || sourceRow?.description).slice(0, 1000),
    clean(body.useCase || sourceRow?.use_case).slice(0, 2000),
    JSON.stringify(tags), JSON.stringify(specs),
    payloadStorage.provider, payloadStorage.accountId || null, payloadStorage.bucket, payloadStorage.accessMode,
    payloadStorage.bindingName || null, payloadStorage.installationId || null,
    key, uploaded.hash, clean(body.payloadSchemaUri || sourceRow?.payload_schema_uri).slice(0, 500) || null,
    previewStorage.provider || null, previewStorage.accountId || null, previewStorage.bucket || null,
    previewStorage.accessMode || null, previewStorage.bindingName || null, previewStorage.installationId || null,
    previewKey,
    clean(body.renderer || sourceRow?.renderer_key).slice(0, 120) || 'design-canvas',
    JSON.stringify(compatibleApps), JSON.stringify(sourceRow ? [sourceRow.id] : []),
    1, 'active', Number.isInteger(body.sortOrder) ? body.sortOrder : 0,
    accountId, owner, sourceRow?.id || null,
  ];
  const columns = [
    'id','app_id','resource_kind','pack_slug','pack_title','category','title','description','use_case',
    'tags_json','specs_json',
    'payload_storage_provider','payload_storage_account_id','payload_storage_bucket','payload_storage_access_mode','payload_storage_binding_name','payload_storage_installation_id',
    'payload_r2_key','payload_sha256','payload_schema_uri',
    'preview_storage_provider','preview_storage_account_id','preview_storage_bucket','preview_storage_access_mode','preview_storage_binding_name','preview_storage_installation_id','preview_r2_key',
    'renderer_key','compatible_apps_json','source_refs_json','version','status','sort_order',
    'owner_account_id','created_by_user_id','source_template_id',
  ];
  const result = await env.DB.prepare(
    `INSERT INTO studio_templates (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).bind(...values).run();
  if (result.meta?.changes !== 1) return json({ ok: false, error: 'template_catalog_insert_failed' }, 500);
  const row = await getTemplateRow(env.DB, id);
  return json({ ok: true, item: toCatalogItem(row, accountId, canManage, accountRole) }, 201);
}

async function updateTemplateMetadata(request, env, owner, accountId, accountRole, id) {
  const row = await getTemplateRow(env.DB, id);
  if (!row || (row.owner_account_id && row.owner_account_id !== accountId) || row.status !== 'active') return json({ ok: false, error: 'catalog_item_not_found' }, 404);
  if (!TEMPLATE_KINDS.has(row.resource_kind) || !canEditRow(row, accountId, await isPlatformTemplateAdmin(env.DB, owner), accountRole)) {
    return json({ ok: false, error: 'template_edit_forbidden' }, 403);
  }
  const match = ifMatchValue(request);
  if (!match) return json({ ok: false, error: 'template_revision_required' }, 428);
  if (match !== String(row.payload_sha256 || '')) return json({ ok: false, error: 'template_revision_conflict' }, 409);
  const parsed = await readBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
  const body = parsed.value;
  const fields = [], values = [];
  const add = (column, value) => { fields.push(column + ' = ?'); values.push(value); };
  if (typeof body.title === 'string') {
    const title = clean(body.title);
    if (!title || title.length > 160) return json({ ok: false, error: 'template_title_invalid' }, 400);
    add('title', title);
  }
  if (typeof body.description === 'string') add('description', body.description.trim().slice(0, 1000));
  if (typeof body.useCase === 'string') add('use_case', body.useCase.trim().slice(0, 2000));
  if (typeof body.category === 'string') add('category', clean(body.category).slice(0, 80));
  if (typeof body.packTitle === 'string') add('pack_title', clean(body.packTitle).slice(0, 120));
  if (typeof body.packSlug === 'string' && SLUG.test(body.packSlug)) add('pack_slug', body.packSlug);
  if (Array.isArray(body.tags)) add('tags_json', JSON.stringify(body.tags.filter(item => typeof item === 'string').slice(0, 40)));
  if (isObject(body.specs)) add('specs_json', JSON.stringify(body.specs));
  if (Array.isArray(body.compatibleApps)) add('compatible_apps_json', JSON.stringify(body.compatibleApps.filter(item => typeof item === 'string')));
  if (Number.isInteger(body.sortOrder)) add('sort_order', body.sortOrder);
  if (body.status === 'active' || body.status === 'draft' || body.status === 'archived') add('status', body.status);
  if (!fields.length) return json({ ok: false, error: 'template_metadata_empty' }, 400);
  fields.push('updated_at = unixepoch()');
  values.push(id, row.payload_sha256, Number(row.version || 1));
  const result = await env.DB.prepare(
    `UPDATE studio_templates SET ${fields.join(', ')} WHERE id = ? AND payload_sha256 = ? AND version = ?`,
  ).bind(...values).run();
  if (result.meta?.changes !== 1) return json({ ok: false, error: 'template_revision_conflict' }, 409);
  return json({ ok: true, item: toCatalogItem(await getTemplateRow(env.DB, id), accountId, await isPlatformTemplateAdmin(env.DB, owner), accountRole) });
}

async function saveTemplatePayload(request, env, owner, accountId, accountRole, id, options = {}) {
  const row = await getTemplateRow(env.DB, id);
  if (!row || (row.owner_account_id && row.owner_account_id !== accountId) || row.status !== 'active') return json({ ok: false, error: 'catalog_item_not_found' }, 404);
  if (!TEMPLATE_KINDS.has(row.resource_kind) || !canEditRow(row, accountId, await isPlatformTemplateAdmin(env.DB, owner), accountRole)) {
    return json({ ok: false, error: 'template_edit_forbidden' }, 403);
  }
  const match = ifMatchValue(request);
  if (!match) return json({ ok: false, error: 'template_revision_required' }, 428);
  if (match !== String(row.payload_sha256 || '')) return json({ ok: false, error: 'template_revision_conflict' }, 409);
  const parsed = await readBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
  const body = parsed.value;
  if (!isObject(body.payload)) return json({ ok: false, error: 'template_payload_invalid' }, 400);
  const nextVersion = Number(row.version || 1) + 1;
  const nextKey = versionedPayloadKey(row.payload_r2_key, nextVersion);
  const storage = storageFromRow(row, 'payload');
  const uploaded = await writeVerifiedTemplatePayload(env, storage, nextKey, body.payload, options);
  if (uploaded.error) return json({ ok: false, error: uploaded.error }, uploaded.status);
  const fields = ['payload_r2_key = ?', 'payload_sha256 = ?', 'version = ?', 'updated_at = unixepoch()'];
  const values = [nextKey, uploaded.hash, nextVersion];
  const add = (column, value) => { fields.push(column + ' = ?'); values.push(value); };
  if (typeof body.title === 'string' && clean(body.title)) add('title', clean(body.title).slice(0, 160));
  if (typeof body.description === 'string') add('description', body.description.trim().slice(0, 1000));
  if (typeof body.useCase === 'string') add('use_case', body.useCase.trim().slice(0, 2000));
  if (typeof body.category === 'string') add('category', clean(body.category).slice(0, 80));
  if (typeof body.packTitle === 'string') add('pack_title', clean(body.packTitle).slice(0, 120));
  if (Array.isArray(body.tags)) add('tags_json', JSON.stringify(body.tags.filter(item => typeof item === 'string').slice(0, 40)));
  if (isObject(body.specs)) add('specs_json', JSON.stringify(body.specs));
  values.push(id, row.payload_sha256, Number(row.version || 1));
  const result = await env.DB.prepare(
    `UPDATE studio_templates SET ${fields.join(', ')} WHERE id = ? AND payload_sha256 = ? AND version = ? AND status != 'archived'`,
  ).bind(...values).run();
  if (result.meta?.changes !== 1) return json({ ok: false, error: 'template_revision_conflict' }, 409);
  const updated = await getTemplateRow(env.DB, id);
  return json({ ok: true, item: toCatalogItem(updated, accountId, await isPlatformTemplateAdmin(env.DB, owner), accountRole), version: nextVersion });
}

async function archiveTemplate(request, env, owner, accountId, accountRole, id) {
  const row = await getTemplateRow(env.DB, id);
  if (!row || (row.owner_account_id && row.owner_account_id !== accountId) || row.status !== 'active') return json({ ok: false, error: 'catalog_item_not_found' }, 404);
  if (!TEMPLATE_KINDS.has(row.resource_kind) || !canEditRow(row, accountId, await isPlatformTemplateAdmin(env.DB, owner), accountRole)) {
    return json({ ok: false, error: 'template_edit_forbidden' }, 403);
  }
  const match = ifMatchValue(request);
  if (!match) return json({ ok: false, error: 'template_revision_required' }, 428);
  if (match !== String(row.payload_sha256 || '')) return json({ ok: false, error: 'template_revision_conflict' }, 409);
  const result = await env.DB.prepare(
    "UPDATE studio_templates SET status = 'archived', updated_at = unixepoch() WHERE id = ? AND payload_sha256 = ? AND version = ? AND status != 'archived'",
  ).bind(id, row.payload_sha256, Number(row.version || 1)).run();
  if (result.meta?.changes !== 1) return json({ ok: false, error: 'template_revision_conflict' }, 409);
  return json({ ok: true, archived: true, id });
}

async function readCatalogObject(request, env, owner, accountId, row, action, options = {}) {
  if (action === 'asset' && row.resource_kind !== 'model_3d') return json({ ok: false, error: 'asset_not_available' }, 404);
  const preview = action === 'preview';
  let key = preview ? row.preview_r2_key : row.payload_r2_key;
  if (!key) return json({ ok: false, error: preview ? 'preview_not_found' : 'payload_not_found' }, 404);
  let requestedVersion = null;
  if (action === 'payload') {
    const value = new URL(request.url).searchParams.get('version');
    if (value !== null) {
      requestedVersion = Number(value);
      if (!Number.isInteger(requestedVersion) || requestedVersion < 1 || requestedVersion > Number(row.version || 1)) {
        return json({ ok: false, error: 'template_version_not_found' }, 404);
      }
      if (requestedVersion !== Number(row.version || 1)) key = versionedPayloadKey(key, requestedVersion);
    }
  }
  const storage = storageFromRow(row, preview ? 'preview' : 'payload');
  const object = await readTemplateStorageObject(env, storage, key, options);
  if (object instanceof Response) return object;
  if (!object) return json({ ok: false, error: preview ? 'preview_not_found' : 'payload_not_found' }, 404);

  const type = contentTypeFor(key, object.httpMetadata?.contentType);
  if (action === 'payload' && (!requestedVersion || requestedVersion === Number(row.version || 1)) && row.payload_sha256) {
    const bytes = object.arrayBuffer ? await object.arrayBuffer() : await new Response(object.body).arrayBuffer();
    if (bytes.byteLength > MAX_TEMPLATE_BYTES || await sha256(bytes) !== row.payload_sha256) {
      return json({ ok: false, error: 'template_payload_invalid' }, 502);
    }
    return new Response(bytes, {
      headers: {
        ...PRIVATE_HEADERS,
        'content-type': type,
        'content-disposition': 'inline',
        etag: '"' + row.payload_sha256 + '"',
      },
    });
  }
  return new Response(object.body || object, {
    headers: {
      ...PRIVATE_HEADERS,
      'content-type': type,
      'content-disposition': 'inline',
      ...(action === 'payload' && requestedVersion ? { 'x-template-version': String(requestedVersion) } : {}),
    },
  });
}

export async function handleWorkCadCatalogRequest(request, env, owner, context = {}, options = {}) {
  const accountId = clean(context.accountId) || owner;
  const accountRole = clean(context.accountRole);
  if (!env.DB?.prepare) return json({ ok: false, error: 'catalog_unavailable' }, 503);
  const match = BASE.exec(new URL(request.url).pathname);
  if (!match) return json({ ok: false, error: 'route_not_found' }, 404);
  const id = match[1];
  const action = match[2];

  if (request.method === 'GET' && !id) return listCatalog(request, env, owner, accountId, accountRole);
  if (request.method === 'POST' && !id) return createTemplate(request, env, owner, accountId, accountRole, options);
  if (!id) return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });

  if (request.method === 'GET') {
    const row = await getTemplateRow(env.DB, id);
    const canManage = await isPlatformTemplateAdmin(env.DB, owner);
    if (!row || (row.owner_account_id && row.owner_account_id !== accountId)) {
      return json({ ok: false, error: 'catalog_item_not_found' }, 404);
    }
    const canEdit = canEditRow(row, accountId, canManage, accountRole);
    if (row.status && row.status !== 'active' && !canEdit) return json({ ok: false, error: 'catalog_item_not_found' }, 404);
    if (!action) return json({ ok: true, item: toCatalogItem(row, accountId, canManage, accountRole) });
    return readCatalogObject(request, env, owner, accountId, row, action, options);
  }
  if (request.method === 'PATCH' && !action) return updateTemplateMetadata(request, env, owner, accountId, accountRole, id);
  if (request.method === 'PUT' && action === 'payload') return saveTemplatePayload(request, env, owner, accountId, accountRole, id, options);
  if (request.method === 'DELETE' && !action) return archiveTemplate(request, env, owner, accountId, accountRole, id);
  return json({ ok: false, error: 'method_not_allowed' }, 405, {
    allow: action === 'payload' ? 'GET, PUT' : action ? 'GET' : 'GET, PATCH, DELETE',
  });
}
