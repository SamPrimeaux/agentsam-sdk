import { DatabaseAgentControlClient } from './database-client.js';
export { DatabaseAgentControlClient } from './database-client.js';

// Local-machine modules (SQLite, CLI auth, host authority) are loaded lazily
// inside the local-client code paths below. The Cloudflare Worker bundle
// evaluates every module statically reachable from the ACP barrel, and those
// modules evaluate Node-only state (node:fs, fileURLToPath(import.meta.url))
// at import time, which crashes worker startup. Loading the shared SDK must
// not load a local database: dynamic import() defers that evaluation until a
// local client is actually constructed, which never happens in the worker.
function clean(value) { return value == null ? '' : String(value).trim(); }

async function withLocalDb(cwd, fn) {
  const [{ createLocalSqliteDatabase }, { applyRuntimeMigrations }, { runtimeDatabasePath }] = await Promise.all([
    import('../local/sqlite.js'),
    import('../local/migrations.js'),
    import('../local/runtime-store.js'),
  ]);
  const db = await createLocalSqliteDatabase(runtimeDatabasePath(cwd));
  try { await applyRuntimeMigrations(db); return await fn(db); } finally { db.close(); }
}

export class LocalAgentControlClient {
  constructor({ cwd = process.cwd() } = {}) {
    this.cwd = cwd;
    this.kind = 'local';
  }

