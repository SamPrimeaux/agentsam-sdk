import { readOauthR2Artifact } from './work-r2-read.js';
import { CloudflareApiClient } from '@inneranimalmedia/agentsam-connector-cloudflare/api-client';
import {
  deleteCloudflareR2Object,
  listCloudflareR2Objects,
  uploadCloudflareR2Object,
} from '@inneranimalmedia/agentsam-connector-cloudflare/families/media';
import { resolveCloudflareCredential } from '@inneranimalmedia/agentsam-connector-cloudflare/credential';

const BASE = '/api/studio/themes/fonts';
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CATEGORY = new Set(['sans-serif', 'serif', 'display', 'monospace', 'handwriting', 'custom']);
const STYLE = new Set(['normal', 'italic', 'oblique']);
const MAX_VARIANTS = 64;
const MAX_FONT_BYTES = 15 * 1024 * 1024;
const PRIVATE_HEADERS = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
};

const json = (body, status = 200, headers = {}) => Response.json(body, {
  status,
  headers: { ...PRIVATE_HEADERS, ...headers },
});

function parseArray(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function cleanText(value, max = 100) {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
  return cleaned || null;
}

function cleanSlug(value) {
  const slug = slugify(value);
  return SLUG.test(slug) ? slug : null;
}

function validObjectKey(value) {
  if (typeof value !== 'string' || value.length > 1024 || value.startsWith('/') ||
      /[\\\u0000-\u001f\u007f]/.test(value) || value.split('/').includes('..')) return false;
  return value.startsWith('fonts/') && value.split('/').every(part => part && part !== '.' && part !== '..');
}

function validExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function normalizeRange(value) {
  if (typeof value !== 'string' || !/^\d{1,4}\s+\d{1,4}$/.test(value.trim())) return null;
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts[0] < 1 || parts[1] > 1000 || parts[0] > parts[1]) return null;
  return parts[0] + ' ' + parts[1];
}

function normalizeVariant(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('font_variant_invalid');
  const key = typeof input.key === 'string' ? input.key.trim() : '';
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (Boolean(key) === Boolean(url)) throw new Error('font_variant_source_invalid');
  if (key && !validObjectKey(key)) throw new Error('font_object_key_invalid');
  if (url && !validExternalUrl(url)) throw new Error('font_external_url_invalid');

  const subset = cleanSlug(input.subset || 'latin');
  const style = String(input.style || 'normal').toLowerCase();
  const weight = String(input.weight ?? '400').trim();
  if (!subset || !STYLE.has(style)) throw new Error('font_variant_descriptor_invalid');

  let range = null;
  if (input.range !== undefined && input.range !== null && input.range !== '') {
    range = normalizeRange(input.range);
    if (!range) throw new Error('font_variable_range_invalid');
  }
  if (weight === 'wght') {
    if (!range) throw new Error('font_variable_range_invalid');
  } else if (!/^\d{1,4}$/.test(weight) || Number(weight) < 1 || Number(weight) > 1000) {
    throw new Error('font_weight_invalid');
  }

  const variant = {
    ...(key ? { key } : { url }),
    subset,
    weight,
    style,
  };
  if (range) variant.range = range;

  if (input.bytes !== undefined && input.bytes !== null) {
    const bytes = Number(input.bytes);
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('font_variant_bytes_invalid');
    variant.bytes = bytes;
  }
  if (input.sha256 !== undefined && input.sha256 !== null) {
    const hash = String(input.sha256).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('font_variant_hash_invalid');
    variant.sha256 = hash;
  }
  if (input.axes !== undefined) {
    if (!input.axes || typeof input.axes !== 'object' || Array.isArray(input.axes) ||
        Object.keys(input.axes).length > 16) throw new Error('font_axes_invalid');
    const axes = {};
    for (const [axis, raw] of Object.entries(input.axes)) {
      if (!/^[A-Za-z0-9]{4}$/.test(axis)) throw new Error('font_axis_tag_invalid');
      if (typeof raw === 'number' && Number.isFinite(raw)) axes[axis] = raw;
      else if (Array.isArray(raw) && raw.length === 2 && raw.every(v => typeof v === 'number' && Number.isFinite(v)) && raw[0] <= raw[1]) {
        axes[axis] = [raw[0], raw[1]];
      } else throw new Error('font_axis_value_invalid');
    }
    variant.axes = axes;
  }
  return variant;
}

function normalizeVariants(input, source) {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_VARIANTS) {
    throw new Error('font_variants_required');
  }
  const variants = input.map(normalizeVariant);
  const keys = new Set();
  for (const variant of variants) {
    if (source === 'external' && !variant.url) throw new Error('font_external_variant_required');
    if (source === 'upload' && !variant.key) throw new Error('font_r2_variant_required');
    const identity = [variant.subset, variant.weight, variant.style].join('|');
    if (keys.has(identity)) throw new Error('font_variant_duplicate');
    keys.add(identity);
  }
  return variants;
}

function isVariable(variants) {
  return variants.some(variant => variant.weight === 'wght' || Boolean(variant.range));
}

function defaultSubset(variants) {
  const subsets = [...new Set(variants.map(variant => variant.subset).filter(Boolean))];
  return subsets.includes('latin') ? 'latin' : (subsets[0] || 'latin');
}

function unique(values) {
  return [...new Set(values.filter(value => value !== undefined && value !== null && value !== ''))];
}

