/**
 * Google Cloud VM create/connect.
 *
 * Authority is the account's own Google Cloud plugin grant (single
 * authorization). Discovery works with the read-only scope; creating a VM
 * needs the full cloud-platform scope, requested incrementally through
 * the same connector OAuth flow (`requested_scopes`) — the create route
 * answers `oauth_scope_upgrade_required` with the exact scope instead of
 * failing inside Google. Create is bounded: allowlisted zone/machine/
 * image/disk, an explicit cost-confirmation flag, and a startup script
 * that installs AgentSam and redeems a one-time enrollment code that
 * expires (it is visible in instance metadata, so it must not live
 * forever). Exec/PTY attach only after agentsamd on the VM verifies;
 * provisioning registers the row first and never deletes it on failure.
 */
import { connectorStatus, resolveConnectorAccess } from './connector-oauth.js';
import {
  GOOGLE_CLOUD_CREATE_ALLOWLIST,
  GOOGLE_CLOUD_CREATE_SCOPE,
  googleVmStatus,
  upsertDiscoveredInstance,
} from './runtime-provider-discovery.js';
import { mintMachineEnrollment } from './machine-pairing.js';

const clean = (value) => (value == null ? '' : String(value).trim());
const nowSeconds = () => Math.floor(Date.now() / 1000);
export const GOOGLE_ENROLLMENT_TTL_SECONDS = 7_200;

function provisionError(code, status = 400, extra = {}) {
  return Object.assign(new Error(code), { code, status, ...extra });
}

export function validateGoogleCreateInput(body = {}) {
  const allowlist = GOOGLE_CLOUD_CREATE_ALLOWLIST;
  const projectId = clean(body.project_id || body.projectId);
  const zone = clean(body.zone) || allowlist.zones[0];
  const machineType = clean(body.machine_type || body.machineType) || 'e2-medium';
  const imageId = clean(body.image) || 'debian-12';
  const image = allowlist.images.find((entry) => entry.id === imageId);
  const name = clean(body.name).toLowerCase()
    || `agentsam-${Math.floor(Date.now() / 1000).toString(36)}`;
  const diskGb = body.disk_gb == null ? allowlist.disk_gb.default : Math.floor(Number(body.disk_gb));
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
    return { error: 'google_project_required', message: 'Choose a Google Cloud project first (Refresh discovery lists them).' };
  }
  if (!allowlist.zones.includes(zone)) {
    return { error: 'google_zone_not_allowlisted', allowlist: { zones: allowlist.zones } };
  }
  if (!allowlist.machine_types.includes(machineType)) {
    return { error: 'google_machine_type_not_allowlisted', allowlist: { machine_types: allowlist.machine_types } };
  }
  if (!image) {
    return { error: 'google_image_not_allowlisted', allowlist: { images: allowlist.images.map((entry) => entry.id) } };
  }
  if (!/^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/.test(name)) {
    return { error: 'google_instance_name_invalid', message: 'VM name must be lowercase letters, digits and hyphens, starting with a letter.' };
  }
  if (!Number.isFinite(diskGb) || diskGb < allowlist.disk_gb.min || diskGb > allowlist.disk_gb.max) {
    return { error: 'google_disk_size_not_allowlisted', allowlist: { disk_gb: allowlist.disk_gb } };
  }
  if (body.confirm_cost !== true && body.confirmCost !== true) {
    return {
      error: 'google_cost_confirmation_required',
      message: `Google Cloud bills this ${machineType} VM and its ${diskGb} GB disk to project ${projectId} while it exists. Confirm the cost to create it.`,
      cost: { project_id: projectId, zone, machine_type: machineType, disk_gb: diskGb, billed_by: 'google_cloud' },
    };
  }
  return { projectId, zone, machineType, image, name, diskGb };
}