  async #withClient(fn) {
    return withLocalDb(this.cwd, (database) =>
      fn(new DatabaseAgentControlClient({ database, kind: this.kind })));
  }

  getRun(id) { return this.#withClient((client) => client.getRun(id)); }
  listRuns(options = {}) { return this.#withClient((client) => client.listRuns(options)); }
  recentRuns(options = {}) { return this.#withClient((client) => client.recentRuns(options)); }
  start(input = {}) { return this.#withClient((client) => client.start(input)); }
  events(id, options = {}) { return this.#withClient((client) => client.events(id, options)); }
  timeout(id, input = {}) { return this.#withClient((client) => client.timeout(id, input)); }
  tree(id) { return this.#withClient((client) => client.tree(id)); }
  spawn(id, input = {}) { return this.#withClient((client) => client.spawn(id, input)); }
  complete(id, input = {}) { return this.#withClient((client) => client.complete(id, input)); }
  cancel(id) { return this.#withClient((client) => client.cancel(id)); }
  receipt(id) { return this.#withClient((client) => client.receipt(id)); }
  requestApproval(input = {}) { return this.#withClient((client) => client.requestApproval(input)); }
  getApproval(id) { return this.#withClient((client) => client.getApproval(id)); }
  listApprovals(options = {}) { return this.#withClient((client) => client.listApprovals(options)); }
  decideApproval(id, input = {}) { return this.#withClient((client) => client.decideApproval(id, input)); }
}

export class HttpAgentControlClient {
  constructor({ baseUrl, token = '', fetchImpl = globalThis.fetch, onUnauthorized = null, credentialKind = null, env = null, hostOrigin = '' } = {}) {
    this.hostOrigin = hostOrigin;
    this.credentialKind = credentialKind;
    this.env = env;
    this.baseUrl = clean(baseUrl).replace(/\/+$/, '');
    if (!this.baseUrl) throw new TypeError('Agent Control Plane base URL is required');
    if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation is required');
    this.token = clean(token); this.fetchImpl = fetchImpl; this.kind = 'http';
    // Refresh hook: on 401 it may return a refreshed token for the SAME credential
    // (never a different credential kind). Transport failures never reach it, and
    // it is tried once per request.
    this.onUnauthorized = typeof onUnauthorized === 'function' ? onUnauthorized : null;
  }
  async request(path, init = {}, retried = false) {
    const headers = new Headers(init.headers || {});
    headers.set('accept', 'application/json');
    if (init.body != null) headers.set('content-type', 'application/json');
    if (this.token) headers.set('authorization', `Bearer ${this.token}`);
    const response = await this.fetchImpl(this.baseUrl + path, { ...init, headers });
    if (response.status === 401 && this.onUnauthorized && !retried) {
      const next = clean(await this.onUnauthorized(this.token));
      if (next && next !== this.token) { this.token = next; return this.request(path, init, true); }
    }
    const text = await response.text();
    const body = text ? JSON.parse(text) : null;
    if (!response.ok) {
      const error = new Error(body?.error?.message || body?.message || `acp_http_${response.status}`);
      error.code = body?.error?.code || `acp_http_${response.status}`; error.status = response.status;
      if (response.status === 401) {
        const { attachReauth } = await import('../remote-control/reauth.js');
        attachReauth(error, [{ kind: this.credentialKind || 'agentsam_credential', status: 401 }], { env: this.env || globalThis.process?.env, hostOrigin: this.hostOrigin || '' });
        error.message = `${error.message} ${error.reauth.message}`;
      }
      throw error;
    }
    return body;
  }
  start(input = {}) {
    return this.request('/v1/runs', { method: 'POST', body: JSON.stringify(input) });
  }
  listRuns(options = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options)) if (value != null) query.set(key, String(value));
    return this.request('/v1/runs?' + query.toString());
  }
  recentRuns({ limit = 20 } = {}) { return this.request(`/v1/runs?view=recent&limit=${encodeURIComponent(limit)}`); }
  getRun(id) { return this.request(`/v1/runs/${encodeURIComponent(id)}`); }
  events(id, { after = -1, limit = 200 } = {}) {
    return this.request(`/v1/runs/${encodeURIComponent(id)}/events?after=${encodeURIComponent(after)}&limit=${encodeURIComponent(limit)}`);
  }
  tree(id) { return this.request(`/v1/runs/${encodeURIComponent(id)}/tree`); }
  spawn(id, input = {}) {
    return this.request(`/v1/runs/${encodeURIComponent(id)}/spawn`, { method: 'POST', body: JSON.stringify(input) });
  }
  complete(id, input = {}) { return this.request(`/v1/runs/${encodeURIComponent(id)}/complete`, { method: 'POST', body: JSON.stringify(input) }); }
  cancel(id) { return this.request(`/v1/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' }); }
  timeout(id, input = {}) {
    return this.request(`/v1/runs/${encodeURIComponent(id)}/timeout`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  receipt(id) { return this.request(`/v1/runs/${encodeURIComponent(id)}/receipt`); }
  // Hosted spend ledger (account policy + run-tree reservations). Not available to the local database client.
  reserveSpend(id, input = {}) {
    return this.request(`/v1/runs/${encodeURIComponent(id)}/spend/reserve`, { method: 'POST', redirect: 'error', body: JSON.stringify(input) });
  }
  recordSpend(id, input = {}) {
    return this.request(`/v1/runs/${encodeURIComponent(id)}/spend/record`, { method: 'POST', redirect: 'error', body: JSON.stringify(input) });
  }
  getSpend(id) { return this.request(`/v1/runs/${encodeURIComponent(id)}/spend`, { redirect: 'error' }); }

  requestApproval(input = {}) {
    return this.request('/v1/approvals', { method: 'POST', body: JSON.stringify(input) });
  }
  approvals(options = {}) {
    const query = new URLSearchParams();
    if (options.run_id || options.runId) query.set('run_id', options.run_id || options.runId);
    if (options.status) query.set('status', options.status);
    if (options.limit != null) query.set('limit', String(options.limit));
    return this.request('/v1/approvals' + (query.size ? '?' + query.toString() : ''));
  }
  getApproval(id) { return this.request(`/v1/approvals/${encodeURIComponent(id)}`); }
  decideApproval(id, input = {}) {
    return this.request(`/v1/approvals/${encodeURIComponent(id)}/decision`, {
      method: 'POST', body: JSON.stringify(input),
    });
  }
}

export function createAgentControlClient({
  cwd = process.cwd(),
  url = globalThis.process?.env?.AGENTSAM_CONTROL_PLANE_URL || '',
  token = globalThis.process?.env?.AGENTSAM_CONTROL_PLANE_TOKEN || globalThis.process?.env?.AGENTSAM_API_KEY || '',
  local = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (local) return new LocalAgentControlClient({ cwd });
  if (clean(url)) return new HttpAgentControlClient({ baseUrl: url, token, fetchImpl });
  const error = new Error(
    'agentsam_control_plane_url_required: set AGENTSAM_CONTROL_PLANE_URL or select the explicit local development database',
  );
  error.code = 'agentsam_control_plane_url_required';
  throw error;
}


/**
 * Resolve the same account authority and Local Studio production host used by
 * the Node CLI. This is the default for cross-language SDK clients; callers do
 * not need to copy OAuth tokens or manually configure a control-plane URL.
 */
export async function createAuthorizedAgentControlClient({
  cwd = globalThis.process?.cwd?.() || '.',
  url = globalThis.process?.env?.AGENTSAM_CONTROL_PLANE_URL || '',
  token = '',
  local = false,
  env = globalThis.process?.env,
  fetchImpl = globalThis.fetch,
  resolveAuthority = null,
} = {}) {
  if (local) return new LocalAgentControlClient({ cwd });

  const explicitToken = clean(token || env?.AGENTSAM_CONTROL_PLANE_TOKEN);
  const authority = explicitToken
    ? { value: explicitToken, kind: 'explicit' }
    : await (resolveAuthority || (await import('../lib/auth.js')).resolveAccountAuthority)({ env });
  if (!clean(authority?.value)) {
    const error = new Error(authority?.error || 'agentsam_account_auth_required');
    error.code = authority?.error || 'agentsam_account_auth_required';
    throw error;
  }

  const configuredUrl = clean(url || env?.AGENTSAM_CONTROL_PLANE_URL);
  const origin = configuredUrl || (await import('../lib/app-authority.js')).resolveLocalStudioHostOrigin();
  if (!origin) {
    const error = new Error('agentsam_local_studio_host_not_registered');
    error.code = 'agentsam_local_studio_host_not_registered';
    throw error;
  }
  const baseUrl = /\/api\/agent-control\/?$/i.test(origin)
    ? origin.replace(/\/+$/, '')
    : origin.replace(/\/+$/, '') + '/api/agent-control';
  const resolver = resolveAuthority || (await import('../lib/auth.js')).resolveAccountAuthority;
  // An account API key and an interactive login are separate credentials. A
  // rejected key is never swapped for the stored session (which may carry more
  // authority than a key provisioned to an agent or CI job); only an expired or
  // revoked *session* is refreshed, because that is the same credential.
  const refreshable = !explicitToken && authority.kind !== 'agentsam_api_key';
  return new HttpAgentControlClient({
    baseUrl,
    token: authority.value,
    fetchImpl,
    // 401 on a stored login → refresh that same login once. A key has no hook:
    // the caller sees reauthentication_required naming the rejected key.
    onUnauthorized: refreshable ? async () => {
      const next = await resolver({ env, credentialRole: 'session', forceRefresh: true });
      return next?.value || '';
    } : null,
    credentialKind: authority.kind,
    env,
    hostOrigin: origin,
  });
}