function publicObjectUrl(row, key) {
  if (!key || row?.bucket_name !== 'theme-store' ||
      row?.ownership_type !== 'platform' || row?.owner_id !== 'platform' ||
      Number(row?.public_access) !== 1 || Number(row?.cors_enabled) !== 1) return null;
  const domain = String(row.custom_domain || '').trim();
  if (!domain) return null;
  try {
    const base = new URL(domain.includes('://') ? domain : 'https://' + domain);
    if (base.protocol !== 'https:' || base.username || base.password ||
        base.pathname !== '/' || base.search || base.hash) return null;
    const objectPath = key.split('/').map(segment => encodeURIComponent(segment)).join('/');
    return new URL(objectPath, base).toString();
  } catch {
    return null;
  }
}

function summary(row, origin, basePath = BASE) {
  const variants = parseArray(row.variants_json);
  const subset = defaultSubset(variants);
  return {
    id: row.id,
    slug: row.slug,
    family: row.family,
    category: row.category,
    source: row.source,
    variable: Boolean(row.variable),
    license: row.license || null,
    weights: unique(variants.map(variant => variant.range || variant.weight)),
    styles: unique(variants.map(variant => variant.style)),
    subsets: unique(variants.map(variant => variant.subset)),
    defaultSubset: subset,
    variantCount: variants.length,
    previewCssUrl: new URL(basePath + '/' + encodeURIComponent(row.slug) + '.css?subset=' + encodeURIComponent(subset), origin).toString(),
    accountOwned: Boolean(row.account_id),
    updatedAt: row.updated_at || null,
  };
}

function detail(row, origin, basePath = BASE) {
  const item = summary(row, origin, basePath);
  const variants = parseArray(row.variants_json).map((variant, index) => ({
    subset: variant.subset || 'latin',
    weight: variant.weight || '400',
    ...(variant.range ? { range: variant.range } : {}),
    style: variant.style || 'normal',
    ...(variant.bytes !== undefined ? { bytes: variant.bytes } : {}),
    ...(variant.sha256 ? { sha256: variant.sha256 } : {}),
    ...(variant.axes ? { axes: variant.axes } : {}),
    url: variant.url || publicObjectUrl(row, variant.key) ||
      new URL(basePath + '/' + encodeURIComponent(row.slug) + '/files/' + index, origin).toString(),
  }));
  return { ...item, variants };
}

async function accountExists(DB, accountId) {
  if (!accountId) return false;
  return Boolean(await DB.prepare(
    "SELECT id FROM accounts WHERE id = ? AND status = 'active' LIMIT 1",
  ).bind(accountId).first());
}