/** Startup script: install AgentSam, redeem the expiring code, install daemon. */
export function googleStartupScript({ serverOrigin, code }) {
  const origin = clean(serverOrigin).replace(/\/$/, '');
  return [
    '#!/bin/bash',
    'set -euo pipefail',
    'export HOME=/root',
    'if [ -f /var/lib/agentsam/enrolled ]; then exit 0; fi',
    'apt-get update -y',
    'apt-get install -y curl ca-certificates gnupg',
    'curl -fsSL https://deb.nodesource.com/setup_22.x | bash -',
    'apt-get install -y nodejs',
    `curl -fsSL ${origin}/install | bash`,
    'export PATH="$HOME/.local/bin:$PATH"',
    `agentsam runtime connect --server ${origin} --code ${code} --yes`,
    'agentsam runtime install --yes',
    'mkdir -p /var/lib/agentsam && touch /var/lib/agentsam/enrolled',
    '',
  ].join('\n');
}

export function googleConnectCommand({ serverOrigin, code }) {
  const origin = clean(serverOrigin).replace(/\/$/, '');
  return [
    `curl -fsSL ${origin}/install | bash`,
    `agentsam runtime connect --server ${origin} --code ${code} --yes`,
    'agentsam runtime install --yes',
  ].join(' && ');
}

function googleApiFailure(status, payload, projectId) {
  const message = clean(payload?.error?.message);
  const text = message.toLowerCase();
  const detail = { project_id: projectId || null, provider_message: message || null };
  if (status === 401) return provisionError('google_cloud_auth_failed', 401, detail);
  if (/has not been used|service_disabled|api.*not enabled|is disabled/.test(text)) {
    return provisionError('google_compute_api_disabled', 403, {
      ...detail,
      remediation: `Enable the Compute Engine API for project ${projectId} in Google Cloud Console, then retry.`,
    });
  }
  if (/billing/.test(text)) {
    return provisionError('google_billing_not_enabled', 403, {
      ...detail,
      remediation: `Link a billing account to project ${projectId} in Google Cloud Console, then retry.`,
    });
  }
  if (/quota/.test(text)) return provisionError('google_quota_exceeded', 403, detail);
  if (status === 409 || /already exists/.test(text)) {
    return provisionError('google_instance_already_exists', 409, detail);
  }
  if (status === 403) {
    return provisionError('google_iam_permission_denied', 403, {
      ...detail,
      remediation: 'The Google account needs Compute Instance Admin (or equivalent) on this project; the OAuth scope alone is not IAM permission.',
    });
  }
  if (status === 429) return provisionError('google_rate_limited', 429, detail);
  if (status === 404) return provisionError('google_resource_not_found', 404, detail);
  return provisionError(`google_cloud_api_http_${status}`, 502, detail);
}

async function googleRequest(fetchImpl, accessToken, url, init = {}) {
  const response = await fetchImpl(url, {
    ...init,
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
    redirect: 'error',
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(30_000) : undefined,
  });
  const payload = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, payload };
}

/**
 * Resolve the account's Google Cloud grant for creation. A grant without
 * the full cloud-platform scope gets the incremental-consent answer, with
 * the exact requested_scopes the UI sends back through connector OAuth.
 */
export async function resolveGoogleCreateGrant(env, accountId, body = {}, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const status = options.connectorStatus || connectorStatus;
  const resolveAccess = options.resolveConnectorAccess || resolveConnectorAccess;
  const rows = await status(env, accountId, 'google_cloud').catch(() => []);
  const usable = (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.accountIdentifier && !['disabled', 'reconnect_required'].includes(row.status));
  if (!usable.length) throw provisionError('google_cloud_connection_missing', 404, {
    remediation: 'Connect Google Cloud in provider settings first, then Refresh discovery.',
  });
  const selected = clean(body.account_identifier || body.accountIdentifier);
  const connection = selected
    ? usable.find((row) => clean(row.accountIdentifier) === selected)
    : (usable.length === 1 ? usable[0] : null);
  if (!connection) {
    throw provisionError(
      selected ? 'google_cloud_account_not_found' : 'google_cloud_account_selection_required',
      selected ? 404 : 409,
      { accounts: usable.map((row) => ({ account_identifier: row.accountIdentifier, label: row.accountLabel || null })) },
    );
  }
  const grant = await resolveAccess(env, accountId, 'google_cloud', connection.accountIdentifier, {
    requiredScopes: [GOOGLE_CLOUD_CREATE_SCOPE],
    fetchImpl,
  });
  if (!grant?.ok || !grant.accessToken) {
    throw provisionError('oauth_scope_upgrade_required', 403, {
      provider: 'google_cloud',
      account_identifier: connection.accountIdentifier,
      requested_scopes: [GOOGLE_CLOUD_CREATE_SCOPE],
      granted_scopes: grant?.grantedScopes || connection.scopes || [],
      consent: {
        provider: 'google_cloud',
        account_identifier: connection.accountIdentifier,
        requested_scopes: [GOOGLE_CLOUD_CREATE_SCOPE],
      },
      remediation: 'Creating VMs needs the full cloud-platform scope. Approve it in the Google consent screen; your existing read-only discovery grant is preserved.',
    });
  }
  return { connection, grant, fetchImpl };
}

