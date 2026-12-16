import { listLauncherApps, listInstalledNavigationPlugins } from './apps-launcher.js';
import {
  listCmsNavigationMenus,
  createCmsNavigationMenu,
  updateCmsNavigationMenu,
} from '@inneranimalmedia/agentsam-cms/navigation-menus';
import { dedupeAppNavigation } from '../../shared/dedupe-app-navigation.mjs';
import { canonicalStudioPath } from '../../shared/studio-admin-routes.mjs';

/**
 * Account-owned, runtime-editable presentation of the installed app navigation.
 * The packaged host projection is an allowed starting catalog, not a persisted
 * per-customer menu. Edits change labels, icons, ordering and links without
 * rebuilding assets; they cannot install apps or grant route permissions.
 *
 * Persist the "navigation" namespace inside agentsam_user_ui_preferences. The
 * app/plugin installation tables remain the availability authority; CMS
 * navigation menus remain scoped to customer websites and are not shell prefs.
 */
const ICONS = Object.freeze([
  'home', 'projects', 'content', 'analytics', 'tickets', 'store', 'products',
  'orders', 'customers', 'apps', 'settings', 'messageSquare', 'box', 'film',
  'layers', 'globe', 'growth', 'database', 'library', 'mail', 'help',
  'folder-kanban', 'ticket', 'chart-no-axes-combined', 'file-text', 'network', 'file-input', 'message-square',
]);
const ICON_SET = new Set(ICONS);
const GROUPS = ['primary', 'work', 'channels', 'apps', 'utilities'];
const json = (data, status = 200) => Response.json(data, {
  status, headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
});
const clientError = (message) => Object.assign(new Error(message), { status: 400 });

/** Canonicalize first-party dashboard links without changing query/hash state. */
function canonicalizeStudioHref(href) {
  if (typeof href !== 'string' || !href.startsWith('/')) return href;
  const target = new URL(href, 'https://agentsam.local');
  const canonical = canonicalStudioPath(target.pathname);
  if (canonical) target.pathname = canonical;
  return target.pathname + target.search + target.hash;
}