async function syncPlatformCatalog(request, env, accountId, options = {}) {
  if (!accountId) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!mutationAllowed(request, new URL(request.url))) return json({ ok: false, error: 'origin_not_allowed' }, 403);
  const admin = await env.DB.prepare(
    "SELECT is_superadmin FROM auth_users WHERE id = ? AND status = 'active' LIMIT 1",
  ).bind(accountId).first();
  if (Number(admin?.is_superadmin) !== 1) return json({ ok: false, error: 'font_catalog_sync_forbidden' }, 403);

  const bucketRow = await env.DB.prepare(
    "SELECT * FROM r2_buckets WHERE bucket_name = 'theme-store' AND ownership_type = 'platform' AND owner_id = 'platform' AND is_active = 1 LIMIT 1",
  ).first();
  if (!bucketRow?.id) return json({ ok: false, error: 'font_catalog_bucket_not_registered' }, 503);
  if (bucketRow.access_mode !== 'oauth_api' || !bucketRow.connection_user_id ||
      !bucketRow.connection_account_identifier) {
    return json({ ok: false, error: 'font_storage_connection_required' }, 503);
  }

  const manifestObject = await readOauthR2Artifact(
    env,
    bucketRow.connection_user_id,
    {
      r2_bucket: bucketRow.bucket_name,
      metadata_json: JSON.stringify({ cloudflare_account_id: bucketRow.connection_account_identifier }),
    },
    'fonts/manifest.json',
    bucketRow.connection_account_identifier,
    options.r2Options || {},
  );
  if (manifestObject instanceof Response) {
    const failure = await manifestObject.json().catch(() => ({}));
    const code = manifestObject.status === 404 ? 'font_manifest_not_found'
      : failure.error || 'font_manifest_read_failed';
    return json({ ok: false, error: code }, manifestObject.status);
  }
  if (!manifestObject?.body) return json({ ok: false, error: 'font_manifest_not_found' }, 404);
  const manifestText = await new Response(manifestObject.body).text();
  let manifest;
  try { manifest = JSON.parse(manifestText); }
  catch { return json({ ok: false, error: 'font_manifest_invalid_json' }, 422); }

  const families = manifest?.families;
  if (!Array.isArray(families) || families.length < 1 || families.length > 900) {
    return json({ ok: false, error: 'font_manifest_families_invalid' }, 422);
  }

  const statements = [];
  const slugs = [];
  let variantCount = 0;
  let variableCount = 0;
  try {
    for (const family of families) {
      const slug = cleanSlug(family?.id);
      const familyName = cleanText(family?.family, 100);
      if (!slug || !familyName || slugs.includes(slug)) throw new Error('font_manifest_family_invalid');
      const category = validateCategory(family.category);
      if (!Array.isArray(family.files) || family.files.length < 1 || family.files.length > MAX_VARIANTS) {
        throw new Error('font_manifest_variants_invalid');
      }
      const isFamilyVariable = Boolean(family.variable);
      let range = null;
      if (isFamilyVariable) {
        const weights = Array.isArray(family.weights) ? family.weights.map(Number).filter(Number.isFinite) : [];
        if (!weights.length) throw new Error('font_manifest_variable_range_missing');
        const minWeight = Math.min(...weights);
        const maxWeight = Math.max(...weights);
        if (minWeight < maxWeight) range = minWeight + ' ' + maxWeight;
      }
      const hasWghtFile = family.files.some(file => String(file.weight) === 'wght');
      const numericWeights = new Set(family.files.map(file => String(file.weight)).filter(value => /^\d+$/.test(value)));
      const applyRangeToNumericFile = Boolean(range && !hasWghtFile && numericWeights.size === 1);
      const variants = family.files.map(file => {
        if (!file || typeof file !== 'object' || !validObjectKey(file.key) ||
            !file.key.startsWith('fonts/' + slug + '/') || !file.sha256 || !Number(file.bytes)) {
          throw new Error('font_manifest_variant_invalid');
        }
        return normalizeVariant({
          key: file.key,
          subset: file.subset,
          weight: file.weight,
          style: file.style,
          bytes: file.bytes,
          sha256: file.sha256,
          ...(range && (String(file.weight) === 'wght' || applyRangeToNumericFile) ? { range } : {}),
        });
      });
      const licenseKey = family.license_key || null;
      if (licenseKey && (!validObjectKey(licenseKey) || !licenseKey.startsWith('fonts/' + slug + '/'))) {
        throw new Error('font_manifest_license_key_invalid');
      }
      const id = 'fnt_' + slug;
      slugs.push(slug);
      variantCount += variants.length;
      if (isFamilyVariable) variableCount += 1;
      statements.push(env.DB.prepare(
        'INSERT INTO fonts (id, account_id, slug, family, category, source, bucket_id, variable, variants_json, license, license_key, is_active) ' +
        "VALUES (?, NULL, ?, ?, ?, 'fontsource', ?, ?, ?, ?, ?, 1) " +
        'ON CONFLICT(id) DO UPDATE SET family = excluded.family, category = excluded.category, source = excluded.source, ' +
        'bucket_id = excluded.bucket_id, variable = excluded.variable, variants_json = excluded.variants_json, ' +
        "license = excluded.license, license_key = excluded.license_key, is_active = 1, updated_at = datetime('now') " +
        'WHERE fonts.account_id IS NULL',
      ).bind(id, slug, familyName, category, bucketRow.id, isFamilyVariable ? 1 : 0,
        JSON.stringify(variants), cleanText(family.license, 120), licenseKey));
    }
  } catch (error) {
    return json({ ok: false, error: String(error?.message || 'font_manifest_invalid') }, 422);
  }
  if (variantCount > 5000) return json({ ok: false, error: 'font_manifest_too_large' }, 413);

  for (let offset = 0; offset < statements.length; offset += 50) {
    await env.DB.batch(statements.slice(offset, offset + 50));
  }
  const placeholders = slugs.map(() => '?').join(',');
  await env.DB.prepare(
    "UPDATE fonts SET is_active = 0, updated_at = datetime('now') " +
    "WHERE account_id IS NULL AND source = 'fontsource' AND slug NOT IN (" + placeholders + ")",
  ).bind(...slugs).run();

  return json({
    ok: true,
    source: 'r2-manifest',
    manifestUpdatedAt: manifest.updated_at || null,
    families: families.length,
    variants: variantCount,
    variableFamilies: variableCount,
  });
}

async function getFontRow(DB, slug, accountId) {
  return DB.prepare(
    'SELECT f.*, b.bucket_name, b.custom_domain, b.public_dev_url, b.access_mode, b.public_access, b.cors_enabled, ' +
    'b.connection_user_id, b.connection_account_identifier, b.ownership_type, b.owner_id ' +
    'FROM fonts f LEFT JOIN r2_buckets b ON b.id = f.bucket_id ' +
    'WHERE f.slug = ? AND f.is_active = 1 AND (f.account_id IS NULL OR f.account_id = ?) ' +
    'ORDER BY CASE WHEN f.account_id = ? THEN 0 ELSE 1 END LIMIT 1',
  ).bind(slug, accountId, accountId).first();
}

async function getOwnedFont(DB, slug, accountId) {
  return DB.prepare(
    'SELECT f.*, b.bucket_name, b.custom_domain, b.public_dev_url, b.access_mode, b.public_access, b.cors_enabled, ' +
    'b.connection_user_id, b.connection_account_identifier, b.ownership_type, b.owner_id ' +
    'FROM fonts f LEFT JOIN r2_buckets b ON b.id = f.bucket_id ' +
    'WHERE f.slug = ? AND f.account_id = ? LIMIT 1',
  ).bind(slug, accountId).first();
}

async function getBucket(DB, bucketId) {
  return DB.prepare(
    'SELECT * FROM r2_buckets WHERE id = ? AND is_active = 1 LIMIT 1',
  ).bind(bucketId).first();
}

