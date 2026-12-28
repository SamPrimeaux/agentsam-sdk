/**
 * Cloudflare runtime inventory for Machines & Runtimes: container
 * applications/instances/usage, Durable Object namespaces/objects, Durable
 * Object metrics, Worker deployments, and Workers Observability issues.
 *
 * One provider (Cloudflare), two modes (Sandbox is the agent-facing
 * environment powered by Containers; Containers are the Linux microVM
 * primitive). Everything is read with the account's own Cloudflare OAuth
 * grant — never a platform token.
 *
 * There are no dead-end "unavailable" states: every section is either
 * `ready` with real data or `repair` with a click/connect action the UI
 * renders as a modal (connect Cloudflare, add a named permission, choose
 * an account, or retry). A partial failure repairs only its own section;
 * the rest of the inventory stays usable.
 */
import {
  assessCapabilityAuthorization,
  loadProviderPermissionCatalog,
  resolveCloudflareCredential,
} from '@inneranimalmedia/agentsam-connector-cloudflare';
import { createPluginOAuthPermissionRegistry } from './cloudflare-plugin-permission-registry.js';

const API_BASE = 'https://api.cloudflare.com/client/v4';
const ROUTE = '/api/runtime/cloudflare';
const WORKERS_ROUTE = ROUTE + '/workers';
const WORKERS_PAGE_SIZE = 50;
const WORKERS_MAX_PAGE = 1000;
const WORKER_DEPLOYMENT_LIMIT = 20;
const WORKER_ISSUE_LIMIT = 25;
const WORKER_ID_PATTERN = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/;
const WORKER_NAME_PATTERN = /^[a-z0-9_][a-z0-9_-]{0,127}$/;
const RANGES = { '24h': 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000, '30d': 30 * 24 * 60 * 60 * 1000 };
const MAX_APPLICATIONS = 25;
const MAX_INSTANCES = 50;
const MAX_NAMESPACES = 100;
const MAX_OBJECT_NAMESPACES = 6;
const MAX_DEPLOYMENT_SCRIPTS = 5;
const MAX_DEPLOYMENTS = 8;
const MAX_ISSUES = 25;

/** Capability each section needs, in plain English for the repair modal. */
export const SECTION_CAPABILITIES = {
  containers: { capability: 'cloudflare.containers', label: 'Workers Containers' },
  usage: { capability: 'cloudflare.containers', label: 'Workers Containers' },
  durable_objects: { capability: 'cloudflare.workers', label: 'Workers' },
  deployments: { capability: 'cloudflare.workers', label: 'Workers' },
  metrics: { capability: 'cloudflare.analytics', label: 'Account Analytics' },
  observability: { capability: 'cloudflare.workers.observability', label: 'Workers Observability' },
};
const ALL_CAPABILITIES = [...new Set(Object.values(SECTION_CAPABILITIES).map((row) => row.capability))];

const clean = (value) => (value == null ? '' : String(value).trim());
const num = (value) => (value != null && Number.isFinite(Number(value)) ? Number(value) : null);
const sum = (rows, pick) => rows.reduce((total, row) => total + (num(pick(row)) || 0), 0);

const reply = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
});

function repair(kind, title, description, actionLabel, extra = {}) {
  return { kind, title, description, action_label: actionLabel, capabilities: ALL_CAPABILITIES, ...extra };
}

export function connectRepair(reconnect = false) {
  return repair(
    'connect',
    reconnect ? 'Reconnect Cloudflare' : 'Connect Cloudflare',
    reconnect
      ? 'Your Cloudflare authorization needs to be renewed before AgentSam can read your containers, Durable Objects, and metrics. One click re-authorizes with the permissions this page uses, then brings you right back here.'
      : 'Connect your Cloudflare account to see and monitor your containers, Durable Objects, deployments, and metrics here. AgentSam reads them with your own Cloudflare authorization and brings you right back to this page.',
    reconnect ? 'Reconnect Cloudflare' : 'Connect Cloudflare',
  );
}

export function permissionRepair(section, missingScopes = []) {
  const { capability, label } = SECTION_CAPABILITIES[section] || { capability: 'cloudflare.workers', label: 'Workers' };
  return repair(
    'add_permission',
    `Add the ${label} permission`,
    `Your Cloudflare connection works, but it does not include ${label} access yet, so this part cannot load. Add that one permission and you will land back here with it working.`,
    `Add ${label} permission`,
    { capabilities: [capability], missing_scopes: missingScopes },
  );
}

