import { isActiveConnection } from './eligibility.js';
import { runtimeLane } from './normalize.js';
import {
  RUNTIME_LIFECYCLES,
  RUNTIME_PROVIDERS,
  RUNTIME_PROTOCOL_SCHEMA,
  RUNTIME_SUBSTRATES,
  RUNTIME_TRANSPORTS,
  normalizeArch,
  normalizeLegacyConnection,
  substrateFromLegacyKind,
} from './schema.js';

const RUNNABLE_STATUSES = new Set(['ready', 'online', 'sleeping']);
const RUNTIME_STATUSES = new Set([
  'online', 'ready', 'sleeping', 'starting', 'offline', 'error',
  'provisioning', 'stopped', 'failed', 'deleting',
]);

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function objectValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeProvider(value) {
  const provider = clean(value).toLowerCase().replaceAll('-', '_').replaceAll(' ', '_');
  if (['gcp', 'google', 'google_cloud_platform'].includes(provider)) return 'google_cloud';
  if (provider === 'cf') return 'cloudflare';
  // Old AgentSam enrollment rows named the adapter as the compute provider.
  // Preserve the unknown/user-owned provider as custom; never invent a cloud.
  if (provider === 'agentsam') return 'custom';
  return RUNTIME_PROVIDERS.includes(provider) ? provider : 'custom';
}

function normalizeProduct(value) {
  const product = clean(value).toLowerCase().replaceAll('-', '_').replaceAll(' ', '_');
  if (product === 'computeengine') return 'compute_engine';
  if (product === 'cloudrun') return 'cloud_run';
  return product;
}

function normalizeStatus(...values) {
  for (const value of values) {
    const status = clean(value).toLowerCase();
    if (RUNTIME_STATUSES.has(status)) return status;
    if (['healthy', 'ok', 'active', 'running', 'connected'].includes(status)) return 'online';
    if (['unhealthy', 'disconnected', 'unreachable'].includes(status)) return 'offline';
  }
  return 'offline';
}

function normalizeLifecycle(value, substrate, product) {
  const declared = clean(value).toLowerCase();
  if (RUNTIME_LIFECYCLES.includes(declared)) return declared;
  if (['host', 'workstation', 'vm'].includes(substrate)) return 'persistent';
  if (substrate === 'sandbox') return 'ephemeral';
  if (product === 'docker') return 'persistent';
  if (['containers', 'cloud_run'].includes(product)) return 'scale_to_zero';
  return null;
}

function normalizeOs(value) {
  const os = clean(value).toLowerCase();
  if (['darwin', 'macos'].includes(os)) return 'darwin';
  if (['win32', 'windows'].includes(os)) return 'windows';
  if (os === 'linux') return 'linux';
  return 'unknown';
}

/**
 * Convert an authoritative terminal instance + connection pair into the
 * provider-neutral agentsam.runtime.v1 candidate consumed by ACP selection.
 *
 * Provider is read from the instance record. Legacy kind only supplies a
 * substrate; it never turns an arbitrary VM into Google Cloud or a sandbox
 * into Cloudflare.
 */