async function ownedBucket(DB, bucketId, accountId, keys = []) {
  const bucket = await getBucket(DB, bucketId);
  if (!bucket) throw new Error('font_bucket_not_found');
  if (bucket.access_mode !== 'oauth_api') throw new Error('font_bucket_oauth_required');
  if (!bucket.connection_user_id ||
      !/^[a-f0-9]{32}$/i.test(String(bucket.connection_account_identifier || ''))) {
    throw new Error('font_storage_connection_required');
  }
  if (bucket.ownership_type === 'platform' && bucket.owner_id === 'platform') {
    if (bucket.bucket_name !== 'theme-store') throw new Error('font_bucket_not_owned');
    const prefix = 'fonts/uploads/' + accountId + '/';
    if (keys.some(key => !key.startsWith(prefix))) throw new Error('font_object_key_scope_invalid');
    return bucket;
  }
  if (bucket.ownership_type !== 'user' || bucket.owner_id !== accountId) {
    throw new Error('font_bucket_not_owned');
  }
  if (keys.some(key => !key.startsWith('fonts/'))) throw new Error('font_object_key_scope_invalid');
  return bucket;
}

async function oauthR2Access(env, bucketRow, requiredScope, options = {}) {
  const r2Options = options.r2Options || options;
  if (bucketRow?.access_mode !== 'oauth_api') {
    return { error: 'font_bucket_oauth_required', status: 409 };
  }
  const ownerId = String(bucketRow.connection_user_id || '').trim();
  const accountId = String(bucketRow.connection_account_identifier || '').trim();
  if (!ownerId || !/^[a-f0-9]{32}$/i.test(accountId)) {
    return { error: 'font_storage_connection_required', status: 401 };
  }

  const fetchImpl = r2Options.fetchImpl || fetch;
  const resolveCredential = r2Options.resolveCredential || resolveCloudflareCredential;
  let credential;
  try {
    credential = await resolveCredential({
      env,
      ownerId,
      authMode: 'oauth',
      explicitAccountId: accountId,
      fetchImpl,
    });
  } catch {
    return { error: 'font_storage_reconnect_required', status: 401 };
  }
  if (credential?.status !== 'ready' || !credential.bearerToken || credential.accountId !== accountId) {
    return { error: 'font_storage_reconnect_required', status: 401 };
  }
  const grantedScopes = Array.isArray(credential.grantedScopes) ? credential.grantedScopes : [];
  if (!grantedScopes.includes(requiredScope)) {
    return { error: 'font_storage_permission_missing', status: 403 };
  }

  return {
    client: new CloudflareApiClient({
      apiToken: credential.bearerToken,
      accountId,
      authSource: 'oauth',
      connectionId: credential.connectionId || null,
      grantedScopes,
      capabilityId: 'cloudflare.r2',
      fetchImpl,
      env: {},
    }),
    accountId,
  };
}

async function readR2Object(env, row, variant, options = {}) {
  if (!variant.key) return null;
  if (row.access_mode !== 'oauth_api' || !row.bucket_name) {
    return Response.json({ ok: false, error: 'font_bucket_oauth_required' }, { status: 409 });
  }
  if (!row.connection_user_id) {
    return Response.json({ ok: false, error: 'font_storage_connection_required' }, { status: 401 });
  }
  return readOauthR2Artifact(env, row.connection_user_id, {
    r2_bucket: row.bucket_name,
    metadata_json: JSON.stringify({ cloudflare_account_id: row.connection_account_identifier || '' }),
  }, variant.key, row.connection_account_identifier || '', options);
}

function formatForFont(keyOrUrl) {
  const path = String(keyOrUrl || '').split('?')[0].toLowerCase();
  if (path.endsWith('.woff2')) return 'woff2';
  if (path.endsWith('.woff')) return 'woff';
  if (path.endsWith('.ttf')) return 'truetype';
  if (path.endsWith('.otf')) return 'opentype';
  return 'woff2';
}

function contentTypeForFont(keyOrUrl) {
  const path = String(keyOrUrl || '').split('?')[0].toLowerCase();
  if (path.endsWith('.woff2')) return 'font/woff2';
  if (path.endsWith('.woff')) return 'font/woff';
  if (path.endsWith('.ttf')) return 'font/ttf';
  if (path.endsWith('.otf')) return 'font/otf';
  return 'application/octet-stream';
}

function cssFamily(value) {
  return '"' + String(value || 'Custom Font').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '') + '"';
}

function cssFor(row, requestUrl, subset, basePath = BASE) {
  const variants = parseArray(row.variants_json);
  const selectedSubset = subset || defaultSubset(variants);
  const rules = [];
  variants.forEach((variant, index) => {
    if (variant.subset && variant.subset !== selectedSubset) return;
    const sourceUrl = variant.url || publicObjectUrl(row, variant.key) ||
      new URL(basePath + '/' + encodeURIComponent(row.slug) + '/files/' + index, requestUrl).toString();
    const format = formatForFont(variant.url || variant.key);
    const weight = variant.range || variant.weight || '400';
    const style = STYLE.has(variant.style) ? variant.style : 'normal';
    rules.push(
      '@font-face{' +
      'font-family:' + cssFamily(row.family) + ';' +
      'font-style:' + style + ';' +
      'font-weight:' + weight + ';' +
      'font-display:swap;' +
      'src:url(' + JSON.stringify(sourceUrl) + ') format(' + JSON.stringify(format) + ');' +
      '}',
    );
  });
  return rules.join('\n');
}

function mutationAllowed(request, url) {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return false;
  return request.headers.get('sec-fetch-site') !== 'cross-site';
}

async function readJsonObject(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new Error('json_content_type_required');
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('json_object_required');
  return body;
}

function validateCategory(value) {
  const category = String(value || 'custom').toLowerCase();
  if (!CATEGORY.has(category)) throw new Error('font_category_invalid');
  return category;
}

