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

function canEditRow(row, owner, canManage) {
  return Boolean(canManage && owner && row?.payload_access_mode === 'oauth_api' &&
    row?.payload_ownership === 'platform' && row?.payload_owner === 'platform' &&
    row?.payload_bucket_name === 'theme-store');
}

export function toCatalogItem(row, owner = '', canManage = false) {
  const specs = parseJson(row.specs_json);
  const hasPayload = Boolean(row.payload_r2_key && row.payload_bucket_id);
  const isModel = row.resource_kind === 'model_3d';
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
    canEdit: CANVAS_EDITABLE_TEMPLATE_KINDS.has(row.resource_kind) && canEditRow(row, owner, canManage),
    previewUrl: row.preview_r2_key && row.preview_bucket_id ? `/api/work/cad/catalog/${row.id}/preview` : null,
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
  return DB.prepare(
    `SELECT s.*, pb.bucket_name AS payload_bucket_name, pb.access_mode AS payload_access_mode,
            pb.connection_user_id AS payload_connection_user_id,
            pb.connection_account_identifier AS payload_account,
            pb.ownership_type AS payload_ownership, pb.owner_id AS payload_owner,
            pb.binding_name AS payload_binding_name,
            vb.bucket_name AS preview_bucket_name, vb.access_mode AS preview_access_mode,
            vb.connection_user_id AS preview_connection_user_id,
            vb.connection_account_identifier AS preview_account,
            vb.ownership_type AS preview_ownership, vb.owner_id AS preview_owner,
            vb.binding_name AS preview_binding_name
       FROM studio_templates s
       LEFT JOIN r2_buckets pb ON pb.id = s.payload_bucket_id
       LEFT JOIN r2_buckets vb ON vb.id = s.preview_bucket_id
      WHERE s.id = ?`,
  ).bind(id).first();
}

async function getCreativeTemplateBucket(DB) {
  return DB.prepare(
    `SELECT b.* FROM r2_storage_routes r
       JOIN r2_buckets b ON b.id = r.bucket_id
      WHERE r.principal_type = 'platform' AND r.principal_id = 'platform'
        AND r.app_id = 'design-canvas' AND r.purpose = 'creative-templates'
        AND r.status = 'active' AND b.is_active = 1
      ORDER BY r.is_default DESC, r.id LIMIT 1`,
  ).first();
}

async function resolvePluginCloudflareAccess(env, accountId, cloudflareAccountId, options = {}) {
  const store = options.pluginOAuthStore || env.pluginOAuthStore || createCloudflarePluginOAuthStore(env);
  if (!store?.resolveAccessToken && !options.resolveAccessToken) {
    return { error: 'cloudflare_plugin_connection_unavailable', status: 503 };
  }
  let credential;
  try {
    const resolve = options.resolveAccessToken || store.resolveAccessToken.bind(store);
    credential = await resolve(accountId, {
      connectionId: cloudflareAccountId,
      fetchImpl: options.fetchImpl || fetch,
    });
  } catch (error) {
    const code = String(error?.code || error?.message || 'cloudflare_plugin_connection_required');
    const status = /selection_required/.test(code) ? 409 : /disabled|not_connected|reconnect/.test(code) ? 401 : 502;
    return { error: code, status };
  }
  if (!credential?.bearerToken) return { error: 'cloudflare_plugin_connection_required', status: 401 };
  if (credential.accountId !== cloudflareAccountId) return { error: 'cloudflare_account_mismatch', status: 403 };
  return { credential };
}