export function chooseAccountRepair(accounts = []) {
  return repair(
    'choose_account',
    'Choose your Cloudflare account',
    'Your Cloudflare authorization covers more than one account. Pick the account whose containers and Durable Objects you want to monitor here.',
    'Use this account',
    { accounts },
  );
}

export function retryRepair(sectionLabel) {
  return repair(
    'retry',
    `Cloudflare did not answer for ${sectionLabel}`,
    'Your connection and permissions are fine — Cloudflare just did not return this data. Try again; everything else on this page keeps working meanwhile.',
    'Try again',
    { capabilities: [] },
  );
}

const sectionRepair = (section, repairAction) => ({ state: 'repair', repair: repairAction, section });

// ---------------------------------------------------------------------------
// Normalizers (pure; unit-tested)
// ---------------------------------------------------------------------------

export function normalizeContainerApplication(app) {
  if (!app || typeof app !== 'object' || !clean(app.id)) return null;
  const config = app.configuration && typeof app.configuration === 'object' ? app.configuration : {};
  const logs = app.observability?.logs ?? config.observability?.logs;
  return {
    id: clean(app.id),
    name: clean(app.name) || clean(app.id),
    image: clean(config.image || app.image) || null,
    version: num(app.version),
    created_at: clean(app.created_at) || null,
    updated_at: clean(app.updated_at) || null,
    max_instances: num(app.max_instances ?? config.max_instances),
    instances_reported: num(app.instances),
    durable_object_namespace_id: clean(app.durable_object_namespace_id) || null,
    sandbox: /sandbox/i.test(clean(app.name)) || /cloudflare\/sandbox/i.test(clean(config.image)),
    vcpu: num(config.vcpu),
    memory: clean(config.memory) || (num(config.memory_mib) ? `${num(config.memory_mib)} MiB` : null),
    disk: clean(config.disk?.size) || (num(config.disk?.size_mb) ? `${num(config.disk.size_mb)} MB` : null),
    logs_enabled: typeof logs?.enabled === 'boolean' ? logs.enabled : null,
    ssh_enabled: config.wrangler_ssh?.enabled === true,
    health: clean(app.health?.status || app.health) || null,
    instances: [],
    instances_repair: null,
  };
}

export function normalizeContainerInstance(instance) {
  if (!instance || typeof instance !== 'object' || !clean(instance.id)) return null;
  const status = instance.status && typeof instance.status === 'object' ? instance.status : {};
  const config = instance.configuration && typeof instance.configuration === 'object' ? instance.configuration : {};
  return {
    id: clean(instance.id),
    name: clean(instance.name) || null,
    image: clean(instance.image) || null,
    state: clean(status.state || instance.state).toLowerCase() || 'unknown',
    state_updated_at: clean(status.updated_at) || null,
    exit_code: num(status.exit_code),
    location: clean(instance.location?.name || instance.location?.region || instance.location) || null,
    vcpu: num(config.vcpu),
    memory: clean(config.memory) || null,
  };
}

export function normalizeNamespace(row) {
  if (!row || typeof row !== 'object' || !clean(row.id)) return null;
  return {
    id: clean(row.id),
    name: clean(row.name) || clean(row.id),
    class_name: clean(row.class) || null,
    script: clean(row.script) || null,
    sqlite: row.use_sqlite === true,
    objects: null,
    objects_repair: null,
  };
}

export function normalizeDeployment(row) {
  if (!row || typeof row !== 'object' || !clean(row.id)) return null;
  return {
    id: clean(row.id),
    source: clean(row.source) || null,
    strategy: clean(row.strategy) || null,
    author_email: clean(row.author_email) || null,
    message: clean(row.annotations?.['workers/message']) || null,
    triggered_by: clean(row.annotations?.['workers/triggered_by']) || null,
    versions: (Array.isArray(row.versions) ? row.versions : []).map((version) => ({
      version_id: clean(version?.version_id) || null,
      percentage: num(version?.percentage),
    })).filter((version) => version.version_id),
    created_on: clean(row.created_on) || null,
  };
}

export function normalizeIssue(row) {
  if (!row || typeof row !== 'object' || !clean(row.id)) return null;
  const stamp = (value) => {
    const n = num(value);
    return n && n > 0 ? new Date(n > 1e12 ? n : n * 1000).toISOString() : null;
  };
  return {
    id: clean(row.id),
    service: clean(row.service) || null,
    title: clean(row.title) || 'Worker issue',
    type: clean(row.type) || null,
    status: clean(row.status) || null,
    count: num(row.count),
    first_observed: stamp(row.firstObserved),
    last_observed: stamp(row.lastObserved),
  };
}

