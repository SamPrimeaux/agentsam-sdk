/**
 * Machines & Runtimes provider discovery and registration.
 *
 * Discovery registers what a connected provider grant can actually see into
 * the existing terminal_instances registry (provider / substrate /
 * provider_product / provider_resource_id / provider_location + metadata).
 * Registration is not execution: a discovered Cloudflare container app or
 * Google Cloud VM has no AgentSam runtime connection, so exec/PTY stay
 * false and health stays unknown until a real runtime probe exists.
 * Nothing discovered here is ever deleted; rows that stop being reported
 * keep their last verified timestamp and read as stale, not gone.
 *
 * Authority: the account's own plugin OAuth grants only (single
 * authorization). Cloudflare resolves through the Cloudflare plugin grant
 * store directly; Google Cloud through the connector OAuth owner. No
 * platform token, no agent code-mode, no caller-supplied account scope.
 */
import { createCloudflarePluginOAuthStore } from './cloudflare-plugin-oauth.js';
import { connectorStatus, resolveConnectorAccess } from './connector-oauth.js';
import { listPluginOAuthGrants } from './plugin-oauth-store.js';
import { reconcileContainerInstances } from './container-instances.js';
import { connectSandbox, execInSandbox, probeSandboxWorker, registerSandboxInstance } from './sandbox-bridge.js';

const clean = (value) => (value == null ? '' : String(value).trim());
const nowSeconds = () => Math.floor(Date.now() / 1000);

export const CLOUDFLARE_CONTAINERS_READ_SCOPES = Object.freeze(['containers.read', 'containers.write']);
export const GOOGLE_CLOUD_READ_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/cloud-platform.read-only',
  'https://www.googleapis.com/auth/compute.readonly',
  'https://www.googleapis.com/auth/cloud-platform',
]);
export const GOOGLE_CLOUD_CREATE_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

/** Bounded VM shapes the create route accepts; anything else is rejected. */
export const GOOGLE_CLOUD_CREATE_ALLOWLIST = Object.freeze({
  zones: Object.freeze(['us-central1-a', 'us-east1-b', 'us-west1-a', 'europe-west1-b', 'asia-east1-a']),
  machine_types: Object.freeze(['e2-micro', 'e2-small', 'e2-medium', 'n2-standard-2']),
  images: Object.freeze([
    { id: 'debian-12', label: 'Debian 12', source_image: 'projects/debian-cloud/global/images/family/debian-12' },
    { id: 'ubuntu-2404-lts', label: 'Ubuntu 24.04 LTS', source_image: 'projects/ubuntu-os-cloud/global/images/family/ubuntu-2404-lts-amd64' },
  ]),
  disk_gb: Object.freeze({ min: 10, max: 50, default: 20 }),
});

function parseJson(value, fallback = {}) {
  if (value && typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value || '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch { return fallback; }
}

function parseScopes(row) {
  const parsed = parseJson(row?.scopes_json, null);
  const values = Array.isArray(parsed) ? parsed : [row?.scopes_json];
  return [...new Set(values.flatMap((value) => clean(value).split(/[\s,]+/)).filter(Boolean))];
}

function newInstanceId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return 'tinst_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function discoveryError(code, status = 400, extra = {}) {
  return Object.assign(new Error(code), { code, status, ...extra });
}

/**
 * Idempotent registration keyed by account + provider + provider resource.
 * Existing rows are aligned in place (never deleted, never duplicated);
 * prior metadata keys (merge aliases, user fields) survive the refresh.
 */
export async function upsertDiscoveredInstance(db, accountId, record, at = nowSeconds()) {
  const existing = await db.prepare(
    'SELECT id, metadata_json FROM terminal_instances '
    + 'WHERE account_id = ? AND provider = ? AND provider_resource_id = ? LIMIT 1',
  ).bind(accountId, record.provider, record.providerResourceId).first();
  const metadata = {
    ...parseJson(existing?.metadata_json),
    ...record.metadata,
  };
  if (existing?.id) {
    await db.prepare(
      'UPDATE terminal_instances SET name = ?, substrate = ?, provider_product = ?, lifecycle = ?, '
      + 'provider_location = ?, hostname = ?, capabilities_json = ?, status = ?, metadata_json = ?, '
      + 'last_seen_at = ?, updated_at = ? WHERE id = ? AND account_id = ?',
    ).bind(
      record.name, record.substrate, record.providerProduct || null, record.lifecycle || 'persistent',
      record.providerLocation || null, record.hostname || null,
      JSON.stringify(record.capabilities || {}), record.status,
      JSON.stringify(metadata), at, at, existing.id, accountId,
    ).run();
    return { id: existing.id, created: false };
  }
  const id = newInstanceId();
  await db.prepare(
    'INSERT INTO terminal_instances (id, account_id, name, provider, substrate, provider_product, lifecycle, '
    + 'provider_connection_id, provider_resource_id, provider_location, hostname, platform, arch, '
    + 'capabilities_json, status, metadata_json, created_at, updated_at, last_seen_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    id, accountId, record.name, record.provider, record.substrate, record.providerProduct || null,
    record.lifecycle || 'persistent', record.providerResourceId, record.providerLocation || null,
    record.hostname || null, record.platform || null, record.arch || null,
    JSON.stringify(record.capabilities || {}), record.status, JSON.stringify(metadata), at, at, at,
  ).run();
  return { id, created: true };
}