async function readPluginR2Artifact(env, accountId, bucketName, cloudflareAccountId, key, options = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,62}$/.test(String(bucketName || '')) ||
      !/^[a-f0-9]{32}$/i.test(String(cloudflareAccountId || '')) || !clean(key)) {
    return json({ ok: false, error: 'r2_location_invalid' }, 400);
  }
  const access = await resolvePluginCloudflareAccess(env, accountId, cloudflareAccountId, options);
  if (access.error) return json({ ok: false, error: access.error }, access.status);
  if (!access.credential.grantedScopes?.includes('workers-r2-bucket-item.read')) {
    return json({ ok: false, error: 'cloudflare_r2_read_permission_missing' }, 403);
  }
  const objectPath = key.split('/').map(encodeURIComponent).join('/');
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + cloudflareAccountId +
    '/r2/buckets/' + encodeURIComponent(bucketName) + '/objects/' + objectPath;
  const response = await (options.fetchImpl || fetch)(url, {
    headers: { authorization: 'Bearer ' + access.credential.bearerToken },
  });
  if (!response.ok) {
    return json({ ok: false, error: response.status === 404 ? 'file_unavailable' : 'cloudflare_r2_read_failed' },
      response.status === 404 ? 404 : response.status === 403 ? 403 : 502);
  }
  return { body: response.body, httpMetadata: { contentType: response.headers.get('content-type') || '' } };
}