/**
 * Aggregate Durable Object GraphQL rows into per-namespace metrics.
 * Units verified against the live schema: invocation wallTime/cpuTime are
 * microseconds, periodic duration is billable GB-seconds, activeTime is
 * microseconds, storage operations are rows read + written + deletes.
 */
export function aggregateDurableObjectMetrics(invocationRows = [], periodicRows = [], storageRows = []) {
  const byNamespace = new Map();
  const ensure = (namespaceId) => {
    if (!byNamespace.has(namespaceId)) {
      byNamespace.set(namespaceId, {
        namespace_id: namespaceId,
        script: null,
        requests: 0,
        errors: 0,
        wall_time_us: 0,
        response_body_bytes: 0,
        by_type: {},
        by_status: {},
        instances: new Map(),
        billable_duration_gb_s: 0,
        active_time_us: 0,
        cpu_time_us: 0,
        storage_operations: 0,
        rows_read: 0,
        rows_written: 0,
        storage_deletes: 0,
        subrequests: 0,
        exceeded_cpu_errors: 0,
        exceeded_memory_errors: 0,
        fatal_internal_errors: 0,
        memory_p50_bytes: null,
        memory_p95_bytes: null,
        memory_max_bytes: null,
        stored_bytes: null,
      });
    }
    return byNamespace.get(namespaceId);
  };

  for (const row of invocationRows) {
    const dims = row?.dimensions || {};
    if (!clean(dims.namespaceId)) continue;
    const entry = ensure(clean(dims.namespaceId));
    entry.script = entry.script || clean(dims.scriptName) || null;
    const requests = num(row?.sum?.requests) || 0;
    entry.requests += requests;
    entry.errors += num(row?.sum?.errors) || 0;
    entry.wall_time_us += num(row?.sum?.wallTime) || 0;
    entry.response_body_bytes += num(row?.sum?.responseBodySize) || 0;
    const type = clean(dims.type) || 'other';
    const status = clean(dims.status) || 'unknown';
    entry.by_type[type] = (entry.by_type[type] || 0) + requests;
    entry.by_status[status] = (entry.by_status[status] || 0) + requests;
    const name = clean(dims.name);
    if (name) {
      const instance = entry.instances.get(name) || { name, requests: 0, errors: 0, wall_time_us: 0 };
      instance.requests += requests;
      instance.errors += num(row?.sum?.errors) || 0;
      instance.wall_time_us += num(row?.sum?.wallTime) || 0;
      entry.instances.set(name, instance);
    }
  }

  for (const row of periodicRows) {
    const dims = row?.dimensions || {};
    if (!clean(dims.namespaceId)) continue;
    const entry = ensure(clean(dims.namespaceId));
    const s = row?.sum || {};
    entry.billable_duration_gb_s += num(s.duration) || 0;
    entry.active_time_us += num(s.activeTime) || 0;
    entry.cpu_time_us += num(s.cpuTime) || 0;
    entry.rows_read += num(s.rowsRead) || 0;
    entry.rows_written += num(s.rowsWritten) || 0;
    entry.storage_deletes += num(s.storageDeletes) || 0;
    entry.storage_operations += (num(s.rowsRead) || 0) + (num(s.rowsWritten) || 0) + (num(s.storageDeletes) || 0);
    entry.subrequests += num(s.subrequests) || 0;
    entry.exceeded_cpu_errors += num(s.exceededCpuErrors) || 0;
    entry.exceeded_memory_errors += num(s.exceededMemoryErrors) || 0;
    entry.fatal_internal_errors += num(s.fatalInternalErrors) || 0;
    const p50 = num(row?.quantiles?.memoryUsageBytesP50);
    const p95 = num(row?.quantiles?.memoryUsageBytesP95);
    const max = num(row?.max?.memoryUsageBytes);
    if (p50 != null) entry.memory_p50_bytes = Math.max(entry.memory_p50_bytes || 0, p50);
    if (p95 != null) entry.memory_p95_bytes = Math.max(entry.memory_p95_bytes || 0, p95);
    if (max != null) entry.memory_max_bytes = Math.max(entry.memory_max_bytes || 0, max);
  }

  for (const row of storageRows) {
    const ids = Array.isArray(row?.dimensions?.namespaceIds) ? row.dimensions.namespaceIds.map(clean).filter(Boolean) : [];
    // Only attribute stored bytes when the row names exactly one namespace;
    // a shared row must not invent per-namespace storage.
    if (ids.length !== 1) continue;
    const entry = ensure(ids[0]);
    const stored = num(row?.max?.storedBytes);
    if (stored != null) entry.stored_bytes = Math.max(entry.stored_bytes || 0, stored);
  }

  const namespaces = [...byNamespace.values()]
    .map((entry) => ({
      ...entry,
      instances: [...entry.instances.values()].sort((a, b) => b.requests - a.requests).slice(0, 10),
    }))
    .sort((a, b) => b.requests - a.requests);

  return {
    namespaces,
    totals: {
      requests: sum(namespaces, (row) => row.requests),
      errors: sum(namespaces, (row) => row.errors),
      wall_time_us: sum(namespaces, (row) => row.wall_time_us),
      billable_duration_gb_s: sum(namespaces, (row) => row.billable_duration_gb_s),
      storage_operations: sum(namespaces, (row) => row.storage_operations),
      active_time_us: sum(namespaces, (row) => row.active_time_us),
      cpu_time_us: sum(namespaces, (row) => row.cpu_time_us),
    },
  };
}