/* ------------------------------------------------------------------ */
/* Cloudflare Containers                                               */
/* ------------------------------------------------------------------ */

/**
 * Classify a Containers application. AgentSam's own apps are recognized by
 * name/image so they can be aligned and enabled later; every other app is
 * still registered as discovered. None of them is attachable: exec/PTY
 * inside a container runs through a deployed Worker/Durable Object, not
 * through the Cloudflare API, and no such binding exists yet.
 */
export function classifyCloudflareContainerApp(app) {
  const name = clean(app?.name).toLowerCase();
  const image = clean(app?.configuration?.image || app?.image).toLowerCase();
  const haystack = `${name} ${image}`;
  if (haystack.includes('agentsam-go-worker') || haystack.includes('go-worker')) {
    return {
      classification: 'agentsam_go_worker',
      providerProduct: 'cloudflare_container',
      substrate: 'container',
      ownership: 'remote',
      executionLane: 'sandbox',
    };
  }
  if (haystack.includes('sandbox')) {
    return {
      classification: name.includes('agentsam') || image.includes('agentsam')
        ? 'agentsam_sandbox' : 'discovered_sandbox',
      providerProduct: 'cloudflare_sandbox',
      substrate: 'sandbox',
      ownership: 'sandbox',
      executionLane: 'sandbox',
    };
  }
  return {
    classification: 'discovered',
    providerProduct: 'cloudflare_container',
    substrate: 'container',
    ownership: 'remote',
    executionLane: 'sandbox',
  };
}

export function cloudflareContainerAppStatus(app, instances = []) {
  const active = Number(app?.health?.instances?.active || 0);
  const assigned = Number(app?.health?.instances?.assigned || 0);
  const running = instances.some((instance) =>
    ['running', 'active', 'healthy'].includes(clean(instance?.status?.state || instance?.state).toLowerCase()));
  if (active + assigned > 0 || running) return 'ready';
  const declared = Number(app?.instances);
  if (Number.isFinite(declared) && declared === 0) return 'stopped';
  if (instances.length) return 'stopped';
  return 'provisioning';
}

function cloudflareApiError(status, payload) {
  const messages = (Array.isArray(payload?.errors) ? payload.errors : [])
    .map((entry) => clean(entry?.message)).filter(Boolean);
  const text = messages.join(' ').toLowerCase();
  if (status === 401) return discoveryError('cloudflare_auth_failed', 401, { providerMessages: messages });
  if (status === 403 && /paid|plan|entitlement|subscription|workers paid/.test(text)) {
    return discoveryError('cloudflare_containers_plan_required', 403, { providerMessages: messages });
  }
  if (status === 403) return discoveryError('cloudflare_containers_scope_missing', 403, { providerMessages: messages });
  if (status === 429) return discoveryError('cloudflare_rate_limited', 429, { providerMessages: messages });
  return discoveryError(`cloudflare_containers_api_http_${status}`, 502, { providerMessages: messages });
}

async function cloudflareGet(fetchImpl, accessToken, path) {
  const response = await fetchImpl(`https://api.cloudflare.com/client/v4${path}`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    redirect: 'error',
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success === false) throw cloudflareApiError(response.status, payload);
  return payload;
}

