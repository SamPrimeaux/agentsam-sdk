/**
 * Local Studio read-only Cloudflare Tunnel inventory. The selected provider
 * account comes exclusively from the authenticated owner's existing OAuth grant.
 * No account query override, platform credential fallback, or tunnel token read.
 */
import {
  assessCapabilityAuthorization,
  CloudflareApiClient,
  getCloudflareCapability,
  loadProviderPermissionCatalog,
  resolveCloudflareCredential,
} from '@inneranimalmedia/agentsam-connector-cloudflare';
import { createPluginOAuthPermissionRegistry } from './cloudflare-plugin-permission-registry.js';

const ROUTE = '/api/runtime/cloudflare/tunnels';
const CAPABILITY = 'cloudflare.tunnels';
const PAGE_SIZE = 50;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ACCOUNT_ID = /^[a-f0-9]{32}$/i;
const clean = (v, max = 256) => typeof v === 'string' ? v.trim().slice(0, max) || null : null;
const date = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
const nonnegative = (v) => Number.isInteger(v) && v >= 0 ? v : null;
const reply = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
});

function repair(kind, details = {}) {
  const descriptions = {
    connect: ['Connect Cloudflare', 'Connect your own Cloudflare account to inspect its tunnels.', 'Connect Cloudflare'],
    reconnect: ['Renew Cloudflare access', 'Cloudflare authorization needs renewal before this read can continue.', 'Reconnect'],
    add_permission: ['Tunnel access required', 'Your selected Cloudflare account does not currently authorize this tunnel read. Add Tunnel access or choose the intended account.', 'Add Tunnel access'],
    choose_account: ['Choose your Cloudflare account', 'Select which authorized Cloudflare account to inspect.', 'Select account'],
    retry: ['Cloudflare did not answer', 'The requested provider data could not be loaded. Try again.', 'Retry'],
    not_found: ['Tunnel unavailable', 'This tunnel was not returned for the selected Cloudflare account. It may have been removed or belong to a different account.', 'Retry'],
  };
  const [title, description, action_label] = descriptions[kind];
  return { kind, title, description, action_label, capabilities: [CAPABILITY], ...details };
}

const blocked = (base, action) => ({
  ...base,
  account: null,
  connection: { state: 'repair', repair: action },
  inventory: null, detail: null,
});

function accountChoices(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: clean(row?.accountIdentifier || row?.connectionId || row?.id),
    label: clean(row?.accountLabel || row?.label) || 'Cloudflare account',
  })).filter((row) => ACCOUNT_ID.test(row.id || ''));
}

function repairForProvider(error, accountId) {
  const status = error?.httpStatus;
  if (status === 401) return repair('reconnect', { connection_id: accountId });
  if (status === 403) return repair('add_permission', { connection_id: accountId });
  if (status === 404) return repair('not_found');
  return repair('retry');
}

function normalizeTunnel(row, accountId) {
  if (!row || !UUID.test(row.id || '') || row.deleted_at || (row.account_tag && row.account_tag !== accountId)) return null;
  const states = ['healthy', 'degraded', 'down', 'inactive'];
  return {
    id: row.id.toLowerCase(),
    name: clean(row.name) || row.id,
    status: states.includes(row.status) ? row.status : null,
    config_src: ['cloudflare', 'local'].includes(row.config_src) ? row.config_src : null,
    created_at: date(row.created_at),
    conns_active_at: date(row.conns_active_at),
    conns_inactive_at: date(row.conns_inactive_at),
    connection_count: Array.isArray(row.connections) ? row.connections.length : null,
  };
}

function normalizeConnector(row) {
  if (!row || !UUID.test(row.id || '')) return null;
  const conns = Array.isArray(row.conns) ? row.conns : null;
  return {
    id: row.id.toLowerCase(),
    arch: clean(row.arch, 80),
    version: clean(row.version, 80),
    run_at: date(row.run_at),
    connection_count: conns ? conns.length : null,
    locations: conns ? [...new Set(conns.map((conn) => clean(conn?.colo_name, 24)).filter(Boolean))].slice(0, 20) : [],
    pending_reconnect: conns ? conns.filter((conn) => conn?.is_pending_reconnect === true).length : null,
  };
}