// ---------------------------------------------------------------------------
// Cloudflare API access through the account OAuth grant
// ---------------------------------------------------------------------------

class CloudflareApiError extends Error {
  constructor(status, messages = []) {
    super(`cloudflare_http_${status}`);
    this.status = status;
    this.messages = messages;
  }
}

async function cloudflareGet(fetchImpl, credential, path, { envelope = false } = {}) {
  const response = await fetchImpl(`${API_BASE}/accounts/${encodeURIComponent(credential.accountId)}${path}`, {
    headers: { authorization: `Bearer ${credential.bearerToken}`, accept: 'application/json' },
    redirect: 'error',
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.success === false) {
    throw new CloudflareApiError(
      response.status,
      (Array.isArray(payload?.errors) ? payload.errors : []).slice(0, 3)
        .map((item) => clean(item?.message).slice(0, 200)).filter(Boolean),
    );
  }
  return envelope ? payload : payload?.result;
}

const METRICS_QUERY = `query($accountTag:String!,$since:Time!){
  viewer{accounts(filter:{accountTag:$accountTag}){
    invocations:durableObjectsInvocationsAdaptiveGroups(limit:1000,filter:{datetime_geq:$since}){
      dimensions{namespaceId scriptName name type status}
      sum{requests errors wallTime responseBodySize}}
    periodic:durableObjectsPeriodicGroups(limit:1000,filter:{datetime_geq:$since}){
      dimensions{namespaceId name}
      sum{duration activeTime cpuTime rowsRead rowsWritten storageDeletes subrequests exceededCpuErrors exceededMemoryErrors fatalInternalErrors}
      max{memoryUsageBytes activeWebsocketConnections}
      quantiles{memoryUsageBytesP50 memoryUsageBytesP95}}
    storage:durableObjectsStorageGroups(limit:100,filter:{datetime_geq:$since}){
      dimensions{namespaceIds} max{storedBytes}}
  }}}`;

async function cloudflareGraphql(fetchImpl, credential, sinceIso) {
  const response = await fetchImpl(`${API_BASE}/graphql`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${credential.bearerToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ query: METRICS_QUERY, variables: { accountTag: credential.accountId, since: sinceIso } }),
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(25_000) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || (Array.isArray(payload?.errors) && payload.errors.length)) {
    throw new CloudflareApiError(
      response.status,
      (Array.isArray(payload?.errors) ? payload.errors : []).slice(0, 3)
        .map((item) => clean(item?.message).slice(0, 200)).filter(Boolean),
    );
  }
  return payload?.data?.viewer?.accounts?.[0] || {};
}

/** Map a failed section call to its repair action — never a dead end. */
export function repairForError(section, error) {
  const status = num(error?.status);
  if (status === 401) return connectRepair(true);
  if (status === 403) return permissionRepair(section);
  return retryRepair(SECTION_CAPABILITIES[section]?.label || 'this section');
}

async function runSection(section, authorization, work) {
  if (authorization?.status === 'needs_authorization') {
    return sectionRepair(section, permissionRepair(section, authorization.missing_scopes || []));
  }
  try {
    return { state: 'ready', section, ...(await work()) };
  } catch (error) {
    return sectionRepair(section, repairForError(section, error));
  }
}

