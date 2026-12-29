/**
 * Account plugin catalog actions for `agentsam plugins`.
 *
 * The hosted catalog (/api/plugins/catalog) is the single list of what an account
 * can use. The CLI reads it and drives the same install / OAuth routes the dashboard
 * uses; it never keeps a second registry. Nothing here knows an individual plugin.
 */
import { accountContext as accountContextFor, hostedRequest as hostedRequestFor } from '../remote-control/hosted-account.js';
import { processError } from '../../packages/agentsam-errors/src/cli.js';
import { promptToOpenUrl } from '../lib/open-url.js';

const clean = (value) => (value == null ? '' : String(value).trim());

export function catalogState(row) {
  if (row.installed && row.setupStatus === 'connected') return 'connected';
  if (row.installed) return row.authType && row.authType !== 'none' ? 'needs_auth' : 'installed';
  return 'available';
}

export function normalizeCatalog(body) {
  const rows = [...(Array.isArray(body?.platformPlugins) ? body.platformPlugins : []), ...(Array.isArray(body?.plugins) ? body.plugins : [])];
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const key = clean(row?.pluginKey || row?.plugin_key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const normalized = {
      id: clean(row.id),
      plugin_key: key,
      name: clean(row.name || row.display_name) || key,
      description: clean(row.description),
      kind: clean(row.kind || row.plugin_kind),
      category: clean(row.category),
      authType: clean(row.authType || row.auth_type) || 'none',
      installed: row.installed === true,
      setupStatus: clean(row.setupStatus || row.setup_status),
      connectable: row.connectable !== false,
      health: clean(row.healthStatus) || 'unknown',
      surface: clean(row.surface),
      provider: clean(row.provider || row.provider_key),
      permission_pack_id: clean(row.permission_pack_id || row.permissionPackId || row.metadata?.permission_pack_id),
      scope_count: Number.isFinite(Number(row.scope_count ?? row.scopeCount ?? row.metadata?.permission_scope_count))
        ? Number(row.scope_count ?? row.scopeCount ?? row.metadata?.permission_scope_count) : null,
    };
    normalized.state = catalogState(normalized);
    out.push(normalized);
  }
  return out;
}

const GLYPH = { connected: '✓', installed: '✓', needs_auth: '◐', available: '○' };
const LABEL = { connected: 'connected', installed: 'installed', needs_auth: 'installed · needs auth', available: 'available' };
const STATE_ORDER = { connected: 0, installed: 1, needs_auth: 2, available: 3 };

// The eight Cloudflare domain plugins are permission packs for one provider
// grant, not eight separate connections. They render as one group wherever
// the catalog includes them; scope counts come from the host, never from here.
export const CLOUDFLARE_PERMISSION_PACK_KEYS = Object.freeze([
  'cloudflare-zero-trust', 'cloudflare-zone-management', 'cloudflare-developer-platform',
  'cloudflare-app-security', 'cloudflare-network-observability', 'cloudflare-ai-services',
  'cloudflare-media-messaging', 'cloudflare-account-resources',
]);

function groupTitle(row) {
  if (row.permission_pack_id || CLOUDFLARE_PERMISSION_PACK_KEYS.includes(row.plugin_key)) {
    return 'Cloudflare permission packs';
  }
  const category = clean(row.category).replace(/[_-]+/g, ' ').trim();
  if (!category) return 'Other';
  return category.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Group catalog rows for display: Cloudflare packs first, then categories A–Z, Other last. */
export function groupCatalogRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const title = groupTitle(row);
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(row);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9)
      || a.plugin_key.localeCompare(b.plugin_key));
  }
  return [...groups.entries()]
    .sort(([a], [b]) => {
      const rank = (title) => (title === 'Cloudflare permission packs' ? 0 : title === 'Other' ? 2 : 1);
      return rank(a) - rank(b) || a.localeCompare(b);
    })
    .map(([title, groupRows]) => ({ title, rows: groupRows }));
}

export function renderCatalog(rows, { reason = null } = {}) {
  const lines = [''];
  const width = Math.min(38, Math.max(12, ...rows.map((row) => row.plugin_key.length + 1)));
  if (!rows.length) lines.push('  No plugins offered by this account.');
  for (const group of groupCatalogRows(rows)) {
    const connected = group.rows.filter((row) => row.state === 'connected' || row.state === 'installed').length;
    lines.push(`  ${group.title} (${group.rows.length}${connected ? ` · ${connected} installed` : ''})`);
    for (const row of group.rows) {
      const scopes = row.scope_count != null ? ` · ${row.scope_count} scopes` : '';
      lines.push(`    ${GLYPH[row.state]} ${('@' + row.plugin_key).padEnd(width)} ${(row.name || '').padEnd(24)} ${LABEL[row.state]}${scopes}`);
    }
    lines.push('');
  }
  lines.push('  agentsam plugins info <key>        details and tools',
    '  agentsam plugins install <key>     add it to your account',
    '  agentsam plugins connect <key>     sign in / authorize it',
    '  agentsam plugins disconnect <key>  revoke its authorization',
    '  Account plugin management uses your signed-in Studio session by default.');
  if (reason) lines.push('', `  Showing local plugins only (${reason}). Run \`agentsam login\`.`);
  lines.push('');
  return lines.join('\n');
}

