import { getJson } from '../lib/core-client.js';
import {
  RUNTIME_ADAPTERS,
  RUNTIME_LIFECYCLES,
  RUNTIME_PROVIDERS,
  RUNTIME_PROTOCOL_SCHEMA,
  RUNTIME_SUBSTRATES,
  RUNTIME_TRANSPORTS,
  normalizeArch,
  normalizeLegacyConnection,
  substrateFromLegacyKind,
} from '../../packages/runtime-protocol/src/index.js';
import { createRuntimeSelector } from './runtime-selection.js';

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
  return provider;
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
export function normalizeTerminalRuntime(instance = {}, connection = {}) {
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
  const rawTransport = clean(connection.transport).toLowerCase();
  const transport = RUNTIME_TRANSPORTS.includes(rawTransport)
    ? rawTransport
    : normalizedLegacy.transport;
  const lifecycle = normalizeLifecycle(
    instance.lifecycle || connection.lifecycle,
    substrate,
    providerProduct,
  );
  const capabilities = objectValue(
    instance.capabilities || instance.capabilities_json
      || connection.capabilities || connection.capabilities_json,
  );
  const status = normalizeStatus(
    connection.health || connection.health_status || connection.last_health_status,
    instance.status,
  );
  const active = connection.active === true
    || connection.is_active === true
    || Number(connection.is_active) === 1;

  // Incomplete/legacy rows remain visible to provider-specific diagnostics,
  // but are not emitted as protocol candidates until their identity is clear.
  if (
    !RUNTIME_PROVIDERS.includes(provider)
    || !RUNTIME_SUBSTRATES.includes(substrate)
    || !RUNTIME_LIFECYCLES.includes(lifecycle)
    || !RUNTIME_ADAPTERS.includes(runtimeAdapter)
    || !RUNTIME_TRANSPORTS.includes(transport)
  ) return null;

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
    name: clean(connection.name || instance.name) || id,
    provider,
    substrate,
    provider_product: providerProduct || null,
    lifecycle,
    runtime_adapter: runtimeAdapter,
    transport,
    auth_mode: clean(connection.auth_mode || instance.auth_mode) || null,
    status,
    capabilities: Object.freeze({ ...capabilities }),
    architecture: normalizeArch(instance.architecture || instance.arch || connection.architecture) || 'unknown',
    os: normalizeOs(instance.os || instance.platform || connection.os),
    active,
    is_default: connection.default === true || connection.is_default === true || Number(connection.is_default) === 1,
    selectable: active && RUNNABLE_STATUSES.has(status) && capabilities.exec === true,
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
    const active = connection.active === true
      || connection.is_active === true
      || Number(connection.is_active) === 1;
    if (!active) continue;
    const instance = byId.get(clean(connection.instance_id));
    if (!instance) continue;
    const runtime = normalizeTerminalRuntime(instance, connection);
    if (runtime) runtimes.push(runtime);
  }
  return runtimes;
}

/**
 * Production registry adapter for the existing terminal_* authority.
 * No parallel runtime tables or provider-specific inventory are introduced.
 */
export function createTerminalRuntimeRegistry(options = {}) {
  const loader = options.getJsonImpl || getJson;
  return async function listRuntimes(context = {}) {
    const requestOptions = {
      env: options.env || context.env || process.env,
      home: options.home || context.home,
      explicit: options.token || context.token || '',
      fetchImpl: options.fetchImpl || context.fetchImpl,
    };
    const [instances, connections] = await Promise.all([
      loader('/api/terminal/instances', requestOptions),
      loader('/api/terminal/connections', requestOptions),
    ]);
    return terminalRuntimesFromAuthorityStatus({
      instances: instances?.instances || [],
      connections: connections?.connections || [],
    });
  };
}

/** Ready-to-use ACP selector backed by the authenticated terminal_* registry. */
export function createTerminalRuntimeSelector(options = {}) {
  return createRuntimeSelector({ listRuntimes: createTerminalRuntimeRegistry(options) });
}