/** Resolve only the authenticated owner's selected OAuth account. No service-token fallback. */
async function prepareCloudflareRead(env, ownerId, {
  resolveCredential = resolveCloudflareCredential,
  loadPermissionCatalog = async (currentEnv) => loadProviderPermissionCatalog(
    createPluginOAuthPermissionRegistry(currentEnv), 'cloudflare',
  ),
  fetchImpl = fetch,
  capabilityId,
  reject = (repair) => ({ repair }),
} = {}) {
  if (!ownerId) return reject(connectRepair());

  let credential;
  try {
    credential = await resolveCredential({
      env, ownerId, capabilityId, authMode: 'oauth', fetchImpl,
    });
  } catch (error) {
    if (error?.code === 'cloudflare_account_selection_required' && Array.isArray(error.accounts)) {
      return reject(chooseAccountRepair(error.accounts.map((row) => ({
        id: clean(row.accountIdentifier || row.connectionId || row.id),
        label: clean(row.accountLabel || row.label) || 'Cloudflare account',
      })).filter((row) => row.id)));
    }
    return reject(connectRepair(error?.code === 'cloudflare_reconnect_required'));
  }
  if (credential?.status === 'configuration_required') {
    return reject(chooseAccountRepair((credential.accounts || []).map((row) => ({
      id: clean(row.accountIdentifier || row.connectionId || row.id),
      label: clean(row.accountLabel || row.label) || 'Cloudflare account',
    })).filter((row) => row.id)));
  }
  if (credential?.error === 'cloudflare_reconnect_required') return reject(connectRepair(true));
  if (credential?.status !== 'ready' || !credential.bearerToken || !credential.accountId) {
    return reject(connectRepair());
  }

  let permissionCatalog = null;
  try { permissionCatalog = await loadPermissionCatalog(env); }
  catch { /* The live API probe decides; a missing catalog never bypasses OAuth. */ }
  return { credential, permissionCatalog };
}