export async function discoverCloudflareContainers(env, accountId, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const store = options.cloudflareStore || createCloudflarePluginOAuthStore(env);
  const selected = clean(options.cloudflareAccountId || options.account_id);
  let grant;
  try {
    grant = await store.resolveAccessToken(accountId, {
      connectionId: selected || undefined,
      fetchImpl,
    });
  } catch (error) {
    if (error?.code === 'cloudflare_account_selection_required') {
      throw discoveryError('cloudflare_account_selection_required', 409, {
        accounts: (error.accounts || []).map((row) => ({
          cloudflare_account_id: row.cloudflareAccountId || row.connectionId,
          label: row.accountLabel || null,
        })),
      });
    }
    throw discoveryError(clean(error?.code) || 'cloudflare_connection_unavailable', 503);
  }
  if (!grant?.bearerToken || !grant.accountId) {
    throw discoveryError(selected ? 'cloudflare_account_not_found' : 'cloudflare_connection_missing', 404);
  }
  const grantedScopes = Array.isArray(grant.grantedScopes) ? grant.grantedScopes : [];
  const containersScope = CLOUDFLARE_CONTAINERS_READ_SCOPES.some((scope) => grantedScopes.includes(scope));
  const grantAxis = {
    state: 'connected',
    cloudflare_account_id: grant.accountId,
    account_label: grant.accountLabel || null,
    granted_scopes: grantedScopes,
    containers_scope: containersScope,
  };
  if (!containersScope) {
    // Authorizing the plugin approved its tools; the grant simply does not
    // carry the Containers permission yet. Reconnect with the build pack.
    throw discoveryError('cloudflare_containers_scope_missing', 403, {
      grant: grantAxis,
      missing_scopes: ['containers.read'],
      remediation: 'Reconnect Cloudflare with the developer/build permission pack (containers.read) to discover container applications.',
    });
  }

  const applications = [];
  let pageToken = '';
  for (let page = 0; page < 5; page += 1) {
    const query = new URLSearchParams({ per_page: '100' });
    if (pageToken) query.set('page_token', pageToken);
    const payload = await cloudflareGet(
      fetchImpl, grant.bearerToken,
      `/accounts/${encodeURIComponent(grant.accountId)}/containers/applications?${query}`,
    );
    applications.push(...(Array.isArray(payload?.result) ? payload.result : []));
    pageToken = clean(payload?.result_info?.next_page_token);
    if (!pageToken) break;
  }

  const at = nowSeconds();
  const verifiedAt = new Date(at * 1000).toISOString();
  const registered = [];
  for (const app of applications.slice(0, 100)) {
    const applicationId = clean(app?.id);
    if (!applicationId) continue;
    let instances = [];
    let instancesError = null;
    try {
      const payload = await cloudflareGet(
        fetchImpl, grant.bearerToken,
        `/accounts/${encodeURIComponent(grant.accountId)}/containers/applications/${encodeURIComponent(applicationId)}/instances-v2?per_page=100`,
      );
      instances = Array.isArray(payload?.result) ? payload.result : [];
    } catch (error) {
      instancesError = clean(error?.code) || 'cloudflare_instances_unavailable';
    }
    const classified = classifyCloudflareContainerApp(app);
    const regions = Array.isArray(app?.constraints?.regions) ? app.constraints.regions.map(clean).filter(Boolean) : [];
    const record = {
      name: clean(app?.name) || applicationId,
      provider: 'cloudflare',
      substrate: classified.substrate,
      providerProduct: classified.providerProduct,
      lifecycle: 'persistent',
      providerResourceId: `cloudflare-container-app:${grant.accountId}:${applicationId}`,
      providerLocation: regions.join(',') || null,
      status: cloudflareContainerAppStatus(app, instances),
      capabilities: { exec: false, pty: false, container: true, discovered: true },
      metadata: {
        source: 'cloudflare_containers_discovery',
        classification: classified.classification,
        ownership: classified.ownership,
        execution_lane: classified.executionLane,
        cloudflare_account_id: grant.accountId,
        application_id: applicationId,
        image: clean(app?.configuration?.image) || null,
        instance_type: clean(app?.configuration?.instance_type) || null,
        lifecycle_hint: 'scale_to_zero',
        instances: {
          active: Number(app?.health?.instances?.active || 0),
          assigned: Number(app?.health?.instances?.assigned || 0),
          declared: Number.isFinite(Number(app?.instances)) ? Number(app.instances) : null,
          reported: instances.slice(0, 20).map((instance) => ({
            id: clean(instance?.id) || null,
            state: clean(instance?.status?.state || instance?.state) || null,
            location: clean(instance?.location?.name || instance?.location?.region) || null,
          })),
          error: instancesError,
        },
        health: 'unknown',
        attachable: false,
        exec_available: false,
        pty_available: false,
        exec_unavailable_reason: classified.classification === 'agentsam_go_worker'
          ? 'Registered only: the go-worker container token is not account-bound, so no account exec or PTY is offered through it. Use the existing ExecOS hosted terminal or a local Docker/Apple sandbox.'
          : 'No AgentSam sandbox/container Worker binding is deployed for this application yet; the Cloudflare API lists it but cannot exec or attach a PTY.',
        discovered_at: verifiedAt,
        verified_at: verifiedAt,
      },
    };
    const upserted = await upsertDiscoveredInstance(env.DB, accountId, record, at);
    registered.push({
      instance_id: upserted.id,
      created: upserted.created,
      name: record.name,
      application_id: applicationId,
      classification: classified.classification,
      provider_product: classified.providerProduct,
      substrate: classified.substrate,
      status: record.status,
      attachable: false,
      exec_available: false,
      pty_available: false,
    });
  }
  return {
    provider: 'cloudflare',
    grant: grantAxis,
    discovery: { state: 'verified', verified_at: verifiedAt, operation: 'containers.applications.list' },
    applications: registered,
    truncated: applications.length > 100,
  };
}

/* ------------------------------------------------------------------ */
/* Google Cloud                                                        */
/* ------------------------------------------------------------------ */

export function googleVmStatus(status) {
  switch (clean(status).toUpperCase()) {
    case 'RUNNING': return 'ready';
    case 'TERMINATED':
    case 'STOPPED':
    case 'SUSPENDED': return 'stopped';
    case 'PROVISIONING':
    case 'STAGING':
    case 'STOPPING':
    case 'SUSPENDING':
    case 'REPAIRING': return 'provisioning';
    default: return 'offline';
  }
}

export function classifyGoogleVm(instance) {
  const labels = instance?.labels && typeof instance.labels === 'object' ? instance.labels : {};
  const name = clean(instance?.name).toLowerCase();
  if (labels.agentsam != null || name.startsWith('agentsam')) return 'agentsam_vm';
  return 'discovered';
}

function googleApiError(status, payload, projectId) {
  const message = clean(payload?.error?.message);
  const text = message.toLowerCase();
  const detail = { project_id: projectId || null, provider_message: message || null };
  if (status === 401) return { code: 'google_cloud_auth_failed', ...detail };
  if (/has not been used|service_disabled|api.*not enabled|is disabled/.test(text)) {
    return { code: 'google_compute_api_disabled', ...detail };
  }
  if (/billing/.test(text)) return { code: 'google_billing_not_enabled', ...detail };
  if (status === 403) return { code: 'google_iam_permission_denied', ...detail };
  if (status === 429) return { code: 'google_rate_limited', ...detail };
  return { code: `google_cloud_api_http_${status}`, ...detail };
}