async function templateWriteClient(env, accountId, actorId, bucket, options = {}) {
  if (!bucket || bucket.access_mode !== 'oauth_api' || bucket.bucket_name !== 'theme-store' ||
      bucket.ownership_type !== 'platform' || bucket.owner_id !== 'platform' ||
      !actorId || !/^[a-f0-9]{32}$/i.test(String(bucket.connection_account_identifier || ''))) {
    return { error: 'template_storage_not_authorized', status: 403 };
  }
  const access = await resolvePluginCloudflareAccess(env, accountId, bucket.connection_account_identifier, options);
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

async function writeVerifiedTemplatePayload(env, accountId, actorId, bucket, key, payload, options = {}) {
  const serialized = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(serialized);
  if (!bytes.byteLength || bytes.byteLength > MAX_TEMPLATE_BYTES) {
    return { error: 'template_payload_size_invalid', status: 413 };
  }
  const access = await templateWriteClient(env, accountId, actorId, bucket, options);
  if (access.error) return access;
  try {
    await (options.uploadObject || uploadCloudflareR2Object)(access.client, bucket.bucket_name, key, bytes, {
      contentType: 'application/json',
      cacheControl: 'private, no-store',
      size: bytes.byteLength,
    });
    const readback = await readPluginR2Artifact(env, accountId, bucket.bucket_name, bucket.connection_account_identifier, key, options);
    if (readback instanceof Response) {
      const failure = await readback.json().catch(() => ({}));
      return { error: failure.error || 'template_payload_readback_failed', status: readback.status };
    }
    const readBytes = await new Response(readback.body).arrayBuffer();
    if (await sha256(readBytes) !== await sha256(bytes)) {
      return { error: 'template_payload_verification_failed', status: 502 };
    }
    return { key, hash: await sha256(bytes), size: bytes.byteLength };
  } catch (error) {
    const code = String(error?.code || error?.message || 'template_payload_write_failed');
    const status = /permission|forbidden|scope/i.test(code) ? 403 : /reconnect|authorization|credential/i.test(code) ? 401 : 502;
    return { error: code, status };
  }
}

function ifMatchValue(request) {
  return String(request.headers.get('if-match') || '').trim().replace(/^"|"$/g, '');
}

async function listCatalog(request, env, owner) {
  const params = new URL(request.url).searchParams;
  const app = params.get('app'), kind = params.get('kind');
  if ((app && !SLUG.test(app)) || (kind && !SLUG.test(kind))) return json({ ok: false, error: 'bad_filter' }, 400);
  const where = ["s.status = 'active'"], binds = [];
  if (kind) { where.push('s.resource_kind = ?'); binds.push(kind); }
  if (app) {
    where.push(`(s.app_id = ? OR (json_valid(s.compatible_apps_json) AND EXISTS (SELECT 1 FROM json_each(s.compatible_apps_json) WHERE value IN (?, '*'))))`);
    binds.push(app, app);
  }
  const rows = await env.DB.prepare(
    `SELECT s.*, pb.bucket_name AS payload_bucket_name, pb.access_mode AS payload_access_mode,
            pb.connection_user_id AS payload_connection_user_id,
            pb.ownership_type AS payload_ownership, pb.owner_id AS payload_owner,
            pb.binding_name AS payload_binding_name
       FROM studio_templates s LEFT JOIN r2_buckets pb ON pb.id = s.payload_bucket_id
      WHERE ${where.join(' AND ')} ORDER BY s.sort_order, s.title`,
  ).bind(...binds).all();
  const canManage = await isPlatformTemplateAdmin(env.DB, owner);
  return json({
    ok: true,
    schema: 'agentsam.cad.quick-add-catalog.v2',
    items: (rows.results || []).map(row => toCatalogItem(row, owner, canManage)),
  });
}

async function createTemplate(request, env, owner, accountId, options = {}) {
  if (!await isPlatformTemplateAdmin(env.DB, owner)) return json({ ok: false, error: 'template_edit_forbidden' }, 403);
  const parsed = await readBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
  const body = parsed.value;
  const kind = clean(body.kind || body.resourceKind);
  const title = clean(body.title);
  if (!TEMPLATE_KINDS.has(kind) || !title || title.length > 160 || !isObject(body.payload)) {
    return json({ ok: false, error: 'template_definition_invalid' }, 400);
  }
  const bucket = await getCreativeTemplateBucket(env.DB);
  if (!bucket) return json({ ok: false, error: 'template_storage_route_unavailable' }, 503);
  const packSlug = slugify(body.packSlug || body.packTitle || 'custom');
  const slug = slugify(body.slug || title);
  const family = familyForKind(kind);
  const key = 'templates/creative/design-canvas/' + family + '/' + packSlug + '/' + slug + '/v1/' + filenameForKind(kind);
  const id = 'tpl_dc_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20);
  const uploaded = await writeVerifiedTemplatePayload(env, accountId, owner, bucket, key, body.payload, options);
  if (uploaded.error) return json({ ok: false, error: uploaded.error }, uploaded.status);
  const tags = Array.isArray(body.tags) ? body.tags.filter(item => typeof item === 'string').slice(0, 40) : [];
  const specs = isObject(body.specs) ? body.specs : {};
  const compatibleApps = Array.isArray(body.compatibleApps) ? body.compatibleApps.filter(item => typeof item === 'string') : ['design-canvas'];
  const result = await env.DB.prepare(
    `INSERT INTO studio_templates (
       id, app_id, resource_kind, pack_slug, pack_title, category, title, description, use_case,
       tags_json, specs_json, payload_bucket_id, payload_r2_key, payload_sha256, payload_schema_uri,
       renderer_key, compatible_apps_json, source_refs_json, version, status, sort_order
     ) VALUES (?, 'design-canvas', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 1, 'active', ?)`,
  ).bind(
    id, kind, packSlug, clean(body.packTitle || packSlug).slice(0, 120), clean(body.category || 'custom').slice(0, 80),
    title, clean(body.description).slice(0, 1000), clean(body.useCase).slice(0, 2000),
    JSON.stringify(tags), JSON.stringify(specs), bucket.id, key, uploaded.hash,
    clean(body.payloadSchemaUri).slice(0, 500) || null, clean(body.renderer).slice(0, 120) || 'design-canvas',
    JSON.stringify(compatibleApps), Number.isInteger(body.sortOrder) ? body.sortOrder : 0,
  ).run();
  if (result.meta?.changes !== 1) return json({ ok: false, error: 'template_catalog_insert_failed' }, 500);
  const row = await getTemplateRow(env.DB, id);
  return json({ ok: true, item: toCatalogItem(row, owner, true) }, 201);
}

async function updateTemplateMetadata(request, env, owner, id) {
  const row = await getTemplateRow(env.DB, id);
  if (!row) return json({ ok: false, error: 'catalog_item_not_found' }, 404);
  if (!canEditRow(row, owner, await isPlatformTemplateAdmin(env.DB, owner))) {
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
  return json({ ok: true, item: toCatalogItem(await getTemplateRow(env.DB, id), owner, true) });
}

async function saveTemplatePayload(request, env, owner, accountId, id, options = {}) {
  const row = await getTemplateRow(env.DB, id);
  if (!row) return json({ ok: false, error: 'catalog_item_not_found' }, 404);
  if (!canEditRow(row, owner, await isPlatformTemplateAdmin(env.DB, owner))) {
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
  const bucket = {
    id: row.payload_bucket_id, bucket_name: row.payload_bucket_name, access_mode: row.payload_access_mode,
    connection_user_id: row.payload_connection_user_id, connection_account_identifier: row.payload_account,
    ownership_type: row.payload_ownership, owner_id: row.payload_owner,
  };
  const uploaded = await writeVerifiedTemplatePayload(env, accountId, owner, bucket, nextKey, body.payload, options);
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
  return json({ ok: true, item: toCatalogItem(updated, owner, true), version: nextVersion });
}

async function archiveTemplate(request, env, owner, id) {
  const row = await getTemplateRow(env.DB, id);
  if (!row) return json({ ok: false, error: 'catalog_item_not_found' }, 404);
  if (!canEditRow(row, owner, await isPlatformTemplateAdmin(env.DB, owner))) {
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
  const prefix = preview ? 'preview_' : 'payload_';
  let object;
  if (row[prefix + 'access_mode'] === 'oauth_api') {
    if (!owner) return json({ ok: false, error: 'unauthorized' }, 401);
    const platform = row[prefix + 'ownership'] === 'platform' && row[prefix + 'owner'] === 'platform';
    if (!platform && row[prefix + 'owner'] !== owner) return json({ ok: false, error: 'payload_not_found' }, 404);
    const connectionOwner = row[prefix + 'connection_user_id'];
    if (!connectionOwner || (!platform && connectionOwner !== owner)) return json({ ok: false, error: 'payload_not_found' }, 404);
    object = await readPluginR2Artifact(env, accountId, row[prefix + 'bucket_name'], row[prefix + 'account'], key, options);
    if (object instanceof Response) return object;
  } else {
    const bucket = bindingFor(env, row[prefix + 'binding_name']);
    if (typeof bucket?.get !== 'function') return json({ ok: false, error: 'payload_not_found' }, 404);
    object = await bucket.get(key);
  }
  if (!object) return json({ ok: false, error: preview ? 'preview_not_found' : 'payload_not_found' }, 404);

  const type = contentTypeFor(key, object.httpMetadata?.contentType);
  if (action === 'payload' && (!requestedVersion || requestedVersion === Number(row.version || 1)) && row.payload_sha256) {
    const bytes = await new Response(object.body).arrayBuffer();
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
  return new Response(object.body, {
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
  if (!env.DB?.prepare) return json({ ok: false, error: 'catalog_unavailable' }, 503);
  const match = BASE.exec(new URL(request.url).pathname);
  if (!match) return json({ ok: false, error: 'route_not_found' }, 404);
  const id = match[1];
  const action = match[2];

  if (request.method === 'GET' && !id) return listCatalog(request, env, owner);
  if (request.method === 'POST' && !id) return createTemplate(request, env, owner, accountId, options);
  if (!id) return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });

  if (request.method === 'GET') {
    const row = await getTemplateRow(env.DB, id);
    const canManage = await isPlatformTemplateAdmin(env.DB, owner);
    if (!row || (row.status && row.status !== 'active' && !canManage)) return json({ ok: false, error: 'catalog_item_not_found' }, 404);
    if (!action) return json({ ok: true, item: toCatalogItem(row, owner, canManage) });
    return readCatalogObject(request, env, owner, accountId, row, action, options);
  }
  if (request.method === 'PATCH' && !action) return updateTemplateMetadata(request, env, owner, id);
  if (request.method === 'PUT' && action === 'payload') return saveTemplatePayload(request, env, owner, accountId, id, options);
  if (request.method === 'DELETE' && !action) return archiveTemplate(request, env, owner, id);
  return json({ ok: false, error: 'method_not_allowed' }, 405, {
    allow: action === 'payload' ? 'GET, PUT' : action ? 'GET' : 'GET, PATCH, DELETE',
  });
}