export async function loadCloudflareRuntime(env, ownerId, options = {}) {
  const {
    fetchImpl = fetch,
    range = '24h',
    resolveCredential = resolveCloudflareCredential,
    loadPermissionCatalog = async (currentEnv) => loadProviderPermissionCatalog(
      createPluginOAuthPermissionRegistry(currentEnv), 'cloudflare',
    ),
    assessAuthorization = assessCapabilityAuthorization,
    now = Date.now(),
  } = options;
  const rangeKey = RANGES[range] ? range : '24h';
  const since = new Date(now - RANGES[rangeKey]).toISOString();
  const base = { ok: true, range: rangeKey, since, checked_at: Math.floor(now / 1000) };

  const blocked = (connectionRepair, account = null) => ({
    ...base,
    account,
    connection: { state: 'repair', repair: connectionRepair },
    sections: Object.fromEntries(
      Object.keys(SECTION_CAPABILITIES).map((section) => [section, sectionRepair(section, connectionRepair)]),
    ),
  });

  const context = await prepareCloudflareRead(env, ownerId, {
    fetchImpl, resolveCredential, loadPermissionCatalog, capabilityId: 'cloudflare.containers',
  });
  if (context.repair) return blocked(context.repair);
  const { credential, permissionCatalog } = context;

  const authorizationFor = (section) => {
    try {
      return assessAuthorization(
        SECTION_CAPABILITIES[section].capability, credential.grantedScopes || [], permissionCatalog,
      );
    } catch { return null; }
  };

  const metricsPromise = runSection('metrics', authorizationFor('metrics'), async () => {
    const account = await cloudflareGraphql(fetchImpl, credential, since);
    return aggregateDurableObjectMetrics(account.invocations, account.periodic, account.storage);
  });

  const containersPromise = runSection('containers', authorizationFor('containers'), async () => {
    const result = await cloudflareGet(fetchImpl, credential, `/containers/applications?per_page=${MAX_APPLICATIONS}`);
    const applications = (Array.isArray(result) ? result : []).map(normalizeContainerApplication).filter(Boolean);
    await Promise.all(applications.map(async (application) => {
      try {
        const instances = await cloudflareGet(
          fetchImpl, credential,
          `/containers/applications/${encodeURIComponent(application.id)}/instances-v2?per_page=${MAX_INSTANCES}`,
        );
        application.instances = (Array.isArray(instances) ? instances : [])
          .map(normalizeContainerInstance).filter(Boolean);
      } catch (error) {
        application.instances_repair = repairForError('containers', error);
      }
    }));
    return { applications, truncated: applications.length >= MAX_APPLICATIONS };
  });

  const usagePromise = runSection('usage', authorizationFor('usage'), async () => {
    const result = await cloudflareGet(fetchImpl, credential, '/containers/usage');
    return {
      usage: result?.usage || null,
      maximum: result?.maximum || null,
      utilization: result?.utilization || null,
    };
  });

  const namespacesPromise = runSection('durable_objects', authorizationFor('durable_objects'), async () => {
    const result = await cloudflareGet(
      fetchImpl, credential, `/workers/durable_objects/namespaces?per_page=${MAX_NAMESPACES}`,
    );
    return { namespaces: (Array.isArray(result) ? result : []).map(normalizeNamespace).filter(Boolean) };
  });

  const observabilityPromise = runSection('observability', authorizationFor('observability'), async () => {
    const result = await cloudflareGet(fetchImpl, credential, `/workers/observability/issues?limit=${MAX_ISSUES}`);
    const issues = (Array.isArray(result) ? result : []).map(normalizeIssue).filter(Boolean);
    return { issues, active: issues.filter((issue) => issue.status === 'active').length };
  });

  const [metrics, containers, usage, durableObjects, observability] = await Promise.all([
    metricsPromise, containersPromise, usagePromise, namespacesPromise, observabilityPromise,
  ]);

  // Objects (the Data Studio list) for namespaces with activity or a
  // container application behind them — bounded, never every namespace.
  if (durableObjects.state === 'ready') {
    const activeIds = new Set((metrics.namespaces || []).filter((row) => row.requests > 0).map((row) => row.namespace_id));
    const containerIds = new Set((containers.applications || [])
      .map((app) => app.durable_object_namespace_id).filter(Boolean));
    const targets = durableObjects.namespaces
      .filter((row) => activeIds.has(row.id) || containerIds.has(row.id))
      .slice(0, MAX_OBJECT_NAMESPACES);
    await Promise.all(targets.map(async (namespace) => {
      try {
        const objects = await cloudflareGet(
          fetchImpl, credential,
          `/workers/durable_objects/namespaces/${encodeURIComponent(namespace.id)}/objects?limit=100`,
        );
        namespace.objects = (Array.isArray(objects) ? objects : []).map((row) => ({
          id: clean(row?.id),
          has_stored_data: row?.hasStoredData === true,
        })).filter((row) => row.id);
      } catch (error) {
        namespace.objects_repair = repairForError('durable_objects', error);
      }
    }));
  }

  // Deployment/version history for the Workers behind active namespaces and
  // container applications.
  const deployments = await runSection('deployments', authorizationFor('deployments'), async () => {
    const namespaceById = new Map((durableObjects.namespaces || []).map((row) => [row.id, row]));
    const scripts = [];
    for (const row of metrics.namespaces || []) {
      const script = row.script || namespaceById.get(row.namespace_id)?.script;
      if (script && !scripts.includes(script)) scripts.push(script);
    }
    for (const app of containers.applications || []) {
      const script = namespaceById.get(app.durable_object_namespace_id)?.script;
      if (script && !scripts.includes(script)) scripts.push(script);
    }
    const targets = scripts.slice(0, MAX_DEPLOYMENT_SCRIPTS);
    const byScript = await Promise.all(targets.map(async (script) => {
      try {
        const result = await cloudflareGet(
          fetchImpl, credential, `/workers/scripts/${encodeURIComponent(script)}/deployments`,
        );
        const rows = Array.isArray(result?.deployments) ? result.deployments : Array.isArray(result) ? result : [];
        return {
          script,
          deployments: rows.map(normalizeDeployment).filter(Boolean).slice(0, MAX_DEPLOYMENTS),
          repair: null,
        };
      } catch (error) {
        return { script, deployments: [], repair: repairForError('deployments', error) };
      }
    }));
    return { scripts: byScript };
  });

  return {
    ...base,
    account: {
      id: credential.accountId,
      label: clean(credential.accountLabel) || credential.accountId,
    },
    connection: { state: 'connected' },
    sections: {
      containers,
      usage,
      durable_objects: durableObjects,
      metrics,
      deployments,
      observability,
    },
  };
}

/** Only metadata required by the UI; never pass env, bindings, script content, or tokens. */
export function normalizeWorker(row) {
  if (!row || typeof row !== 'object') return null;
  const id = clean(row.id);
  const name = clean(row.name);
  if (!WORKER_ID_PATTERN.test(id) || !WORKER_NAME_PATTERN.test(name)) return null;
  const boolean = (value) => typeof value === 'boolean' ? value : null;
  const date = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
  return {
    id, name,
    created_on: date(row.created_on),
    updated_on: date(row.updated_on),
    deployed_on: date(row.deployed_on),
    logpush: boolean(row.logpush),
    observability_enabled: boolean(row.observability?.enabled),
    issues_enabled: boolean(row.observability?.issues?.enabled),
  };
}