async function listFonts(request, env, accountId, basePath = BASE) {
  const params = new URL(request.url).searchParams;
  const category = params.get('category') || '';
  const search = (params.get('q') || '').trim().slice(0, 100);
  const cursor = params.get('cursor') || '';
  const limit = Math.min(100, Math.max(1, Number.parseInt(params.get('limit') || '10', 10) || 10));
  const rows = await env.DB.prepare(
    'SELECT * FROM (' +
      'SELECT f.*, b.bucket_name, b.custom_domain, b.public_dev_url, ' +
      'ROW_NUMBER() OVER (PARTITION BY f.slug ORDER BY CASE WHEN f.account_id = ? THEN 0 ELSE 1 END) AS scope_rank ' +
      'FROM fonts f LEFT JOIN r2_buckets b ON b.id = f.bucket_id ' +
      'WHERE f.is_active = 1 AND (f.account_id IS NULL OR f.account_id = ?) ' +
      'AND (? = \'\' OR f.category = ?) ' +
      'AND (? = \'\' OR lower(f.family) LIKE \'%\' || lower(?) || \'%\' OR lower(f.slug) LIKE \'%\' || lower(?) || \'%\') ' +
      'AND (? = \'\' OR f.slug > ?)' +
    ') WHERE scope_rank = 1 ORDER BY slug COLLATE NOCASE LIMIT ?',
  ).bind(accountId, accountId, category, category, search, search, search, cursor, cursor, limit + 1).all();
  const result = rows.results || [];
  const hasMore = result.length > limit;
  const items = result.slice(0, limit).map(row => summary(row, request.url, basePath));
  return json({
    ok: true,
    schema: 'agentsam.font-catalog.v1',
    items,
    page: {
      limit,
      nextCursor: hasMore && items.length ? items[items.length - 1].slug : null,
      hasMore,
    },
  });
}

async function getFont(request, env, accountId, slug, basePath = BASE) {
  const row = await getFontRow(env.DB, slug, accountId);
  if (!row) return json({ ok: false, error: 'font_not_found' }, 404);
  return json({ ok: true, font: detail(row, request.url, basePath) });
}