async function googleGet(fetchImpl, accessToken, url) {
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    redirect: 'error',
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined,
  });
  const payload = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, payload };
}

async function recordGoogleProjectSelection(env, accountId, installationId, selection) {
  if (!installationId) return false;
  try {
    const row = await env.DB.prepare(
      'SELECT config_json FROM agentsam_plugin_installations WHERE id = ? AND account_id = ? LIMIT 1',
    ).bind(installationId, accountId).first();
    if (!row) return false;
    const config = parseJson(row.config_json);
    config.google_cloud = { ...(config.google_cloud || {}), ...selection };
    await env.DB.prepare(
      'UPDATE agentsam_plugin_installations SET config_json = ?, updated_at = ? WHERE id = ? AND account_id = ?',
    ).bind(JSON.stringify(config), nowSeconds(), installationId, accountId).run();
    return true;
  } catch { return false; }
}

export async function discoverGoogleCloudVms(env, accountId, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const status = options.connectorStatus || connectorStatus;
  const resolveAccess = options.resolveConnectorAccess || resolveConnectorAccess;
  const rows = await status(env, accountId, 'google_cloud').catch(() => []);
  const usable = (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.accountIdentifier && !['disabled', 'reconnect_required'].includes(row.status));
  if (!usable.length) throw discoveryError('google_cloud_connection_missing', 404);
  const selectedIdentifier = clean(options.accountIdentifier || options.account_identifier);
  const connection = selectedIdentifier
    ? usable.find((row) => clean(row.accountIdentifier) === selectedIdentifier)
    : (usable.length === 1 ? usable[0] : null);
  if (!connection) {
    throw discoveryError(
      selectedIdentifier ? 'google_cloud_account_not_found' : 'google_cloud_account_selection_required',
      selectedIdentifier ? 404 : 409,
      {
        accounts: usable.map((row) => ({
          account_identifier: row.accountIdentifier,
          label: row.accountLabel || null,
          installation_id: row.installation_id || row.connection_id || null,
        })),
      },
    );
  }
  const grant = await resolveAccess(env, accountId, 'google_cloud', connection.accountIdentifier, {
    anyOfScopes: [...GOOGLE_CLOUD_READ_SCOPES],
    fetchImpl,
  });
  const grantedScopes = grant?.grantedScopes || connection.scopes || [];
  const grantAxis = {
    state: grant?.ok ? 'connected' : 'unverified',
    account_identifier: connection.accountIdentifier,
    account_label: connection.accountLabel || null,
    installation_id: connection.installation_id || connection.connection_id || null,
    granted_scopes: grantedScopes,
    read_scope: GOOGLE_CLOUD_READ_SCOPES.some((scope) => grantedScopes.includes(scope)),
    create_scope: grantedScopes.includes(GOOGLE_CLOUD_CREATE_SCOPE),
  };
  if (!grant?.ok || !grant.accessToken) {
    throw discoveryError(
      grant?.code === 'oauth_insufficient_scope' ? 'google_cloud_scope_missing' : (grant?.code || 'google_cloud_credential_unavailable'),
      403,
      {
        grant: grantAxis,
        required_any_of_scopes: [...GOOGLE_CLOUD_READ_SCOPES],
        remediation: 'Reconnect Google Cloud with cloud-platform.read-only (or compute.readonly) to discover projects and VMs.',
      },
    );
  }

  const projects = [];
  let pageToken = '';
  for (let page = 0; page < 5; page += 1) {
    const query = new URLSearchParams({ pageSize: '100' });
    if (pageToken) query.set('pageToken', pageToken);
    const { ok, status: httpStatus, payload } = await googleGet(
      fetchImpl, grant.accessToken,
      `https://cloudresourcemanager.googleapis.com/v1/projects?${query}`,
    );
    if (!ok) {
      const failure = googleApiError(httpStatus, payload, null);
      throw discoveryError(failure.code, httpStatus === 401 ? 401 : 502, { grant: grantAxis, ...failure });
    }
    for (const project of Array.isArray(payload?.projects) ? payload.projects : []) {
      if (project?.lifecycleState && project.lifecycleState !== 'ACTIVE') continue;
      if (clean(project?.projectId)) {
        projects.push({
          project_id: clean(project.projectId),
          name: clean(project.name) || clean(project.projectId),
          project_number: clean(project.projectNumber) || null,
        });
      }
    }
    pageToken = clean(payload?.nextPageToken);
    if (!pageToken) break;
  }

  const requestedProject = clean(options.projectId || options.project_id);
  const scopedProjects = requestedProject
    ? projects.filter((project) => project.project_id === requestedProject)
    : projects;
  if (requestedProject && !scopedProjects.length) {
    throw discoveryError('google_project_not_accessible', 404, { grant: grantAxis, projects });
  }

  const at = nowSeconds();
  const verifiedAt = new Date(at * 1000).toISOString();
  const registered = [];
  const projectErrors = [];
  for (const project of scopedProjects.slice(0, 20)) {
    const { ok, status: httpStatus, payload } = await googleGet(
      fetchImpl, grant.accessToken,
      `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(project.project_id)}/aggregated/instances?maxResults=200`,
    );
    if (!ok) {
      projectErrors.push(googleApiError(httpStatus, payload, project.project_id));
      continue;
    }
    const items = payload?.items && typeof payload.items === 'object' ? payload.items : {};
    for (const [scopeKey, scope] of Object.entries(items)) {
      for (const instance of Array.isArray(scope?.instances) ? scope.instances : []) {
        const selfLink = clean(instance?.selfLink);
        if (!selfLink) continue;
        const zone = clean(instance?.zone).split('/').pop()
          || clean(scopeKey).replace(/^zones\//, '') || null;
        const interfaces = Array.isArray(instance?.networkInterfaces) ? instance.networkInterfaces : [];
        const externalIp = clean(interfaces[0]?.accessConfigs?.[0]?.natIP) || null;
        const classification = classifyGoogleVm(instance);
        const record = {
          name: clean(instance?.name) || selfLink.split('/').pop(),
          provider: 'google_cloud',
          substrate: 'vm',
          providerProduct: 'compute_engine',
          lifecycle: 'persistent',
          providerResourceId: selfLink,
          providerLocation: zone,
          hostname: clean(instance?.hostname) || null,
          status: googleVmStatus(instance?.status),
          capabilities: { exec: false, pty: false, discovered: true },
          metadata: {
            source: 'google_cloud_compute_discovery',
            classification,
            ownership: 'remote',
            execution_lane: 'remote',
            google_account_identifier: connection.accountIdentifier,
            installation_id: grantAxis.installation_id,
            project_id: project.project_id,
            project_name: project.name,
            project_number: project.project_number,
            zone,
            machine_type: clean(instance?.machineType).split('/').pop() || null,
            provider_state: clean(instance?.status) || null,
            external_ip: externalIp,
            internal_ip: clean(interfaces[0]?.networkIP) || null,
            labels: instance?.labels && typeof instance.labels === 'object' ? instance.labels : {},
            health: 'unknown',
            attachable: false,
            exec_available: false,
            pty_available: false,
            exec_unavailable_reason: 'VM discovered through the Google Cloud API; no agentsamd runtime connection to it is verified, so no exec or PTY is offered.',
            discovered_at: verifiedAt,
            verified_at: verifiedAt,
          },
        };
        const upserted = await upsertDiscoveredInstance(env.DB, accountId, record, at);
        registered.push({
          instance_id: upserted.id,
          created: upserted.created,
          name: record.name,
          project_id: project.project_id,
          zone,
          classification,
          provider_product: 'compute_engine',
          substrate: 'vm',
          status: record.status,
          provider_state: clean(instance?.status) || null,
          attachable: false,
          exec_available: false,
          pty_available: false,
        });
      }
    }
  }

  await recordGoogleProjectSelection(env, accountId, grantAxis.installation_id, {
    account_identifier: connection.accountIdentifier,
    projects,
    selected_project_id: requestedProject || (projects.length === 1 ? projects[0].project_id : null),
    project_selection_required: !requestedProject && projects.length > 1,
    discovered_at: verifiedAt,
  });

  return {
    provider: 'google_cloud',
    grant: grantAxis,
    discovery: { state: 'verified', verified_at: verifiedAt, operation: 'compute.instances.aggregatedList' },
    projects,
    project_selection_required: !requestedProject && projects.length > 1,
    virtual_machines: registered,
    project_errors: projectErrors,
    truncated: scopedProjects.length > 20,
    create: googleCreateCapability(grantAxis),
  };
}

export function googleCreateCapability(grantAxis) {
  if (!grantAxis?.create_scope) {
    return {
      available: false,
      reason: 'oauth_scope_upgrade_required',
      required_scope: GOOGLE_CLOUD_CREATE_SCOPE,
      remediation: 'Creating VMs needs the full cloud-platform scope; reconnect Google Cloud and approve it when you are ready to provision.',
    };
  }
  return {
    available: true,
    reason: null,
    required_scope: GOOGLE_CLOUD_CREATE_SCOPE,
    cost_confirmation_required: true,
    allowlist: GOOGLE_CLOUD_CREATE_ALLOWLIST,
    remediation: 'Choose a project, zone, machine type and image from the allowlist and confirm the cost. The VM boots with a startup script that installs AgentSam and redeems a one-time, expiring enrollment code; exec/PTY attach only after agentsamd verifies.',
  };
}

/* ------------------------------------------------------------------ */
/* Local containers (Docker / Apple container) reported by the panel   */
/* ------------------------------------------------------------------ */

export function normalizeReportedContainers(input, provider) {
  const rows = Array.isArray(input) ? input : [];
  return rows.slice(0, 200).map((row) => ({
    id: clean(row?.id || row?.ID).slice(0, 200),
    provider,
    state: clean(row?.state || row?.State || row?.status).toLowerCase() || 'unknown',
    image: clean(row?.image || row?.Image).slice(0, 300) || null,
    name: clean(row?.name || row?.Names).slice(0, 200) || null,
    platform: clean(row?.platform) || null,
    managed: row?.managed === true,
  })).filter((row) => row.id);
}

/**
 * The Docker panel verifies an engine through the user's own agentsamd
 * bridge in the browser; this report registers that evidence against the
 * account's host connection so the card can show a verified timestamp.
 * Provenance is explicit: browser-bridge-reported, not server-probed, and
 * it never claims a PTY.
 */
export async function reportLocalContainers(env, accountId, body = {}, options = {}) {
  const provider = clean(body.provider).toLowerCase();
  if (!['docker', 'apple_container'].includes(provider)) {
    throw discoveryError('local_container_provider_invalid', 400);
  }
  const connectionId = clean(body.connection_id || body.connectionId);
  if (!connectionId) throw discoveryError('local_container_connection_required', 400);
  // A bounded report is not a full inventory if the submitted collection is
  // oversized. Reject rather than silently truncate and mark unseen rows offline.
  if (!Array.isArray(body.containers) || body.containers.length > 200) {
    throw discoveryError('local_container_report_invalid', 400);
  }
  const containers = normalizeReportedContainers(body.containers, provider);
  if (containers.length !== body.containers.length) {
    throw discoveryError('local_container_report_invalid', 400);
  }
  const reconcile = options.reconcileContainerInstances || reconcileContainerInstances;
  await reconcile(env, {
    accountId,
    connection: { id: connectionId },
    operation: 'container.list',
    evidenceOnly: true,
    input: { provider },
    result: {
      containers,
      providers: { [provider]: { ready: body.engine_verified === true } },
    },
  });
  // Stamp provenance on the rows this report just aligned.
  const at = nowSeconds();
  const verifiedAt = new Date(at * 1000).toISOString();
  const host = await env.DB.prepare(
    'SELECT instance_id FROM terminal_connections WHERE id = ? AND account_id = ? LIMIT 1',
  ).bind(connectionId, accountId).first().catch(() => null);
  if (!host?.instance_id) throw discoveryError('local_container_connection_not_found', 404);
  let registered = 0;
  for (const container of containers) {
    const row = await env.DB.prepare(
      "SELECT id, metadata_json FROM terminal_instances WHERE account_id = ? AND substrate = 'container' "
      + "AND provider = 'local' AND provider_resource_id = ? AND json_extract(metadata_json, '$.host_instance_id') = ? AND provider_product = ? LIMIT 1",
    ).bind(accountId, container.id, host.instance_id, provider).first().catch(() => null);
    if (!row?.id) continue;
    const metadata = {
      ...parseJson(row.metadata_json),
      source: 'browser_bridge_report',
      ownership: 'localized',
      execution_lane: 'local',
      engine_verified: body.engine_verified === true,
      context: clean(body.context).slice(0, 200) || null,
      container_name: container.name,
      health: body.engine_verified === true ? 'reported' : 'unknown',
      attachable: false,
      pty_available: false,
      verified_at: verifiedAt,
    };
    await env.DB.prepare(
      'UPDATE terminal_instances SET metadata_json = ?, updated_at = ? WHERE id = ? AND account_id = ?',
    ).bind(JSON.stringify(metadata), at, row.id, accountId).run();
    registered += 1;
  }
  return {
    provider,
    connection_id: connectionId,
    reported: containers.length,
    registered,
    engine_verified: body.engine_verified === true,
    verified_at: verifiedAt,
    provenance: 'browser_bridge_report',
    pty_available: false,
  };
}

/* ------------------------------------------------------------------ */
/* Provider evidence payload for the runtime cards                     */
/* ------------------------------------------------------------------ */

export function cloudflareCreateCapability(grantAccounts = [], sandboxProbe = null) {
  // The sandbox Worker is a platform deploy bound to Local Studio; the
  // account's Cloudflare grant governs discovery of their own container
  // applications, not whether their AgentSam sandbox can be created.
  if (sandboxProbe?.state === 'healthy' && sandboxProbe.exec === true) {
    return {
      available: true,
      reason: null,
      sandbox_id: sandboxProbe.sandbox_id || null,
      remediation: 'Create registers your per-account sandbox; the container starts on first exec or terminal attach.',
    };
  }
  if (sandboxProbe?.state === 'unhealthy') {
    return {
      available: false,
      reason: 'sandbox_worker_unhealthy',
      remediation: 'No new sandbox Worker is authorized. Use the existing hosted ExecOS terminal, a sandbox on this computer (Docker/Apple container), or Refresh discovery to register existing Cloudflare container applications.',
    };
  }
  return {
    available: false,
    reason: 'sandbox_worker_not_authorized',
    remediation: 'No new sandbox Worker is authorized. Use the existing hosted ExecOS terminal, a sandbox on this computer (Docker/Apple container), or Refresh discovery to register existing Cloudflare container applications. Discovered applications stay registered and visible; no per-account Cloudflare sandbox is created from here.',
  };
}

function resourceView(row) {
  const metadata = parseJson(row.metadata_json);
  return {
    instance_id: row.id,
    // Local-container reconcile stores the provider id as the row name; the
    // bridge report stamps the human container name in metadata.
    name: metadata.container_name || row.name,
    registered: true,
    provider: row.provider,
    substrate: row.substrate,
    provider_product: row.provider_product || null,
    provider_resource_id: row.provider_resource_id || null,
    provider_location: row.provider_location || null,
    status: row.status,
    classification: metadata.classification || null,
    ownership: metadata.ownership || null,
    execution_lane: metadata.execution_lane || null,
    health: metadata.health || 'unknown',
    attachable: metadata.attachable === true,
    exec_available: metadata.exec_available === true,
    pty_available: metadata.pty_available === true,
    exec_unavailable_reason: metadata.exec_unavailable_reason || null,
    cloudflare_account_id: metadata.cloudflare_account_id || null,
    application_id: metadata.application_id || null,
    image: metadata.image || null,
    instance_type: metadata.instance_type || null,
    instances: metadata.instances && typeof metadata.instances === 'object' ? {
      active: Number(metadata.instances.active || 0),
      assigned: Number(metadata.instances.assigned || 0),
      declared: metadata.instances.declared ?? null,
      reported: Array.isArray(metadata.instances.reported) ? metadata.instances.reported : [],
      error: metadata.instances.error || null,
    } : null,
    project_id: metadata.project_id || null,
    project_name: metadata.project_name || null,
    zone: metadata.zone || null,
    machine_type: metadata.machine_type || null,
    engine_verified: metadata.engine_verified === true,
    provider_state: metadata.provider_state || null,
    host_instance_id: metadata.host_instance_id || null,
    context: metadata.context || null,
    source: metadata.source || null,
    verified_at: metadata.verified_at || null,
    last_seen_at: row.last_seen_at || null,
  };
}

export async function runtimeProviderEvidence(env, accountId, options = {}) {
  const store = options.cloudflareStore || createCloudflarePluginOAuthStore(env);
  const listGrants = options.listPluginOAuthGrants || listPluginOAuthGrants;
  // Exec/PTY truth comes from the bound sandbox Worker's own health
  // probe, never from the binding merely being declared. A healthy probe
  // aligns the account's sandbox row so the card lists it attachable.
  const sandboxProbe = await (options.probeSandboxWorker || probeSandboxWorker)(env, accountId, options)
    .catch(() => ({ state: 'unhealthy', exec: false, pty: false, reason: 'sandbox_health_failed' }));
  if (sandboxProbe.state === 'healthy' && sandboxProbe.exec === true) {
    await (options.registerSandboxInstance || registerSandboxInstance)(env, accountId, sandboxProbe, options)
      .catch(() => null);
  }
  const [cfConnections, googleGrants, rows] = await Promise.all([
    store.listConnections(accountId).catch(() => []),
    listGrants(env, accountId, { providerKey: 'google_cloud', pluginKey: 'google-cloud' }).catch(() => []),
    env.DB.prepare(
      'SELECT id, name, provider, substrate, provider_product, provider_resource_id, provider_location, '
      + 'status, metadata_json, last_seen_at FROM terminal_instances WHERE account_id = ? '
      + "AND (provider IN ('cloudflare', 'google_cloud') OR substrate = 'container') "
      + 'ORDER BY provider, name LIMIT 300',
    ).bind(accountId).all().then((result) => result?.results || []).catch(() => []),
  ]);
  const resources = rows.map(resourceView);
  const cfResources = resources.filter((row) => row.provider === 'cloudflare');
  const googleResources = resources.filter((row) => row.provider === 'google_cloud');
  const localContainers = resources.filter((row) => row.substrate === 'container' && row.provider !== 'cloudflare');
  const latestVerified = (list) => list.map((row) => row.verified_at).filter(Boolean).sort().pop() || null;

  const googleConnections = (Array.isArray(googleGrants) ? googleGrants : [])
    .filter((row) => row.grant_kind === 'provider')
    .map((row) => {
      const scopes = parseScopes(row);
      const config = parseJson(row.config_json);
      return {
        account_identifier: clean(row.provider_account_id),
        installation_id: row.installation_id || null,
        state: Number(row.installation_enabled ?? 1) !== 1 || row.setup_status === 'disabled'
          ? 'disabled'
          : row.health_status === 'auth_error' ? 'reconnect_required' : 'grant_recorded',
        granted_scopes: scopes,
        read_scope: GOOGLE_CLOUD_READ_SCOPES.some((scope) => scopes.includes(scope)),
        create_scope: scopes.includes(GOOGLE_CLOUD_CREATE_SCOPE),
        projects: Array.isArray(config.google_cloud?.projects) ? config.google_cloud.projects : [],
        selected_project_id: config.google_cloud?.selected_project_id || null,
        project_selection_required: config.google_cloud?.project_selection_required === true,
      };
    });

  return {
    observed_at: new Date().toISOString(),
    providers: {
      cloudflare: {
        grant: {
          state: cfConnections.length ? 'grant_recorded' : 'not_connected',
          accounts: cfConnections.map((row) => ({
            cloudflare_account_id: row.cloudflareAccountId || row.connectionId,
            label: row.accountLabel || null,
            state: row.status || 'unknown',
            granted_scopes: row.scopes || [],
            containers_scope: CLOUDFLARE_CONTAINERS_READ_SCOPES
              .some((scope) => (row.scopes || []).includes(scope)),
            preferred: row.preferred === true,
          })),
        },
        discovery: {
          state: cfResources.length ? 'verified' : 'not_run',
          verified_at: latestVerified(cfResources),
          operation: 'containers.applications.list',
        },
        resources: cfResources,
        sandbox: sandboxProbe,
        create: cloudflareCreateCapability(cfConnections.map((row) => ({
          containers_scope: CLOUDFLARE_CONTAINERS_READ_SCOPES
            .some((scope) => (row.scopes || []).includes(scope)),
        })), sandboxProbe),
        capabilities: {
          exec: sandboxProbe.state === 'healthy' && sandboxProbe.exec === true,
          pty: sandboxProbe.state === 'healthy' && sandboxProbe.pty === true,
          reason: sandboxProbe.state === 'healthy'
            ? 'AgentSam sandbox Worker health probe passed; exec/PTY attach to your per-account sandbox.'
            : 'Discovered applications are registered and visible. Hosted terminal exec/PTY uses the existing ExecOS service; local sandbox exec/PTY uses Docker/Apple container through your paired machine.',
        },
      },
      google_cloud: {
        grant: {
          state: googleConnections.length ? 'grant_recorded' : 'not_connected',
          connections: googleConnections,
        },
        discovery: {
          state: googleResources.length ? 'verified' : 'not_run',
          verified_at: latestVerified(googleResources),
          operation: 'compute.instances.aggregatedList',
        },
        resources: googleResources,
        create: googleCreateCapability({
          create_scope: googleConnections.some((row) => row.create_scope),
        }),
        capabilities: {
          exec: false,
          pty: false,
          reason: 'Discovered VMs are registered and visible; exec/PTY needs a verified agentsamd runtime connection to the VM.',
        },
      },
      local_containers: {
        docker: {
          state: localContainers.some((row) => row.provider_product === 'docker') ? 'reported' : 'not_verified',
          verified_at: latestVerified(localContainers.filter((row) => row.provider_product === 'docker')),
          provenance: 'browser_bridge_report',
          containers: localContainers.filter((row) => row.provider_product === 'docker'),
        },
        apple_container: {
          state: localContainers.some((row) => row.provider_product === 'apple_container') ? 'reported' : 'not_verified',
          verified_at: latestVerified(localContainers.filter((row) => row.provider_product === 'apple_container')),
          provenance: 'browser_bridge_report',
          containers: localContainers.filter((row) => row.provider_product === 'apple_container'),
        },
        capabilities: { exec: false, pty: false, reason: 'Container registration is evidence only; a terminal still needs an attached runtime session.' },
      },
    },
  };
}

/* ------------------------------------------------------------------ */
/* HTTP routes (browser session; account scope from the session only)  */
/* ------------------------------------------------------------------ */

const DISCOVERY_ROUTE = /^\/api\/machines\/providers\/(evidence|cloudflare\/discover|cloudflare\/sandbox\/create|cloudflare\/sandbox\/exec|google_cloud\/discover|local-containers\/report)$/;

export async function handleRuntimeProviderDiscoveryRoute(request, env, identity = {}, options = {}) {
  const url = new URL(request.url);
  const match = DISCOVERY_ROUTE.exec(url.pathname);
  if (!match) return null;
  const accountId = typeof identity.sessionAccount === 'function'
    ? await identity.sessionAccount().catch(() => null) : null;
  if (!accountId) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  const [, action] = match;
  try {
    if (action === 'evidence') {
      if (request.method !== 'GET') return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
      return Response.json({ ok: true, evidence: await runtimeProviderEvidence(env, accountId, options) });
    }
    if (request.method !== 'POST') return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return Response.json({ ok: false, error: 'origin_not_allowed' }, { status: 403 });
    const body = await request.json().catch(() => ({}));
    if (action === 'cloudflare/discover') {
      return Response.json({ ok: true, ...await discoverCloudflareContainers(env, accountId, {
        ...options,
        cloudflareAccountId: clean(body.cloudflare_account_id || body.account_id) || undefined,
      }) });
    }
    if (action === 'cloudflare/sandbox/create') {
      const connected = await (options.connectSandbox || connectSandbox)(env, accountId, options);
      return Response.json({
        ok: true, provider: 'cloudflare', sandbox_id: connected.sandboxId,
        instance_id: connected.instanceId, connection_id: connected.connectionId,
        attachable: connected.attachable, exec_available: connected.attachable,
        pty_available: connected.attachable && connected.probe.pty === true,
        probe: connected.probe,
      });
    }
    if (action === 'cloudflare/sandbox/exec') {
      const result = await (options.execInSandbox || execInSandbox)(env, accountId, body, options);
      return Response.json({ ok: result.exitCode === 0, provider: 'cloudflare', ...result });
    }
    if (action === 'google_cloud/discover') {
      return Response.json({ ok: true, ...await discoverGoogleCloudVms(env, accountId, {
        ...options,
        accountIdentifier: clean(body.account_identifier) || undefined,
        projectId: clean(body.project_id) || undefined,
      }) });
    }
    return Response.json({ ok: true, ...await reportLocalContainers(env, accountId, body, options) });
  } catch (error) {
    const code = clean(error?.code) || 'runtime_provider_discovery_failed';
    const { code: _code, status, ...extra } = error || {};
    return Response.json(
      { ok: false, error: code, ...extra },
      { status: Number(status) || 400, headers: { 'cache-control': 'private, no-store' } },
    );
  }
}
