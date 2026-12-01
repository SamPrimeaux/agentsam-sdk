const FONT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const documentCaches = new WeakMap();
const DEFAULT_API_PATH = '/api/studio/themes/fonts';

function cleanBaseUrl(value) {
  return String(value || '').replace(/\/+$/, '');
}

function safeSlug(value) {
  const slug = String(value || '');
  if (!FONT_SLUG.test(slug)) throw new TypeError('font_slug_invalid');
  return slug;
}

function cssPath(slug, options = {}, apiPath = DEFAULT_API_PATH) {
  const params = new URLSearchParams();
  if (options.subset) params.set('subset', String(options.subset));
  const query = params.toString();
  return apiPath + '/' + encodeURIComponent(safeSlug(slug)) + '.css' + (query ? '?' + query : '');
}

export class FontCatalogError extends Error {
  constructor(message, options = {}) {
    super(message || 'font_catalog_request_failed');
    this.name = 'FontCatalogError';
    this.status = Number(options.status || 0);
    this.code = options.code || 'font_catalog_request_failed';
    this.payload = options.payload || null;
  }
}

export function createFontCatalogClient(options = {}) {
  const baseUrl = cleanBaseUrl(options.baseUrl);
  const apiPath = cleanBaseUrl(options.apiPath || DEFAULT_API_PATH);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const credentials = options.credentials || 'same-origin';
  if (typeof fetchImpl !== 'function') throw new TypeError('font_catalog_fetch_unavailable');

  async function request(path, init = {}) {
    const response = await fetchImpl(baseUrl + path, {
      credentials,
      ...init,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new FontCatalogError(payload?.error || 'font_catalog_request_failed', {
        status: response.status,
        code: payload?.error || 'font_catalog_request_failed',
        payload,
      });
    }
    return payload;
  }

  function jsonRequest(path, method, body) {
    return request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
  }

  return Object.freeze({
    list(params = {}) {
      const query = new URLSearchParams();
      for (const key of ['q', 'category', 'cursor', 'limit']) {
        if (params[key] !== undefined && params[key] !== null && params[key] !== '') {
          query.set(key, String(params[key]));
        }
      }
      const suffix = query.toString();
      return request(apiPath + (suffix ? '?' + suffix : ''));
    },
    get(slug) {
      return request(apiPath + '/' + encodeURIComponent(safeSlug(slug)));
    },
    create(input) {
      return jsonRequest(apiPath, 'POST', input);
    },
    sync() {
      return request(apiPath + '/sync', { method: 'POST' });
    },
    update(slug, input) {
      return jsonRequest(apiPath + '/' + encodeURIComponent(safeSlug(slug)), 'PATCH', input);
    },
    remove(slug, options = {}) {
      const suffix = options.purge ? '?purge=true' : '';
      return request(apiPath + '/' + encodeURIComponent(safeSlug(slug)) + suffix, { method: 'DELETE' });
    },
    upload(file, metadata = {}) {
      if (!file) throw new TypeError('font_file_required');
      const form = new FormData();
      form.append('file', file, file.name || 'font.woff2');
      for (const [key, value] of Object.entries(metadata)) {
        if (value !== undefined && value !== null) form.append(key, String(value));
      }
      return request(apiPath + '/upload', { method: 'POST', body: form });
    },
    objects(params = {}) {
      const query = new URLSearchParams();
      for (const key of ['bucket_id', 'prefix', 'cursor', 'limit']) {
        if (params[key] !== undefined && params[key] !== null && params[key] !== '') {
          query.set(key, String(params[key]));
        }
      }
      const suffix = query.toString();
      return request(apiPath + '/objects' + (suffix ? '?' + suffix : ''));
    },
    cssUrl(slug, cssOptions = {}) {
      return baseUrl + cssPath(slug, cssOptions, apiPath);
    },
    fileUrl(slug, index) {
      if (!Number.isInteger(index) || index < 0) throw new TypeError('font_variant_index_invalid');
      return baseUrl + apiPath + '/' + encodeURIComponent(safeSlug(slug)) + '/files/' + index;
    },
  });
}

/**
 * Load one family on demand. A single style node is shared per document,
 * family, subset and API origin; failed loads are evicted so callers can retry.
 */
export async function loadFont(slug, options = {}) {
  const documentRef = options.documentRef || globalThis.document;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (!documentRef?.head?.appendChild || typeof documentRef.createElement !== 'function') {
    throw new TypeError('font_loader_document_unavailable');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('font_catalog_fetch_unavailable');

  const baseUrl = cleanBaseUrl(options.baseUrl);
  const apiPath = cleanBaseUrl(options.apiPath || DEFAULT_API_PATH);
  const subset = String(options.subset || 'latin');
  const familySlug = safeSlug(slug);
  const cacheKey = baseUrl + '|' + apiPath + '|' + familySlug + '|' + subset;
  let cache = documentCaches.get(documentRef);
  if (!cache) {
    cache = new Map();
    documentCaches.set(documentRef, cache);
  }
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const pending = (async () => {
    const url = baseUrl + cssPath(familySlug, { subset }, apiPath);
    const response = await fetchImpl(url, { credentials: options.credentials || 'same-origin' });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new FontCatalogError(payload?.error || 'font_css_load_failed', {
        status: response.status,
        code: payload?.error || 'font_css_load_failed',
        payload,
      });
    }
    const css = await response.text();
    const style = documentRef.createElement('style');
    style.dataset ||= {};
    style.dataset.agentsamFontSlug = familySlug;
    style.dataset.agentsamFontSubset = subset;
    style.textContent = css;
    documentRef.head.appendChild(style);

    if (options.family && documentRef.fonts?.load) {
      const weight = options.weight || 400;
      const styleName = options.style || 'normal';
      await documentRef.fonts.load(styleName + ' ' + weight + ' 1em "' + String(options.family).replace(/"/g, '\\"') + '"');
    }
    return style;
  })();

  cache.set(cacheKey, pending);
  try {
    return await pending;
  } catch (error) {
    cache.delete(cacheKey);
    throw error;
  }
}

export function fontStackForCategory(family, category = 'sans-serif') {
  const safeFamily = String(family || '').trim();
  if (!safeFamily) throw new TypeError('font_family_required');
  const fallback = {
    'sans-serif': 'sans-serif',
    serif: 'serif',
    display: 'sans-serif',
    monospace: 'monospace',
    handwriting: 'cursive',
    custom: 'sans-serif',
  }[category] || 'sans-serif';
  return '"' + safeFamily.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '", ' + fallback;
}