async function getFontCss(request, env, accountId, slug, basePath = BASE) {
  const row = await getFontRow(env.DB, slug, accountId);
  if (!row) return json({ ok: false, error: 'font_not_found' }, 404);
  const params = new URL(request.url).searchParams;
  const variants = parseArray(row.variants_json);
  const subset = params.get('subset') || defaultSubset(variants);
  if (!variants.some(variant => !variant.subset || variant.subset === subset)) {
    return json({ ok: false, error: 'font_subset_not_found' }, 404);
  }
  const css = cssFor(row, request.url, subset, basePath);
  const isPlatform = !row.account_id;
  return new Response(css, {
    headers: {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': isPlatform ? 'public, max-age=300, stale-while-revalidate=86400' : 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

async function getFontFile(request, env, accountId, slug, index, options) {
  const row = await getFontRow(env.DB, slug, accountId);
  if (!row) return json({ ok: false, error: 'font_not_found' }, 404);
  const variants = parseArray(row.variants_json);
  const variant = variants[index];
  if (!variant?.key) return json({ ok: false, error: 'font_file_not_found' }, 404);
  const result = await readR2Object(env, row, variant, options);
  if (result instanceof Response) return result;
  if (!result?.body) return json({ ok: false, error: 'font_file_not_found' }, 404);

  const headers = new Headers();
  if (typeof result.writeHttpMetadata === 'function') result.writeHttpMetadata(headers);
  headers.set('content-type', contentTypeForFont(variant.key));
  headers.set('content-disposition', 'inline');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('cache-control', row.account_id ? 'private, max-age=31536000, immutable' : 'public, max-age=31536000, immutable');
  if (result.httpEtag) headers.set('etag', result.httpEtag);
  return new Response(result.body, { headers });
}

async function listObjects(request, env, accountId, options = {}) {
  if (!accountId) return json({ ok: false, error: 'unauthorized' }, 401);
  const params = new URL(request.url).searchParams;
  const bucketId = params.get('bucket_id') || 'r2_platform_theme_store';
  const bucketRow = await getBucket(env.DB, bucketId);
  if (!bucketRow) return json({ ok: false, error: 'font_bucket_not_found' }, 404);

  let prefix = params.get('prefix') || '';
  if (bucketRow.ownership_type === 'platform' && bucketRow.owner_id === 'platform' && bucketRow.bucket_name === 'theme-store') {
    const ownPrefix = 'fonts/uploads/' + accountId + '/';
    if (prefix && !prefix.startsWith(ownPrefix)) return json({ ok: false, error: 'font_object_prefix_not_owned' }, 403);
    prefix = ownPrefix;
  } else if (bucketRow.ownership_type !== 'user' || bucketRow.owner_id !== accountId) {
    return json({ ok: false, error: 'font_bucket_not_owned' }, 403);
  } else if (prefix && !prefix.startsWith('fonts/')) {
    return json({ ok: false, error: 'font_object_prefix_invalid' }, 400);
  }

  const access = await oauthR2Access(env, bucketRow, 'workers-r2-bucket-item.read', options);
  if (access.error) return json({ ok: false, error: access.error }, access.status);
  const limit = Math.min(1000, Math.max(1, Number.parseInt(params.get('limit') || '100', 10) || 100));
  const cursor = params.get('cursor') || undefined;
  const result = await listCloudflareR2Objects(access.client, bucketRow.bucket_name, {
    prefix,
    delimiter: '/',
    jurisdiction: bucketRow.jurisdiction || 'default',
    perPage: limit,
    ...(cursor ? { cursor } : {}),
  });
  return json({
    ok: true,
    bucketId,
    prefix,
    items: (result.objects || []).map(object => {
      const uploaded = object.uploaded ? new Date(object.uploaded) : null;
      return {
        key: object.key,
        size: object.size,
        uploadedAt: uploaded && Number.isFinite(uploaded.getTime()) ? uploaded.toISOString() : null,
        etag: object.etag || null,
        contentType: object.http_metadata?.contentType || object.http_metadata?.content_type || null,
      };
    }),
    page: { truncated: Boolean(result.truncated), cursor: result.truncated ? result.cursor || null : null },
  });
}

async function validateFontInput(DB, accountId, body, existing = null) {
  const family = cleanText(body.family ?? existing?.family, 100);
  if (!family) throw new Error('font_family_required');
  const slug = cleanSlug(body.slug ?? existing?.slug ?? family);
  if (!slug) throw new Error('font_slug_invalid');

  const category = validateCategory(body.category ?? existing?.category ?? 'custom');
  const license = body.license === undefined ? (existing?.license || null) : cleanText(body.license, 120);
  const variantsInput = body.variants === undefined ? parseArray(existing?.variants_json) : body.variants;
  if (!variantsInput.length) throw new Error('font_variants_required');

  const hasUrl = variantsInput.some(variant => variant?.url);
  const source = hasUrl ? 'external' : 'upload';
  const variants = normalizeVariants(variantsInput, source);
  let bucketId = null;
  if (source === 'upload') {
    bucketId = body.bucket_id || existing?.bucket_id || null;
    if (!bucketId) throw new Error('font_bucket_required');
    await ownedBucket(DB, bucketId, accountId, variants.map(variant => variant.key));
  }
  if (source === 'external' && variants.some(variant => variant.key)) {
    throw new Error('font_variant_source_mixed');
  }
  const variableInput = body.variable === undefined ? Boolean(existing?.variable) : body.variable;
  if (![true, false, 1, 0, 'true', 'false'].includes(variableInput)) throw new Error('font_variable_flag_invalid');
  const variable = isVariable(variants) || variableInput === true || variableInput === 1 || variableInput === 'true';
  return { family, slug, category, source, bucketId, license, variants, variable };
}

async function createFont(request, env, accountId, basePath = BASE) {
  if (!accountId) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!mutationAllowed(request, new URL(request.url))) return json({ ok: false, error: 'origin_not_allowed' }, 403);
  if (!(await accountExists(env.DB, accountId))) return json({ ok: false, error: 'account_not_found' }, 403);
  const body = await readJsonObject(request);
  const input = await validateFontInput(env.DB, accountId, body);
  const existing = await getOwnedFont(env.DB, input.slug, accountId);
  if (existing) return json({ ok: false, error: 'font_already_exists' }, 409);
  const id = 'fnt_' + crypto.randomUUID().replaceAll('-', '');
  await env.DB.prepare(
    'INSERT INTO fonts (id, account_id, slug, family, category, source, bucket_id, variable, variants_json, license) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, accountId, input.slug, input.family, input.category, input.source, input.bucketId,
    input.variable ? 1 : 0, JSON.stringify(input.variants), input.license).run();
  const row = await getOwnedFont(env.DB, input.slug, accountId);
  return json({ ok: true, font: detail(row, request.url, basePath) }, 201);
}

async function updateFont(request, env, accountId, slug, basePath = BASE) {
  if (!accountId) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!mutationAllowed(request, new URL(request.url))) return json({ ok: false, error: 'origin_not_allowed' }, 403);
  if (!(await accountExists(env.DB, accountId))) return json({ ok: false, error: 'account_not_found' }, 403);
  const existing = await getOwnedFont(env.DB, slug, accountId);
  if (!existing) {
    const platform = await env.DB.prepare(
      'SELECT id FROM fonts WHERE slug = ? AND account_id IS NULL LIMIT 1',
    ).bind(slug).first();
    return platform
      ? json({ ok: false, error: 'platform_font_read_only' }, 403)
      : json({ ok: false, error: 'font_not_found' }, 404);
  }
  const body = await readJsonObject(request);
  if (body.slug !== undefined && cleanSlug(body.slug) !== slug) return json({ ok: false, error: 'font_slug_immutable' }, 400);
  const input = await validateFontInput(env.DB, accountId, { ...body, slug }, existing);
  const isActive = body.is_active === undefined ? Number(existing.is_active) : (body.is_active === true || body.is_active === 1 ? 1 : body.is_active === false || body.is_active === 0 ? 0 : null);
  if (isActive === null) return json({ ok: false, error: 'font_active_flag_invalid' }, 400);
  await env.DB.prepare(
    'UPDATE fonts SET family = ?, category = ?, source = ?, bucket_id = ?, variable = ?, variants_json = ?, ' +
    'license = ?, is_active = ?, updated_at = datetime(\'now\') WHERE id = ? AND account_id = ?',
  ).bind(input.family, input.category, input.source, input.bucketId, input.variable ? 1 : 0,
    JSON.stringify(input.variants), input.license, isActive, existing.id, accountId).run();
  const row = await getOwnedFont(env.DB, slug, accountId);
  return json({ ok: true, font: detail(row, request.url, basePath) });
}

async function deleteFont(request, env, accountId, slug, options = {}) {
  if (!accountId) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!mutationAllowed(request, new URL(request.url))) return json({ ok: false, error: 'origin_not_allowed' }, 403);
  if (!(await accountExists(env.DB, accountId))) return json({ ok: false, error: 'account_not_found' }, 403);
  const row = await getOwnedFont(env.DB, slug, accountId);
  if (!row) {
    const platform = await env.DB.prepare(
      'SELECT id FROM fonts WHERE slug = ? AND account_id IS NULL LIMIT 1',
    ).bind(slug).first();
    return platform
      ? json({ ok: false, error: 'platform_font_read_only' }, 403)
      : json({ ok: false, error: 'font_not_found' }, 404);
  }
  const variants = parseArray(row.variants_json);
  const keys = variants.map(variant => variant.key).filter(Boolean);
  const purge = new URL(request.url).searchParams.get('purge') === 'true';
  if (purge && keys.length) {
    const bucketRow = await getBucket(env.DB, row.bucket_id);
    if (!bucketRow) return json({ ok: false, error: 'font_bucket_not_found' }, 404);
    try {
      await ownedBucket(env.DB, bucketRow.id, accountId, keys);
    } catch (error) {
      return json({ ok: false, error: String(error?.message || 'font_bucket_not_owned') }, 403);
    }
    const access = await oauthR2Access(env, bucketRow, 'workers-r2-bucket-item.write', options);
    if (access.error) return json({ ok: false, error: access.error }, access.status);
    for (const key of keys) {
      await deleteCloudflareR2Object(access.client, bucketRow.bucket_name, key);
    }
  }
  await env.DB.prepare('DELETE FROM fonts WHERE id = ? AND account_id = ?').bind(row.id, accountId).run();
  return json({ ok: true, deleted: true, objectsRetained: Boolean(keys.length && !purge) });
}

async function uploadFont(request, env, accountId, basePath = BASE, options = {}) {
  if (!accountId) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!mutationAllowed(request, new URL(request.url))) return json({ ok: false, error: 'origin_not_allowed' }, 403);
  if (!(await accountExists(env.DB, accountId))) return json({ ok: false, error: 'account_not_found' }, 403);
  const form = await request.formData().catch(() => null);
  if (!form) return json({ ok: false, error: 'multipart_form_required' }, 400);
  const file = form.get('file');
  if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size)) {
    return json({ ok: false, error: 'font_file_required' }, 400);
  }
  if (file.size < 1 || file.size > MAX_FONT_BYTES) return json({ ok: false, error: 'font_file_size_invalid' }, 413);

  const filename = String(file.name || 'font.woff2');
  const extension = (filename.split('.').pop() || '').toLowerCase();
  const mimeByExtension = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
  const contentType = mimeByExtension[extension];
  if (!contentType) return json({ ok: false, error: 'font_file_type_unsupported' }, 415);

  const family = cleanText(form.get('family'), 100);
  const slug = cleanSlug(form.get('slug') || family || '');
  if (!family || !slug) return json({ ok: false, error: 'font_family_or_slug_invalid' }, 400);
  const category = validateCategory(form.get('category') || 'custom');
  const style = String(form.get('style') || 'normal').toLowerCase();
  if (!STYLE.has(style)) return json({ ok: false, error: 'font_style_invalid' }, 400);
  const subset = cleanSlug(form.get('subset') || 'latin');
  if (!subset) return json({ ok: false, error: 'font_subset_invalid' }, 400);
  const variable = String(form.get('variable') || '').toLowerCase() === 'true';
  const rangeInput = String(form.get('range') || '').trim();
  const range = rangeInput ? normalizeRange(rangeInput) : null;
  if (rangeInput && !range) return json({ ok: false, error: 'font_variable_range_invalid' }, 400);
  const weight = String(form.get('weight') || (variable && range ? 'wght' : '400')).trim();
  if (weight === 'wght' && !range) return json({ ok: false, error: 'font_variable_range_invalid' }, 400);
  if (weight !== 'wght' && (!/^\d{1,4}$/.test(weight) || Number(weight) < 1 || Number(weight) > 1000)) {
    return json({ ok: false, error: 'font_weight_invalid' }, 400);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  const key = 'fonts/uploads/' + accountId + '/' + slug + '/' + subset + '-' + weight + '-' + style + '.' + hash.slice(0, 16) + '.' + extension;
  const bucketId = String(form.get('bucket_id') || 'r2_platform_theme_store');
  const bucketRow = await getBucket(env.DB, bucketId);
  if (!bucketRow) return json({ ok: false, error: 'font_upload_bucket_not_registered' }, 404);
  try {
    await ownedBucket(env.DB, bucketRow.id, accountId, [key]);
  } catch (error) {
    return json({ ok: false, error: String(error?.message || 'font_bucket_not_owned') }, 403);
  }
  const access = await oauthR2Access(env, bucketRow, 'workers-r2-bucket-item.write', options);
  if (access.error) return json({ ok: false, error: access.error }, access.status);

  const existing = await getOwnedFont(env.DB, slug, accountId);
  if (existing && (existing.source !== 'upload' || existing.bucket_id !== bucketRow.id)) {
    return json({ ok: false, error: 'font_storage_conflict' }, 409);
  }
  const priorVariants = parseArray(existing?.variants_json);
  const prior = priorVariants.find(variant => variant.subset === subset && variant.weight === weight && variant.style === style);
  const nextVariant = { key, subset, weight, style, bytes: file.size, sha256: hash, ...(range ? { range } : {}) };
  const variants = [...priorVariants.filter(variant => !(variant.subset === subset && variant.weight === weight && variant.style === style)), nextVariant];
  const variableFlag = Boolean(existing?.variable || variable || range);

  await uploadCloudflareR2Object(
    access.client,
    bucketRow.bucket_name,
    key,
    Buffer.from(bytes),
    {
      contentType,
      cacheControl: 'public, max-age=31536000, immutable',
      size: file.size,
    },
  );

  try {
    if (existing) {
      await env.DB.prepare(
        'UPDATE fonts SET family = ?, category = ?, variable = ?, variants_json = ?, license = ?, is_active = 1, updated_at = datetime(\'now\') WHERE id = ? AND account_id = ?',
      ).bind(family, category, variableFlag ? 1 : 0, JSON.stringify(variants),
        cleanText(form.get('license'), 120), existing.id, accountId).run();
    } else {
      await env.DB.prepare(
        'INSERT INTO fonts (id, account_id, slug, family, category, source, bucket_id, variable, variants_json, license) ' +
        'VALUES (?, ?, ?, ?, ?, \'upload\', ?, ?, ?, ?)',
      ).bind('fnt_' + crypto.randomUUID().replaceAll('-', ''), accountId, slug, family, category,
        bucketRow.id, variableFlag ? 1 : 0, JSON.stringify(variants), cleanText(form.get('license'), 120)).run();
    }
  } catch (error) {
    await deleteCloudflareR2Object(access.client, bucketRow.bucket_name, key).catch(() => {});
    throw error;
  }

  if (prior?.key && prior.key !== key) {
    await deleteCloudflareR2Object(access.client, bucketRow.bucket_name, prior.key).catch(() => {});
  }
  const row = await getOwnedFont(env.DB, slug, accountId);
  return json({ ok: true, font: detail(row, request.url, basePath) }, existing ? 200 : 201);
}