function workersRepair(repairAction) {
  if (repairAction.kind === 'connect') return {
    ...repairAction,
    description: 'Connect or renew your selected Cloudflare account to inspect Workers, deployments and observability issues using your own authorization.',
    capabilities: ['cloudflare.workers', 'cloudflare.workers.observability'],
  };
  if (repairAction.kind === 'choose_account') return {
    ...repairAction,
    description: 'Choose which authorized Cloudflare account to inspect.',
    capabilities: ['cloudflare.workers', 'cloudflare.workers.observability'],
  };
  return repairAction;
}

function pageMetadata(payload, rows, page, pageSize) {
  const info = payload?.result_info;
  const total = num(info?.total_count);
  const totalPages = num(info?.total_pages);
  const hasMore = totalPages != null ? page < totalPages
    : total != null ? page * pageSize < total : rows.length >= pageSize;
  return { page, page_size: pageSize, total, has_more: hasMore };
}

/** Dedicated bounded Workers inventory and detail. One account-scoped request
 * for inventory; detail fetches one metadata row, one page of deployments, and
 * one service-filtered page of observability issues. No runtime-wide scans. */
export async function loadCloudflareWorkers(env, ownerId, options = {}) {
  const {
    fetchImpl = fetch, page = 1, worker = null, now = Date.now(),
    assessAuthorization = assessCapabilityAuthorization,
  } = options;
  if (!Number.isSafeInteger(page) || page < 1 || page > WORKERS_MAX_PAGE
      || (worker != null && !WORKER_ID_PATTERN.test(worker))) {
    throw new Error('invalid_workers_query');
  }
  const base = { ok: true, checked_at: Math.floor(now / 1000), account: null };
  const context = await prepareCloudflareRead(env, ownerId, {
    ...options, fetchImpl, capabilityId: 'cloudflare.workers',
  });
  const blocked = (repairAction, account = null) => ({
    ...base, account, connection: { state: 'repair', repair: workersRepair(repairAction) },
    inventory: null, detail: null,
  });
  if (context.repair) return blocked(context.repair);
  const { credential, permissionCatalog } = context;
  const account = { id: credential.accountId, label: clean(credential.accountLabel) || credential.accountId };
  const authorizationFor = (capability) => {
    try { return assessAuthorization(capability, credential.grantedScopes || [], permissionCatalog); }
    catch { return null; }
  };
  const authorization = authorizationFor('cloudflare.workers');
  // Preserve the existing OAuth-backed API probe when grant catalog metadata
  // is unavailable. A known missing scope never triggers an upstream read.
  if (authorization?.status === 'needs_authorization') {
    return blocked(permissionRepair('deployments', authorization.missing_scopes || []), account);
  }
  const connected = { ...base, account, connection: { state: 'connected' } };
  if (!worker) {
    const inventory = await runSection('deployments', authorization, async () => {
      const payload = await cloudflareGet(fetchImpl, credential,
        `/workers/workers?page=${page}&per_page=${WORKERS_PAGE_SIZE}&order_by=name&order=asc`, { envelope: true });
      if (!Array.isArray(payload?.result)) throw new Error('invalid_worker_inventory');
      const rows = payload.result;
      const meta = pageMetadata(payload, rows, page, WORKERS_PAGE_SIZE);
      return {
        items: rows.slice(0, WORKERS_PAGE_SIZE).map(normalizeWorker).filter(Boolean),
        ...meta,
        has_next: meta.has_more && page < WORKERS_MAX_PAGE,
        limit_reached: meta.has_more && page >= WORKERS_MAX_PAGE,
      };
    });
    if (inventory.state === 'repair') inventory.repair = workersRepair(inventory.repair);
    return { ...connected, inventory, detail: null };
  }

  let selected;
  try {
    // The account in the URI comes exclusively from the resolved OAuth grant.
    // The Worker id/name is validated, encoded, and then confirmed by that account's GET.
    selected = normalizeWorker(await cloudflareGet(fetchImpl, credential,
      `/workers/workers/${encodeURIComponent(worker)}`));
    if (!selected || (selected.id !== worker && selected.name !== worker)) {
      throw new Error('invalid_worker_detail');
    }
  } catch (error) {
    return { ...connected, inventory: null, detail: error?.status === 404
      ? { state: 'missing' }
      : { state: 'repair', repair: workersRepair(repairForError('deployments', error)) } };
  }
  const [deployments, observability] = await Promise.all([
    runSection('deployments', authorization, async () => {
      const payload = await cloudflareGet(fetchImpl, credential,
        `/workers/scripts/${encodeURIComponent(selected.name)}/deployments?page=1&per_page=${WORKER_DEPLOYMENT_LIMIT}`,
        { envelope: true });
      const rows = payload?.result?.deployments;
      if (!Array.isArray(rows)) throw new Error('invalid_worker_deployments');
      // Newest-first is the provider's documented deployment order. Do not
      // surface free-form annotations, author email, or source code.
      const items = rows.slice(0, WORKER_DEPLOYMENT_LIMIT).map(normalizeDeployment).filter(Boolean)
        .map(({ id, created_on, source, strategy, versions }) => ({
          id, created_on, source, strategy, versions: versions.slice(0, 25),
        }));
      return { items, truncated: pageMetadata(payload, rows, 1, WORKER_DEPLOYMENT_LIMIT).has_more };
    }),
    runSection('observability', authorizationFor('cloudflare.workers.observability'), async () => {
      const payload = await cloudflareGet(fetchImpl, credential,
        `/workers/observability/issues?page=1&perPage=${WORKER_ISSUE_LIMIT}&orderBy=lastObserved&order=desc&service=${encodeURIComponent(selected.name)}`,
        { envelope: true });
      const rows = payload?.result;
      if (!Array.isArray(rows)) throw new Error('invalid_worker_issues');
      // Filter again in case an upstream implementation ignored the service
      // query, and project metadata only (no exception messages or stack).
      const items = rows.slice(0, WORKER_ISSUE_LIMIT).filter((row) => row?.service === selected.name)
        .map((row) => normalizeIssue(row)).filter(Boolean)
        .map(({ id, type, status, count, first_observed, last_observed }) => ({
          id, type, status, count, first_observed, last_observed,
        }));
      return { items, truncated: pageMetadata(payload, rows, 1, WORKER_ISSUE_LIMIT).has_more
        || rows.slice(0, WORKER_ISSUE_LIMIT).some((row) => row?.service !== selected.name) };
    }),
  ]);
  for (const section of [deployments, observability]) {
    if (section.state === 'repair') section.repair = workersRepair(section.repair);
  }
  return { ...connected, inventory: null, detail: { state: 'ready', worker: selected, deployments, observability } };
}