function instanceSelfLink(projectId, zone, name) {
  return `https://www.googleapis.com/compute/v1/projects/${projectId}/zones/${zone}/instances/${name}`;
}

export async function createGoogleCloudVm(env, accountId, body = {}, options = {}) {
  const input = validateGoogleCreateInput(body);
  if (input.error) throw provisionError(input.error, 400, input);
  const { connection, grant, fetchImpl } = await resolveGoogleCreateGrant(env, accountId, body, options);
  const serverOrigin = clean(options.serverOrigin || body.server_origin);
  if (!/^https:\/\//.test(serverOrigin)) throw provisionError('google_server_origin_required', 400);

  const at = nowSeconds();
  const verifiedAt = new Date(at * 1000).toISOString();
  const selfLink = instanceSelfLink(input.projectId, input.zone, input.name);
  // Register first: the provisioning row (and its enrollment connection)
  // exists before Google is asked, and stays registered if create fails.
  const registered = await upsertDiscoveredInstance(env.DB, accountId, {
    name: input.name,
    provider: 'google_cloud',
    substrate: 'vm',
    providerProduct: 'compute_engine',
    lifecycle: 'persistent',
    providerResourceId: selfLink,
    providerLocation: input.zone,
    status: 'provisioning',
    capabilities: { exec: false, pty: false, discovered: true },
    metadata: {
      source: 'google_cloud_create',
      classification: 'agentsam_vm',
      ownership: 'remote',
      execution_lane: 'remote',
      google_account_identifier: connection.accountIdentifier,
      project_id: input.projectId,
      zone: input.zone,
      machine_type: input.machineType,
      image: input.image.id,
      health: 'unknown',
      attachable: false,
      exec_available: false,
      pty_available: false,
      exec_unavailable_reason: 'VM is provisioning; exec/PTY attach after agentsamd on the VM enrolls and verifies.',
      verified_at: verifiedAt,
      discovered_at: verifiedAt,
    },
  }, at);

  const mint = options.mintMachineEnrollment || mintMachineEnrollment;
  const enrollment = await mint(env, accountId, {
    instanceId: registered.id,
    name: input.name,
    executionLane: 'remote',
    substrate: 'vm',
    expiresInSeconds: GOOGLE_ENROLLMENT_TTL_SECONDS,
  });

  const createBody = {
    name: input.name,
    machineType: `zones/${input.zone}/machineTypes/${input.machineType}`,
    disks: [{
      boot: true,
      autoDelete: true,
      initializeParams: { sourceImage: input.image.source_image, diskSizeGb: String(input.diskGb) },
    }],
    networkInterfaces: [{
      network: 'global/networks/default',
      accessConfigs: [{ type: 'ONE_TO_ONE_NAT', name: 'External NAT' }],
    }],
    labels: { agentsam: 'true' },
    metadata: {
      items: [
        { key: 'startup-script', value: googleStartupScript({ serverOrigin, code: enrollment.code }) },
        { key: 'agentsam-instance-id', value: registered.id },
      ],
    },
    scheduling: { automaticRestart: true, onHostMaintenance: 'MIGRATE' },
  };
  const { ok, status, payload } = await googleRequest(
    fetchImpl, grant.accessToken,
    `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(input.projectId)}`
      + `/zones/${encodeURIComponent(input.zone)}/instances`,
    { method: 'POST', body: JSON.stringify(createBody) },
  );
  if (!ok) {
    // Row stays registered as failed evidence; the enrollment code expires
    // on its own. Nothing is deleted.
    await upsertDiscoveredInstance(env.DB, accountId, {
      name: input.name, provider: 'google_cloud', substrate: 'vm',
      providerProduct: 'compute_engine', lifecycle: 'persistent',
      providerResourceId: selfLink, providerLocation: input.zone, status: 'failed',
      capabilities: { exec: false, pty: false, discovered: true },
      metadata: {
        source: 'google_cloud_create', classification: 'agentsam_vm',
        project_id: input.projectId, zone: input.zone, machine_type: input.machineType,
        health: 'unknown', attachable: false, exec_available: false, pty_available: false,
        create_error: clean(payload?.error?.message) || `http_${status}`,
        verified_at: verifiedAt,
      },
    }, nowSeconds()).catch(() => null);
    throw googleApiFailure(status, payload, input.projectId);
  }
  const operationId = clean(payload?.name) || null;
  return {
    provider: 'google_cloud',
    instance_id: registered.id,
    connection_id: enrollment.connectionId,
    name: input.name,
    project_id: input.projectId,
    zone: input.zone,
    machine_type: input.machineType,
    image: input.image.id,
    status: 'provisioning',
    operation_id: operationId,
    operation_status: clean(payload?.status) || 'PENDING',
    enrollment_expires_at: enrollment.expiresAt,
    attachable: false,
    next: 'Poll the operation; when the VM is running its startup script enrolls agentsamd, then Verify machine enables exec/PTY.',
  };
}

export async function pollGoogleCloudOperation(env, accountId, query = {}, options = {}) {
  const projectId = clean(query.project_id || query.projectId);
  const zone = clean(query.zone);
  const operationId = clean(query.operation_id || query.operationId);
  if (!projectId || !zone || !operationId) {
    throw provisionError('google_operation_parameters_required', 400);
  }
  const { grant, fetchImpl } = await resolveGoogleCreateGrant(env, accountId, query, options);
  const { ok, status, payload } = await googleRequest(
    fetchImpl, grant.accessToken,
    `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(projectId)}`
      + `/zones/${encodeURIComponent(zone)}/operations/${encodeURIComponent(operationId)}`,
  );
  if (!ok) throw googleApiFailure(status, payload, projectId);
  const operationStatus = clean(payload?.status) || 'UNKNOWN';
  const done = operationStatus === 'DONE';
  const operationError = payload?.error?.errors?.[0]?.message || null;
  let instance = null;
  const instanceId = clean(query.instance_id || query.instanceId);
  if (done && instanceId) {
    const row = await env.DB.prepare(
      'SELECT id, name, provider_resource_id, metadata_json FROM terminal_instances '
      + 'WHERE id = ? AND account_id = ? AND provider = ? LIMIT 1',
    ).bind(instanceId, accountId, 'google_cloud').first().catch(() => null);
    if (row?.id) {
      let providerState = null;
      if (!operationError) {
        const name = clean(row.provider_resource_id).split('/').pop();
        const got = await googleRequest(
          fetchImpl, grant.accessToken,
          `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(projectId)}`
            + `/zones/${encodeURIComponent(zone)}/instances/${encodeURIComponent(name)}`,
        ).catch(() => null);
        providerState = clean(got?.payload?.status) || null;
      }
      const at = nowSeconds();
      await upsertDiscoveredInstance(env.DB, accountId, {
        name: row.name, provider: 'google_cloud', substrate: 'vm',
        providerProduct: 'compute_engine', lifecycle: 'persistent',
        providerResourceId: row.provider_resource_id, providerLocation: zone,
        status: operationError ? 'failed' : googleVmStatus(providerState || 'RUNNING'),
        capabilities: { exec: false, pty: false, discovered: true },
        metadata: {
          source: 'google_cloud_create', classification: 'agentsam_vm',
          project_id: projectId, zone, provider_state: providerState,
          operation_id: operationId, operation_status: operationStatus,
          create_error: operationError,
          health: 'unknown', attachable: false, exec_available: false, pty_available: false,
          exec_unavailable_reason: operationError
            ? 'VM creation failed in Google Cloud; the row stays registered as evidence.'
            : 'VM is running; exec/PTY attach after agentsamd enrolls and Verify machine passes.',
          verified_at: new Date(at * 1000).toISOString(),
        },
      }, at);
      instance = { instance_id: row.id, provider_state: providerState };
    }
  }
  return {
    provider: 'google_cloud',
    project_id: projectId, zone, operation_id: operationId,
    operation_status: operationStatus, done,
    error: operationError,
    instance,
  };
}

/** Connect an existing discovered VM: mint expiring enrollment + command. */
export async function connectGoogleCloudVm(env, accountId, body = {}, options = {}) {
  const instanceId = clean(body.instance_id || body.instanceId);
  if (!instanceId) throw provisionError('google_instance_id_required', 400);
  const row = await env.DB.prepare(
    'SELECT id, name, provider, substrate, metadata_json FROM terminal_instances '
    + 'WHERE id = ? AND account_id = ? LIMIT 1',
  ).bind(instanceId, accountId).first().catch(() => null);
  if (!row?.id) throw provisionError('google_instance_not_found', 404);
  if (row.provider !== 'google_cloud') throw provisionError('google_instance_provider_mismatch', 400);
  const serverOrigin = clean(options.serverOrigin || body.server_origin);
  if (!/^https:\/\//.test(serverOrigin)) throw provisionError('google_server_origin_required', 400);
  const mint = options.mintMachineEnrollment || mintMachineEnrollment;
  let enrollment;
  try {
    enrollment = await mint(env, accountId, {
      instanceId: row.id,
      name: row.name,
      executionLane: 'remote',
      substrate: 'vm',
      expiresInSeconds: GOOGLE_ENROLLMENT_TTL_SECONDS,
    });
  } catch (error) {
    if (clean(error?.code) === 'machine_runtime_already_paired') {
      throw provisionError('google_vm_already_paired', 409, {
        instance_id: row.id,
        remediation: 'This VM already has a paired agentsamd connection. Use Verify machine; rotate the credential only if the VM lost it.',
      });
    }
    throw error;
  }
  return {
    provider: 'google_cloud',
    instance_id: row.id,
    connection_id: enrollment.connectionId,
    name: row.name,
    command: googleConnectCommand({ serverOrigin, code: enrollment.code }),
    enrollment_expires_at: enrollment.expiresAt,
    next: 'Run the command on the VM (SSH or serial console). It installs AgentSam, redeems the one-time code before it expires, and installs agentsamd; then Verify machine.',
  };
}

const PROVISION_ROUTE = /^\/api\/machines\/providers\/google_cloud\/(create|connect|operation)$/;

export async function handleGoogleCloudProvisionRoute(request, env, identity = {}, options = {}) {
  const url = new URL(request.url);
  const match = PROVISION_ROUTE.exec(url.pathname);
  if (!match) return null;
  const accountId = typeof identity.sessionAccount === 'function'
    ? await identity.sessionAccount().catch(() => null) : null;
  if (!accountId) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  const [, action] = match;
  try {
    if (action === 'operation') {
      if (request.method !== 'GET') return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
      const query = Object.fromEntries(url.searchParams.entries());
      return Response.json({ ok: true, ...await pollGoogleCloudOperation(env, accountId, query, options) });
    }
    if (request.method !== 'POST') return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405 });
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return Response.json({ ok: false, error: 'origin_not_allowed' }, { status: 403 });
    const body = await request.json().catch(() => ({}));
    const scoped = { ...options, serverOrigin: options.serverOrigin || url.origin };
    if (action === 'create') {
      return Response.json({ ok: true, ...await createGoogleCloudVm(env, accountId, body, scoped) }, { status: 202 });
    }
    return Response.json({ ok: true, ...await connectGoogleCloudVm(env, accountId, body, scoped) });
  } catch (error) {
    const code = clean(error?.code) || 'google_cloud_provision_failed';
    const { code: _code, status, ...extra } = error || {};
    return Response.json(
      { ok: false, error: code, ...extra },
      { status: Number(status) || 400, headers: { 'cache-control': 'private, no-store' } },
    );
  }
}