export async function handleFontCatalogRequest(request, env, accountId, options = {}) {
  if (!env.DB?.prepare) return json({ ok: false, error: 'font_catalog_unavailable' }, 503);
  const url = new URL(request.url);
  const basePath = String(options.basePath || BASE).replace(/\/+$/, '') || BASE;
  const path = url.pathname.replace(/\/+$/, '') || basePath;
  const relativePath = path.startsWith(basePath) ? path.slice(basePath.length) : '';

  try {
    if (path === basePath && request.method === 'GET') return await listFonts(request, env, accountId, basePath);
    if (path === basePath && request.method === 'POST') return await createFont(request, env, accountId, basePath);
    if (path === basePath + '/sync' && request.method === 'POST') return await syncPlatformCatalog(request, env, accountId, options);
    if (path === basePath + '/upload' && request.method === 'POST') return await uploadFont(request, env, accountId, basePath, options);
    if (path === basePath + '/objects' && request.method === 'GET') return await listObjects(request, env, accountId, options);

    const fileMatch = relativePath.match(/^\/([a-z0-9-]+)\/files\/(\d+)$/);
    if (fileMatch && request.method === 'GET') {
      return await getFontFile(request, env, accountId, fileMatch[1], Number(fileMatch[2]), options.r2Options || {});
    }

    const cssMatch = relativePath.match(/^\/([a-z0-9-]+)\.css$/);
    if (cssMatch && request.method === 'GET') return await getFontCss(request, env, accountId, cssMatch[1], basePath);

    const slugMatch = relativePath.match(/^\/([a-z0-9-]+)$/);
    if (slugMatch) {
      if (request.method === 'GET') return await getFont(request, env, accountId, slugMatch[1], basePath);
      if (request.method === 'PATCH') return await updateFont(request, env, accountId, slugMatch[1], basePath);
      if (request.method === 'DELETE') return await deleteFont(request, env, accountId, slugMatch[1], options);
    }
    return json({ ok: false, error: 'font_route_not_found' }, 404);
  } catch (error) {
    const providerStatus = Number(error?.httpStatus || 0);
    if (providerStatus === 401 || providerStatus === 403) {
      return json({ ok: false, error: providerStatus === 403 ? 'font_storage_permission_denied' : 'font_storage_reconnect_required' }, providerStatus);
    }
    if (providerStatus === 404) return json({ ok: false, error: 'font_storage_object_not_found' }, 404);
    const code = String(error?.message || 'font_catalog_unavailable');
    const known = new Set([
      'json_content_type_required', 'json_object_required', 'font_variant_invalid',
      'font_variant_source_invalid', 'font_object_key_invalid', 'font_external_url_invalid',
      'font_variant_descriptor_invalid', 'font_variable_range_invalid', 'font_weight_invalid', 'font_variable_flag_invalid',
      'font_variant_bytes_invalid', 'font_variant_hash_invalid', 'font_axes_invalid',
      'font_axis_tag_invalid', 'font_axis_value_invalid', 'font_variants_required',
      'font_external_variant_required', 'font_r2_variant_required', 'font_variant_duplicate',
      'font_family_required', 'font_slug_invalid', 'font_category_invalid', 'font_bucket_required',
      'font_bucket_not_found', 'font_bucket_not_owned', 'font_bucket_oauth_required',
      'font_storage_connection_required', 'font_object_key_scope_invalid', 'font_bucket_upload_unavailable',
    ]);
    if (known.has(code)) return json({ ok: false, error: code }, 400);
    console.warn('font_catalog_request_failed', code.slice(0, 120));
    return json({ ok: false, error: 'font_catalog_unavailable' }, 503);
  }
}