function safeNavigationHref(value) {
  if (typeof value !== 'string' || value.length > 240 ||
    !/^\/(?!\/)[\w/%?&=.,#:+~-]*$/.test(value) || /[\\\u0000-\u001f<>"']/.test(value)) return null;
  return canonicalizeStudioHref(value);
}

function canonicalizeNavigationTree(nodes) {
  return (Array.isArray(nodes) ? nodes : []).map(item => ({
    ...item,
    ...(typeof item.href === 'string' ? { href: canonicalizeStudioHref(item.href) } : {}),
    ...(Array.isArray(item.aliases) ? { aliases: item.aliases.map(canonicalizeStudioHref) } : {}),
    ...(Array.isArray(item.children) ? { children: canonicalizeNavigationTree(item.children) } : {}),
  }));
}

function canonicalizeNavigation(data) {
  return {
    ...data,
    ...Object.fromEntries(['primary', 'work', 'channels', 'apps', 'utilities'].map(section => [
      section, canonicalizeNavigationTree(data?.[section]),
    ])),
  };
}

export function listNavigationEntries(base) {
  const items = [];
  const walk = (rows, section, path = '', depth = 0) => {
    for (const node of Array.isArray(rows) ? rows : []) {
      if (!node || typeof node.id !== 'string') continue;
      const key = section + '/' + path + node.id;
      items.push({
        key, section, depth, id: node.id,
        label: node.label || node.name || node.id,
        href: node.href || '',
        icon: node.icon || '',
        app_id: node.app_id || null,
        screen_id: node.screen_id || null,
        routeManaged: Boolean(node.screen_id),
      });
      walk(node.children, section, path + node.id + '/', depth + 1);
    }
  };
  for (const section of GROUPS) walk(base?.[section], section);
  return items;
}

export function normalizeNavigationOverrides(value, base) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw clientError('navigation_overrides_invalid');
  if (Object.keys(value).length > 160) throw clientError('navigation_override_limit_exceeded');
  const allowed = new Map(listNavigationEntries(base).map(entry => [entry.key, entry]));
  const result = {};
  for (const [key, row] of Object.entries(value)) {
    const entry = allowed.get(key);
    if (!entry) throw clientError('navigation_destination_not_installed');
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw clientError('navigation_override_invalid');
    if (Object.keys(row).some(name => !['label', 'icon', 'href', 'hidden', 'order'].includes(name))) throw clientError('navigation_field_unknown');
    const out = {};
    if ('label' in row) {
      const label = String(row.label || '').trim();
      if (!label || label.length > 80 || /[<>\u0000-\u001f]/.test(label)) throw clientError('navigation_label_invalid');
      out.label = label;
    }
    if ('icon' in row) {
      if (!ICON_SET.has(row.icon)) throw clientError('navigation_icon_invalid');
      out.icon = row.icon;
    }
    if ('href' in row) {
      if (entry.routeManaged) throw clientError('navigation_route_managed_by_manifest');
      const href = row.href;
      if (typeof href !== 'string' || href.length > 240 ||
          !/^\/(?!\/)[\w/%?&=.,#:+~-]*$/.test(href) ||
          /[\\\u0000-\u001f<>"']/.test(href)) throw clientError('navigation_href_invalid');
      out.href = canonicalizeStudioHref(href);
    }
    if ('hidden' in row) {
      if (typeof row.hidden !== 'boolean') throw clientError('navigation_hidden_invalid');
      out.hidden = row.hidden;
    }
    if ('order' in row) {
      if (!Number.isInteger(row.order) || row.order < 0 || row.order > 1000) throw clientError('navigation_order_invalid');
      out.order = row.order;
    }
    if (Object.keys(out).length) result[key] = out;
  }
  return result;
}

export function applyNavigationOverrides(base, overrides) {
  const mapGroup = (nodes, section, path = '') => {
    if (!Array.isArray(nodes)) return [];
    return nodes.map((item, index) => {
      const key = section + '/' + path + item.id;
      const override = overrides[key] || {};
      if (override.hidden) return null;
      return {
        ...item, ...Object.fromEntries(Object.entries(override).filter(([name]) => ['label','icon','href'].includes(name))),
        children: item.children ? mapGroup(item.children, section, path + item.id + '/') : item.children,
        __order: override.order ?? index,
        __index: index,
      };
    }).filter(Boolean).sort((a,b) => a.__order-b.__order || a.__index-b.__index)
      .map(({__order,__index,...item}) => item);
  };
  return {
    ...base,
    ...Object.fromEntries(GROUPS.map(section => [section, mapGroup(base[section], section)])),
    source: 'account-navigation-overrides',
  };
}

/**
 * Resolve account installations into the existing host navigation contract.
 * The published host manifest remains the authority for built-in applications.
 * A catalog listing is never itself an installation or a permission grant.
 */
export function withInstalledApps(base, catalog = []) {
  const managed = new Map((Array.isArray(catalog) ? catalog : [])
    .filter(app => app?.kind === 'app' || app?.kind === 'plugin')
    .map(app => [String(app.key), app]));

  const isScreenAvailable = entry => {
    if (entry?.host_core === true || entry?.installation_required === false) return true;
    const appId = String(entry?.app_id || '');
    const screenId = String(entry?.screen_id || '');
    const installation = managed.get(appId);
    return Boolean(installation?.installed === true && installation?.enabled === true &&
      screenId && Array.isArray(installation.screens) &&
      installation.screens.some(screen => screen?.id === screenId));
  };

  const filterTree = nodes => (Array.isArray(nodes) ? nodes : []).map(entry => {
    if (entry?.screen_id && !isScreenAvailable(entry)) return null;
    if (entry?.app_id && !entry?.screen_id && !isScreenAvailable(entry)) return null;
    const children = filterTree(entry?.children);
    return { ...entry, ...(Array.isArray(entry?.children) ? { children } : {}) };
  }).filter(Boolean);

  const primary = filterTree(base?.primary);
  const work = filterTree(base?.work);
  const channels = filterTree(base?.channels);
  const apps = filterTree(base?.apps);
  const utilities = filterTree(base?.utilities);
  const ids = new Set(apps.map(app => String(app.id || '')));
  const hrefs = new Set(apps.map(app => String(app.href || '')));
  const canonicalPaths = new Set();
  const addCanonicalPath = value => {
    const href = safeNavigationHref(value);
    if (!href) return;
    try { canonicalPaths.add(new URL(href, 'https://agentsam.invalid').pathname); } catch {}
  };
  const collectTreePaths = entries => {
    for (const entry of Array.isArray(entries) ? entries : []) {
      addCanonicalPath(entry.href);
      for (const alias of Array.isArray(entry.aliases) ? entry.aliases : []) addCanonicalPath(alias);
      collectTreePaths(entry.children);
    }
  };
  for (const group of [primary, work, channels, apps, utilities]) collectTreePaths(group);
  for (const app of catalog.filter(item => item?.kind === 'app' && item.installed === true && item.enabled === true)) {
    addCanonicalPath(app.href);
    addCanonicalPath(app.legacy_href);
    for (const screen of Array.isArray(app.screens) ? app.screens : []) addCanonicalPath(screen.route);
  }
  const onlineStoreIsCanonical = channels.some(channel => channel?.id === 'online-store' && channel.href === '/admin/store');

  for (const app of catalog) {
    // The installed CMS is represented by its channel root and child screens,
    // not duplicated as a second top-level Apps entry.
    if (onlineStoreIsCanonical && app?.key === 'ecommerce-cms-agentsam') continue;
    if (!app || app.kind !== 'plugin' || app.installed !== true || app.enabled !== true ||
        !Array.isArray(app.surfaces) || !app.surfaces.includes('admin-nav')) continue;
    const href = safeNavigationHref(app.href);
    const label = typeof app.label === 'string' ? app.label.trim() : '';
    const key = typeof app.key === 'string' ? app.key.trim() : '';
    if (!key || !/^[a-z0-9][a-z0-9._-]*$/i.test(key) || !label || label.length > 80 ||
        typeof href !== 'string') continue;
    const id = 'plugin-' + key.replace(/[^a-z0-9-]/gi, '-');
    let pathname = null;
    try { pathname = new URL(href, 'https://agentsam.invalid').pathname; } catch {}
    if (ids.has(id) || hrefs.has(href) || (pathname && canonicalPaths.has(pathname)) ||
      apps.some(existing => Array.isArray(existing.aliases) && existing.aliases.includes(href))) continue;
    ids.add(id); hrefs.add(href);
    apps.push({ id, label, href, icon: 'apps', source: 'account-plugin', pluginKey: key });
  }
  return { ...base, primary, work, channels, apps: dedupeAppNavigation(apps), utilities };
}

function withCurrentNavigationOverrides(saved, base) {
  // Uninstalled app rows must not poison the entire settings/navigation read.
  // New PATCH requests still reject keys that are not in the active catalog.
  const allowed = new Set(listNavigationEntries(base).map(entry => entry.key));
  return normalizeNavigationOverrides(
    Object.fromEntries(Object.entries(saved).filter(([key]) => allowed.has(key))), base);
}

async function loadBase(request, env) {
  if (typeof env?.ASSETS?.fetch !== 'function') throw new Error('navigation_assets_unavailable');
  const url = new URL('/admin/data/navigation.json', request.url);
  const response = await env.ASSETS.fetch(new Request(url));
  if (!response.ok || !(response.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
    throw new Error('navigation_catalog_unavailable');
  }
  const data = await response.json();
  if (data.schema !== 'agentsam.host-navigation.v1' || !Array.isArray(data.apps) || !Array.isArray(data.appManifests)) {
    throw new Error('navigation_catalog_invalid');
  }
  return data;
}

export async function loadStudioNavigationCatalog(request, env) {
  return loadBase(request, env);
}
function decodePreferenceDocument(value) {
  let parsed;
  try {
    parsed = JSON.parse(String(value || '{}'));
  } catch {
    throw new Error('navigation_preferences_invalid');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('navigation_preferences_invalid');
  }
  return parsed;
}

async function loadRow(env, accountId) {
  const row = await env.DB.prepare(
    'SELECT ui_preferences_json FROM agentsam_user_ui_preferences WHERE account_id = ? LIMIT 1',
  ).bind(accountId).first();
  const document = decodePreferenceDocument(row?.ui_preferences_json);
  const saved = document.navigation && typeof document.navigation === 'object' && !Array.isArray(document.navigation)
    ? document.navigation
    : {};
  const revision = Number.isSafeInteger(saved.revision) && saved.revision >= 0 ? saved.revision : 0;
  const overrides = saved.overrides && typeof saved.overrides === 'object' && !Array.isArray(saved.overrides)
    ? saved.overrides
    : {};
  return { revision, overrides_json: JSON.stringify(overrides) };
}
function originAllowed(request) {
  const origin = request.headers.get('origin');
  return !origin || origin === new URL(request.url).origin || Boolean(request.headers.get('authorization'));
}
export async function handleStudioNavigation(request, env, accountId) {
  if (!accountId) return json({ok:false,error:'unauthorized'},401);
  if (!env?.DB) return json({ok:false,error:'navigation_database_unavailable'},503);
  if (!['GET','PATCH'].includes(request.method)) return json({ok:false,error:'method_not_allowed'},405);
  if (request.method === 'PATCH' && !originAllowed(request)) return json({ok:false,error:'origin_not_allowed'},403);
  try {
    const hostDefaults = await loadBase(request, env);
    // The account's installation registry is the only source of optional
    // app destinations. Failure must never invent installed apps.
    const installed = await listLauncherApps(env.DB, accountId, hostDefaults.appManifests || []);
    const plugins = await listInstalledNavigationPlugins(env.DB, accountId, hostDefaults.appManifests || [], installed);
    const defaults = canonicalizeNavigation(withInstalledApps(hostDefaults, [...installed, ...plugins]));
    let row = await loadRow(env, accountId);
    if (request.method === 'PATCH') {
      const raw = await request.text();
      if (raw.length > 64_000) throw clientError('navigation_payload_too_large');
      let body;
      try { body = JSON.parse(raw); } catch { throw clientError('invalid_json'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw clientError('invalid_json');
      const expected = body.expectedRevision;
      if (!Number.isSafeInteger(expected) || expected < 0) throw clientError('navigation_revision_required');
      if ((row?.revision || 0) !== expected) return json({ok:false,error:'navigation_stale_revision'},409);
      const overrides = normalizeNavigationOverrides(body.overrides, defaults);
      const nextNavigation = {
        schema: 'agentsam.platform-navigation.v1',
        revision: expected + 1,
        overrides,
      };
      // JSON1 updates only the navigation namespace instead of replacing
      // the preference document, preserving its other existing namespaces.
      const serializedNavigation = JSON.stringify(nextNavigation);
      const written = await env.DB.prepare(
        `INSERT INTO agentsam_user_ui_preferences(account_id,ui_preferences_json,updated_at)
         VALUES(?,json_object('navigation',json(?)),unixepoch())
         ON CONFLICT(account_id) DO UPDATE SET
           ui_preferences_json=json_set(
             COALESCE(agentsam_user_ui_preferences.ui_preferences_json,'{}'),
             '$.navigation',json(?)
           ),
           updated_at=unixepoch()
         WHERE COALESCE(json_extract(agentsam_user_ui_preferences.ui_preferences_json,'$.navigation.revision'),0)=?`
      ).bind(accountId, serializedNavigation, serializedNavigation, expected).run();
      if (!written.meta?.changes) return json({ok:false,error:'navigation_stale_revision'},409);
      row = { overrides_json: JSON.stringify(overrides), revision: nextNavigation.revision };
    }
    let saved = {};
    try { saved = JSON.parse(row?.overrides_json || '{}'); } catch { throw new Error('navigation_configuration_invalid'); }
    const overrides = withCurrentNavigationOverrides(saved, defaults);
    return json({
      ok:true, ...applyNavigationOverrides(defaults,overrides),
      defaults, overrides, revision:row?.revision || 0,
      entries:listNavigationEntries(defaults), iconChoices:ICONS,
    });
  } catch (error) {
    const status = error?.status || 503;
    if (status === 400) return json({ok:false,error:error.message},400);
    console.error('platform_navigation_error', String(error?.message || error).slice(0,160));
    return json({ok:false,error:'navigation_store_unavailable'},503);
  }
}