export function normalizeRuntimeCandidate(instance = {}, connection = {}) {
  const legacy = substrateFromLegacyKind(instance.kind);
  const provider = normalizeProvider(instance.provider || instance.compute_provider);
  const substrate = clean(instance.substrate || legacy.substrate).toLowerCase();
  const providerProduct = normalizeProduct(instance.provider_product || connection.provider_product);
  const normalizedLegacy = normalizeLegacyConnection({
    ...connection,
    runtime_adapter: connection.runtime_adapter || instance.runtime_adapter,
    provider,
    provider_product: providerProduct,
  });
  const runtimeAdapter = clean(
    connection.runtime_adapter || instance.runtime_adapter || normalizedLegacy.runtime_adapter,
  ).toLowerCase();
  const rawTransport = clean(connection.transport || connection.transport_provider).toLowerCase();
  // A registration or pairing label is not an executable transport.
  const transport = RUNTIME_TRANSPORTS.includes(rawTransport)
    ? rawTransport
    : (!rawTransport || ['container', 'platform_vpc', 'execos'].includes(rawTransport))
      ? normalizedLegacy.transport : null;
  const lifecycle = normalizeLifecycle(
    instance.lifecycle || connection.lifecycle,
    substrate,
    providerProduct,
  );
  const capabilities = objectValue(
    instance.capabilities || instance.capabilities_json
      || connection.capabilities || connection.capabilities_json,
  );
  // Installed CLI tools are placement evidence only. Never infer native
  // adapter operations (git, filesystem, etc.) from an executable name.
  const inventory = {};
  if (Array.isArray(capabilities.tools)) {
    for (const name of capabilities.tools) {
      if (typeof name === 'string' && /^[a-zA-Z0-9_.+-]{1,96}$/.test(name)) {
        inventory['tool.' + name] = true;
      }
    }
  }
  const status = normalizeStatus(
    connection.health || connection.health_status || connection.last_health_status,
    instance.status,
  );
  const active = isActiveConnection(connection);

  // Incomplete/legacy rows remain visible to provider-specific diagnostics,
  // but are not emitted as protocol candidates until their identity is clear.
  if (
    !RUNTIME_PROVIDERS.includes(provider)
    || !RUNTIME_SUBSTRATES.includes(substrate)
    || !RUNTIME_LIFECYCLES.includes(lifecycle)
    || !runtimeAdapter
    || !transport
  ) return null;

  const metadata = objectValue(instance.metadata || instance.metadata_json);
  const lane = runtimeLane({ ...connection, substrate, metadata });
  const ownership = ['localized', 'remote', 'sandbox'].includes(clean(metadata.ownership).toLowerCase())
    ? clean(metadata.ownership).toLowerCase()
    : lane === 'sandbox' || substrate === 'sandbox' ? 'sandbox'
    : provider === 'local' || lane === 'local' ? 'localized'
    : 'remote';
  // A discovered/registered resource with exec explicitly false (for
  // example a Cloudflare container app with no deployed binding) is
  // visible for alignment but never selectable for execution.
  const execAvailable = capabilities.exec !== false && metadata.exec_available !== false;

  const instanceId = clean(instance.id || instance.instance_id || connection.instance_id) || null;
  const connectionId = clean(connection.connection_id || connection.id) || null;
  const id = connectionId || instanceId;
  if (!id) return null;

  return Object.freeze({
    id,
    runtime_id: id,
    schema: RUNTIME_PROTOCOL_SCHEMA,
    protocol: RUNTIME_PROTOCOL_SCHEMA,
    instance_id: instanceId,
    connection_id: connectionId,
    execution_lane: lane,
    ownership,
    attachable: Boolean(connectionId) && execAvailable,
    name: clean(connection.name || instance.name) || id,
    provider,
    substrate,
    provider_product: providerProduct || null,
    lifecycle,
    runtime_adapter: runtimeAdapter,
    transport,
    auth_mode: clean(connection.auth_mode || instance.auth_mode) || null,
    status,
    capabilities: Object.freeze({ ...inventory, ...capabilities }),
    architecture: normalizeArch(instance.architecture || instance.arch || connection.architecture) || 'unknown',
    os: normalizeOs(instance.os || instance.platform || connection.os),
    active,
    is_default: connection.default === true || connection.is_default === true || Number(connection.is_default) === 1,
    selectable: active && execAvailable && RUNNABLE_STATUSES.has(status),
    source: 'terminal_registry',
    last_seen_at: connection.last_seen_at || instance.last_seen_at || null,
  });
}

/**
 * Normalize the account-scoped terminal authority response. Only active
 * connections become runtime candidates; inactive registrations are not
 * execution grants.
 */
export function terminalRuntimesFromAuthorityStatus(status = {}) {
  const instances = Array.isArray(status.instances) ? status.instances : [];
  const connections = Array.isArray(status.connections) ? status.connections : [];
  const byId = new Map();
  for (const instance of instances) {
    const id = clean(instance.id || instance.instance_id);
    if (id) byId.set(id, instance);
  }

  const runtimes = [];
  for (const connection of connections) {
    const active = isActiveConnection(connection);
    if (!active) continue;
    const instance = byId.get(clean(connection.instance_id));
    if (!instance) continue;
    const runtime = normalizeRuntimeCandidate(instance, connection);
    if (runtime) runtimes.push(runtime);
  }
  return runtimes;
}


export const normalizeTerminalRuntime = normalizeRuntimeCandidate;