function normalizeRoute(row, tunnelId) {
  if (!row || !UUID.test(row.id || '') || row.deleted_at || String(row.tunnel_id || '').toLowerCase() !== tunnelId) return null;
  return {
    id: row.id.toLowerCase(), network: clean(row.network, 128),
    virtual_network_name: clean(row.virtual_network_name),
    created_at: date(row.created_at),
  };
}

function requireRows(result) {
  if (!Array.isArray(result?.result)) throw new Error('cloudflare_invalid_list_response');
  return result.result;
}

function pageInfo(result, page, rows) {
  const info = result.result_info || {};
  const total = nonnegative(info.total_count);
  const totalPages = nonnegative(info.total_pages);
  const pageSize = nonnegative(info.per_page) || PAGE_SIZE;
  const hasNext = (total != null ? page * pageSize < total
    : totalPages != null ? page < totalPages : rows.length >= pageSize);
  return { page, per_page: pageSize, total, next_page: hasNext && page < 1000 ? page + 1 : null, truncated: hasNext && page >= 1000 };
}

function boundedFetch(fetchImpl, timeout = 12_000) {
  return async (url, init = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try { return await fetchImpl(url, { ...init, redirect: 'error', signal: controller.signal }); }
    finally { clearTimeout(timer); }
  };
}

export async function loadCloudflareTunnels(env, ownerId, options = {}) {
  const {
    page = 1, tunnelId = null, fetchImpl = globalThis.fetch, now = Date.now(),
    resolveCredential = resolveCloudflareCredential,
    loadPermissionCatalog = async (currentEnv) => loadProviderPermissionCatalog(
      createPluginOAuthPermissionRegistry(currentEnv), 'cloudflare',
    ),
    assessAuthorization = assessCapabilityAuthorization,
  } = options;
  const base = { ok: true, checked_at: Math.floor(now / 1000) };
  if (!ownerId) return blocked(base, repair('connect'));
  if (tunnelId != null && !UUID.test(tunnelId)) return blocked(base, repair('not_found'));

  let credential;
  let catalog = null;
  const fetchWithTimeout = boundedFetch(fetchImpl);
  try {
    credential = await resolveCredential({
      env, ownerId, capabilityId: CAPABILITY, authMode: 'oauth', fetchImpl: fetchWithTimeout,
    });
  } catch (error) {
    if (error?.code === 'cloudflare_account_selection_required') {
      return blocked(base, repair('choose_account', { accounts: accountChoices(error.accounts) }));
    }
    if (error?.code === 'cloudflare_reconnect_required') return blocked(base, repair('reconnect'));
    return blocked(base, repair('retry'));
  }
  if (credential?.status === 'configuration_required') {
    return blocked(base, repair('choose_account', { accounts: accountChoices(credential.accounts) }));
  }
  if (credential?.error === 'cloudflare_reconnect_required') return blocked(base, repair('reconnect'));
  if (credential?.status !== 'ready' || !credential.bearerToken || !ACCOUNT_ID.test(credential.accountId || '')) {
    return blocked(base, repair('connect'));
  }

  try { catalog = await loadPermissionCatalog(env); } catch { /* Unknown catalog: probe only through the user's grant. */ }
  let auth;
  try { auth = assessAuthorization(CAPABILITY, credential.grantedScopes || [], catalog); }
  catch { return blocked(base, repair('retry')); }
  // The registry's Tunnel capability intentionally bundles read and write
  // scopes for the full connector. This view only performs GETs. A grant
  // with any registered tunnel read/write scope can attempt the read; the
  // provider remains authoritative per endpoint (including partial failures).
  const registeredScopes = getCloudflareCapability(CAPABILITY, catalog)?.oauthScopes || [];
  const grantedScopes = new Set(credential.grantedScopes || []);
  const hasTunnelRead = registeredScopes.some((scope) =>
    /^(argotunnel|teams-connector-cloudflared)\.(read|write)$/.test(scope) && grantedScopes.has(scope));
  if (auth?.status === 'unavailable' || (auth?.status === 'needs_authorization' && !hasTunnelRead)) {
    return blocked(base, repair('add_permission', {
      missing_scopes: (auth.missing_scopes || []).filter((s) => typeof s === 'string'),
      connection_id: credential.accountId,
    }));
  }

  // The shared connector transport receives only this resolved OAuth credential.
  // env:{} prevents construction-time service-token/account fallback.
  const client = new CloudflareApiClient({
    apiToken: credential.bearerToken, accountId: credential.accountId,
    authSource: credential.source, grantedScopes: credential.grantedScopes,
    capabilityId: CAPABILITY, permissionCatalog: catalog, fetchImpl: fetchWithTimeout, env: {},
  });
  const connected = {
    ...base, account: { id: credential.accountId, label: clean(credential.accountLabel) || credential.accountId },
    connection: { state: 'connected' }, inventory: null, detail: null,
  };
  const read = (suffix, query) => client.request('GET', client.accountPath(suffix), { query, capabilityId: CAPABILITY });
  const section = async (work) => {
    try { return { state: 'ready', ...(await work()) }; }
    catch (error) { return { state: 'repair', repair: repairForProvider(error, credential.accountId) }; }
  };

  if (tunnelId == null) {
    return {
      ...connected,
      inventory: await section(async () => {
        const response = await read('/cfd_tunnel', { is_deleted: false, page, per_page: PAGE_SIZE });
        const rows = requireRows(response);
        return {
          tunnels: rows.map((row) => normalizeTunnel(row, credential.accountId)).filter(Boolean).slice(0, PAGE_SIZE),
          ...pageInfo(response, page, rows),
        };
      }),
    };
  }

  const id = tunnelId.toLowerCase();
  const path = '/cfd_tunnel/' + encodeURIComponent(id);
  return {
    ...connected,
    detail: await section(async () => {
      const response = await read(path);
      const tunnel = normalizeTunnel(response.result, credential.accountId);
      if (!tunnel || tunnel.id !== id) throw { httpStatus: 404 };
      // Connector and route reads are independent: one denied API must not
      // hide the selected tunnel or successful metadata from the other.
      const [connectors, routes] = await Promise.all([
        section(async () => {
          const result = await read(path + '/connections');
          const rows = requireRows(result);
          return {
            rows: rows.map(normalizeConnector).filter(Boolean).slice(0, PAGE_SIZE),
            truncated: rows.length > PAGE_SIZE || (nonnegative(result.result_info?.total_count) || 0) > rows.length,
          };
        }),
        section(async () => {
          const result = await read('/teamnet/routes', { is_deleted: false, tunnel_id: id, page: 1, per_page: PAGE_SIZE });
          const rows = requireRows(result);
          const info = pageInfo(result, 1, rows);
          return {
            rows: rows.map((row) => normalizeRoute(row, id)).filter(Boolean).slice(0, PAGE_SIZE),
            truncated: rows.length > PAGE_SIZE || info.next_page != null,
          };
        }),
      ]);
      return { tunnel, connectors, routes };
    }),
  };
}