export async function handleCloudflareRuntimeRoute(request, env, { sessionAccount, loadWorkers = loadCloudflareWorkers } = {}) {
  const url = new URL(request.url);
  if (url.pathname !== ROUTE && url.pathname !== WORKERS_ROUTE) return null;
  if (request.method !== 'GET') return reply({ ok: false, error: 'method_not_allowed' }, 405);
  const ownerId = sessionAccount ? await sessionAccount() : null;
  if (!ownerId) return reply({ ok: false, error: 'unauthorized' }, 401);
  if (url.pathname === WORKERS_ROUTE) {
    const rawPage = url.searchParams.get('page');
    const worker = url.searchParams.get('worker');
    const page = rawPage == null ? 1 : Number(rawPage);
    if ([...url.searchParams.keys()].some((key) => !['worker', 'page'].includes(key))
        || url.searchParams.getAll('page').length > 1 || url.searchParams.getAll('worker').length > 1
        || (rawPage != null && !/^[1-9][0-9]*$/.test(rawPage))
        || !Number.isSafeInteger(page) || page < 1 || page > WORKERS_MAX_PAGE
        || (worker != null && (!WORKER_ID_PATTERN.test(worker) || rawPage != null))) {
      return reply({ ok: false, error: 'invalid_workers_query' }, 400);
    }
    try { return reply(await loadWorkers(env, ownerId, { page, worker })); }
    catch { return reply({ ok: false, error: 'cloudflare_workers_unavailable' }, 502); }
  }

  try {
    return reply(await loadCloudflareRuntime(env, ownerId, { range: url.searchParams.get('range') || '24h' }));
  } catch (error) {
    console.warn('cloudflare_runtime_failed', String(error?.message || error).slice(0, 140));
    return reply({
      ok: true,
      range: '24h',
      checked_at: Math.floor(Date.now() / 1000),
      account: null,
      connection: { state: 'repair', repair: retryRepair('Cloudflare') },
      sections: Object.fromEntries(
        Object.keys(SECTION_CAPABILITIES).map((section) => [section, sectionRepair(section, retryRepair('Cloudflare'))]),
      ),
    });
  }
}