const accountContext = (opts) => accountContextFor({ ...opts, credentialRole: opts.credentialRole || 'session' }, 'agentsam plugins');
const hostedRequest = hostedRequestFor;

export async function loadAccountCatalog(opts, { fetchImpl = fetch } = {}) {
  try {
    const ctx = await accountContext(opts);
    const body = await hostedRequest(ctx, '/api/plugins/catalog', { fetchImpl });
    return { rows: normalizeCatalog(body), reason: null, ctx };
  } catch (error) {
    return { rows: null, reason: clean(error?.message).slice(0, 160) || 'unavailable', ctx: null };
  }
}

function findPlugin(rows, key) {
  const wanted = clean(key).replace(/^@/, '').toLowerCase();
  return rows.find((row) => row.plugin_key.toLowerCase() === wanted) || null;
}

export async function findCatalogPlugin(opts, { fetchImpl = fetch } = {}) {
  const { rows, ctx } = await loadAccountCatalog(opts, { fetchImpl });
  return rows && ctx ? { plugin: findPlugin(rows, opts.key), rows, ctx } : { plugin: null, rows: null, ctx: null };
}

export async function installCatalogPlugin(ctx, plugin, { fetchImpl = fetch } = {}) {
  const result = await hostedRequest(ctx, '/api/plugins/install', { method: 'POST', body: { plugin_key: plugin.plugin_key }, fetchImpl });
  return { ok: true, action: 'install', plugin_key: plugin.plugin_key, status: result.status || 'installed', plugin_id: result.pluginId || plugin.id || null };
}

export async function connectCatalogPlugin(ctx, plugin, opts = {}, { fetchImpl = fetch, open = promptToOpenUrl, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let current = plugin;
  if (!current.installed) {
    const installed = await installCatalogPlugin(ctx, current, { fetchImpl });
    current = { ...current, installed: true, id: installed.plugin_id || current.id };
  }
  if (current.authType === 'none') return { ok: true, action: 'connect', plugin_key: current.plugin_key, status: 'connected', note: 'no authorization required' };
  if (!current.id) throw processError(`plugin_id_unavailable:${current.plugin_key}`, { command: 'agentsam plugins', reason: 'execution_failed' });
  const started = await hostedRequest(ctx, `/api/plugins/${encodeURIComponent(current.id)}/oauth/start`, {
    method: 'POST', body: { desktop: false, allow_writes: opts.allowWrites === true }, fetchImpl,
  });
  if (!started.authorize_url) {
    return { ok: started.status === 'connected', action: 'connect', plugin_key: current.plugin_key, status: started.status || 'unknown' };
  }
  if (opts.noOpen) process.stdout.write(`${started.authorize_url}\n`);
  else await open(started.authorize_url, { heading: `Authorize ${current.name}:`, prompt: 'Press ENTER to open it in your browser, or copy the URL above.' });
  const deadline = Date.now() + (opts.timeoutMs || 180_000);
  let latest = current;
  while (Date.now() < deadline) {
    await sleep(2_000);
    const body = await hostedRequest(ctx, '/api/plugins/catalog', { fetchImpl }).catch(() => null);
    latest = (body && findPlugin(normalizeCatalog(body), current.plugin_key)) || latest;
    if (latest.state === 'connected') break;
  }
  return { ok: latest.state === 'connected', action: 'connect', plugin_key: current.plugin_key, status: latest.state };
}

export async function disconnectCatalogPlugin(ctx, plugin, { fetchImpl = fetch } = {}) {
  if (!plugin.id || !plugin.installed) return { ok: true, action: 'disconnect', plugin_key: plugin.plugin_key, status: 'not_connected' };
  await hostedRequest(ctx, `/api/plugins/${encodeURIComponent(plugin.id)}/oauth/disconnect`, { method: 'POST', body: {}, fetchImpl });
  return { ok: true, action: 'disconnect', plugin_key: plugin.plugin_key, status: 'disconnected' };
}

export function renderPluginInfo(plugin) {
  return [
    '', `  ${GLYPH[plugin.state]} @${plugin.plugin_key}  ${LABEL[plugin.state]}`,
    `    ${plugin.name}${plugin.category ? ' · ' + plugin.category : ''}`,
    plugin.description ? `    ${plugin.description}` : null,
    `    auth: ${plugin.authType}${plugin.connectable ? '' : ' · not connectable from here'}`,
    plugin.state === 'available' ? `    next: agentsam plugins install ${plugin.plugin_key}` : null,
    plugin.state === 'needs_auth' ? `    next: agentsam plugins connect ${plugin.plugin_key}` : null,
    '',
  ].filter((line) => line !== null).join('\n');
}