export async function handleCloudflareTunnelsRoute(request, env, { sessionAccount, load = loadCloudflareTunnels } = {}) {
  const url = new URL(request.url);
  if (url.pathname !== ROUTE) return null;
  if (request.method !== 'GET') return reply({ ok: false, error: 'method_not_allowed' }, 405);
  const ownerId = sessionAccount ? await sessionAccount() : null;
  if (!ownerId) return reply({ ok: false, error: 'unauthorized' }, 401);
  const allowed = new Set(['page', 'tunnel_id']);
  if ([...url.searchParams.keys()].some((key) => !allowed.has(key) || url.searchParams.getAll(key).length !== 1)) {
    return reply({ ok: false, error: 'invalid_query' }, 400);
  }
  const rawPage = url.searchParams.get('page');
  const tunnelId = url.searchParams.get('tunnel_id');
  const page = rawPage == null ? 1 : Number(rawPage);
  if ((rawPage != null && !/^[1-9][0-9]{0,3}$/.test(rawPage)) || page > 1000
      || (tunnelId != null && (!UUID.test(tunnelId) || rawPage != null))) {
    return reply({ ok: false, error: 'invalid_query' }, 400);
  }
  try { return reply(await load(env, ownerId, { page, tunnelId })); }
  catch {
    // Never relay raw upstream errors, grant metadata or credentials to a client.
    return reply(blocked({ ok: true, checked_at: Math.floor(Date.now() / 1000) }, repair('retry')));
  }
}
