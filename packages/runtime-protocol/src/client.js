import { dispatch, ADAPTERS } from './dispatch.js';
import { createProviderNativeAdapter } from './adapters/provider-native.js';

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

/**
 * Resolve a connection's execution lane from an explicit registration field.
 * Substrate is only a fallback vocabulary; provider identity is never used to
 * infer a lane.
 */
export function runtimeLane(connection = {}) {
  const metadata = objectValue(connection.metadata_json || connection.metadata);
  const explicit = clean(
    connection.execution_lane || connection.lane || metadata.execution_lane || metadata.lane
      || metadata.runtime?.execution_lane || metadata.runtime?.lane,
  ).toLowerCase();
  const substrate = clean(connection.substrate || connection.instance_substrate).toLowerCase();
  if (explicit === 'sandbox') {
    return ['sandbox', 'container', 'vm', 'microvm'].includes(substrate) ? 'sandbox' : null;
  }
  if (['local', 'remote'].includes(explicit)) return explicit;
  if (['host', 'workstation'].includes(substrate)) return 'local';
  if (['vm', 'microvm', 'kubernetes'].includes(substrate)) return 'remote';
  if (substrate === 'sandbox') return 'sandbox';
  return null;
}

function isActive(connection) {
  return connection?.active === true
    || connection?.is_active === true
    || Number(connection?.is_active) === 1;
}

function isReady(connection) {
  const status = clean(connection?.status || connection?.instance_status).toLowerCase();
  const health = clean(connection?.health_status).toLowerCase();
  if (['offline', 'error', 'failed', 'stopped', 'deleting', 'provisioning'].includes(status)) return false;
  if (['unhealthy', 'unreachable', 'auth_error', 'disabled'].includes(health)) return false;
  return true;
}

function runtimeError(code, message, details = {}) {
  const error = new Error(message || code);
  error.code = code;
  Object.assign(error, details);
  return error;
}

/**
 * Select exactly one account-owned connection. An explicit connection wins;
 * otherwise a unique default wins, then a sole candidate. Ambiguity is an
 * error: the SDK never silently changes machines or providers.
 */
export function selectRuntimeConnection(connections = [], {
  accountId,
  lane,
  connectionId = null,
} = {}) {
  const owner = clean(accountId);
  const targetLane = clean(lane).toLowerCase();
  if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
  if (!['local', 'remote', 'sandbox'].includes(targetLane)) {
    throw runtimeError('runtime_lane_invalid', 'lane must be local, remote, or sandbox');
  }
  if (!Array.isArray(connections)) {
    throw runtimeError('runtime_connection_store_invalid', 'connection store must return an array');
  }

  const foreign = connections.find((connection) => clean(connection?.account_id) && clean(connection.account_id) !== owner);
  if (foreign) throw runtimeError('runtime_connection_account_mismatch', 'connection store returned a connection owned by another account');

  const candidates = connections.filter((connection) =>
    (!clean(connection?.account_id) || clean(connection.account_id) === owner)
    && isActive(connection)
    && isReady(connection)
    && runtimeLane(connection) === targetLane,
  );

  const requestedId = clean(connectionId);
  if (requestedId) {
    const selected = candidates.find((connection) => clean(connection.id || connection.connection_id) === requestedId);
    if (!selected) {
      const exists = connections.some((connection) => clean(connection.id || connection.connection_id) === requestedId);
      throw runtimeError(
        exists ? 'runtime_connection_not_selectable' : 'runtime_connection_not_found',
        exists ? 'selected connection is not active, ready, and in the requested lane' : 'selected connection does not belong to this account or does not exist',
      );
    }
    return selected;
  }

  if (!candidates.length) {
    throw runtimeError('runtime_connection_missing', `no active ${targetLane} runtime connection is registered for this account`);
  }
  const defaults = candidates.filter((connection) => connection.is_default === true || Number(connection.is_default) === 1 || connection.default === true);
  if (defaults.length > 1) {
    throw runtimeError('runtime_default_ambiguous', `more than one ${targetLane} connection is marked as default`, {
      connectionIds: defaults.map((connection) => clean(connection.id || connection.connection_id)).filter(Boolean),
    });
  }
  if (defaults.length === 1) return defaults[0];
  if (candidates.length === 1) return candidates[0];
  throw runtimeError('runtime_connection_selection_required', `choose a ${targetLane} connection`, {
    connectionIds: candidates.map((connection) => clean(connection.id || connection.connection_id)).filter(Boolean),
  });
}

async function resolveCredential(resolver, connection, accountId) {
  const reference = clean(connection.credential_ref || connection.access_credential_ref);
  const authMode = clean(connection.auth_mode).toLowerCase();
  const credentialRequired = ['connection_token', 'bridge_key', 'platform_bridge', 'api_key', 'service_token'].includes(authMode);
  if (!reference && !credentialRequired) return null;
  if (!resolver) {
    if (!credentialRequired) return null;
    throw runtimeError('runtime_credential_resolver_unavailable', 'this connection requires an account credential resolver');
  }
  const query = {
    accountId,
    provider: clean(connection.credential_provider || connection.provider || connection.instance_provider).toLowerCase(),
    connectionId: typeof resolver.resolveById === 'function' ? null : (reference || null),
    credentialRef: reference || null,
    secretName: typeof resolver.resolveById === 'function' ? (reference || null) : null,
    authMode,
    purpose: 'terminal.runtime',
    kind: 'provider_api_key',
  };
  let result = null;
  if (reference && typeof resolver.resolveById === 'function') {
    result = await resolver.resolveById({ accountId, credentialId: reference, purpose: query.purpose, actor: 'agentsamd:runtime' }, connection);
  }
  if (!result) {
    result = typeof resolver === 'function'
      ? await resolver(query, connection)
      : await resolver.resolve(query, connection);
  }
  if (!result?.value) {
    if (!credentialRequired) return null;
    throw runtimeError('runtime_credential_missing', 'the selected connection credential is not available in the account Vault');
  }
  return result;
}

/**
 * Portable account-scoped runtime client. The host supplies its own connection
 * store, Vault resolver, transport adapters and fetch implementation. It has no
 * dependency on ExecOS, Local Studio, Cloudflare, Google Cloud or a database.
 */
export function createRuntimeClient({
  connectionStore,
  credentialResolver,
  pluginToolExecutor,
  adapters = ADAPTERS,
  fetch: fetchImpl = globalThis.fetch,
  maxAttempts = 1,
  backoffMs = 250,
  sleep,
} = {}) {
  const listConnections = typeof connectionStore === 'function'
    ? connectionStore
    : connectionStore?.list?.bind(connectionStore);
  if (typeof listConnections !== 'function') {
    throw runtimeError('runtime_connection_store_required', 'provide connectionStore.list({ accountId })');
  }
  const runtimeAdapters = pluginToolExecutor
    ? { ...adapters, provider_native: createProviderNativeAdapter(pluginToolExecutor) }
    : adapters;

  return Object.freeze({
    async list({ accountId, lane } = {}) {
      const owner = clean(accountId);
      if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
      const rows = await listConnections({ accountId: owner, lane: lane || null });
      if (!Array.isArray(rows)) throw runtimeError('runtime_connection_store_invalid', 'connection store must return an array');
      const foreign = rows.find((row) => clean(row?.account_id) && clean(row.account_id) !== owner);
      if (foreign) throw runtimeError('runtime_connection_account_mismatch', 'connection store returned a connection owned by another account');
      return rows.filter((row) => !lane || runtimeLane(row) === lane).map((row) => ({
        id: clean(row.id || row.connection_id),
        instance_id: clean(row.instance_id) || null,
        account_id: clean(row.account_id) || owner,
        name: clean(row.name),
        lane: runtimeLane(row),
        runtime_adapter: clean(row.runtime_adapter).toLowerCase(),
        transport: clean(row.transport).toLowerCase(),
        provider: clean(row.provider || row.instance_provider).toLowerCase(),
        substrate: clean(row.substrate || row.instance_substrate).toLowerCase(),
        status: clean(row.status || row.instance_status).toLowerCase(),
        health_status: clean(row.health_status).toLowerCase(),
        is_active: isActive(row),
        is_default: row.is_default === true || Number(row.is_default) === 1,
        capabilities: objectValue(row.capabilities ?? row.capabilities_json),
        plugin_id: clean(row.plugin_id || objectValue(row.metadata_json || row.metadata).plugin_id) || null,
        plugin_installation_id: clean(row.plugin_installation_id || objectValue(row.metadata_json || row.metadata).plugin_installation_id) || null,
        default_root: clean(row.default_root || objectValue(row.metadata_json || row.metadata).default_root || objectValue(row.metadata_json || row.metadata).root) || null,
        runtime_tools: objectValue(row.runtime_tools_json || row.runtime_tools || objectValue(row.metadata_json || row.metadata).runtime_tools),
        last_seen_at: row.last_seen_at || null,
      }));
    },

    async execute({ accountId, lane, connectionId = null, job, authorizeConnection } = {}) {
      const owner = clean(accountId);
      if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
      const rows = await listConnections({ accountId: owner, lane: lane || null });
      const selected = selectRuntimeConnection(rows, { accountId: owner, lane, connectionId });
      if (authorizeConnection && !(await authorizeConnection(selected))) {
        throw runtimeError('runtime_adapter_not_available', 'the selected connection no longer supports this execution route');
      }
      const adapterId = clean(selected.runtime_adapter).toLowerCase();
      if (!adapterId || !runtimeAdapters?.[adapterId]) {
        throw runtimeError('runtime_adapter_unsupported', `no runtime adapter is registered for ${adapterId || 'the selected connection'}`);
      }
      const endpoint = clean(selected.endpoint_url || selected.base_url);
      if (!endpoint && typeof runtimeAdapters[adapterId].execute !== 'function') {
        throw runtimeError('runtime_endpoint_missing', 'the selected runtime connection has no endpoint');
      }
      const credential = adapterId === 'provider_native' ? null : await resolveCredential(credentialResolver, selected, owner);
      const hydrated = {
        ...selected,
        id: clean(selected.id || selected.connection_id),
        base_url: endpoint,
        token: credential?.value || null,
        credential_source: credential?.source || null,
      };
      const result = await dispatch({
        connections: [hydrated],
        job,
        fetch: fetchImpl,
        maxAttempts,
        backoffMs,
        ...(sleep ? { sleep } : {}),
        adapters: runtimeAdapters,
      });
      if (!result.ok) throw runtimeError(result.error?.code || 'runtime_dispatch_failed', result.error?.message || 'runtime execution failed', {
        connectionId: hydrated.id,
        attempts: result.attempts || [],
      });
      return Object.freeze({
        ...result,
        account_id: owner,
        connection_id: hydrated.id,
        connection_name: clean(selected.name) || null,
        runtime_adapter: adapterId,
        transport: clean(selected.transport) || null,
      });
    },

    /** Invoke a filesystem, Git, terminal-session or provider-native runtime operation. */
    async invoke({ accountId, lane, connectionId = null, operation, input = {} } = {}) {
      const owner = clean(accountId);
      if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
      const operationName = clean(operation);
      if (!operationName) throw runtimeError('runtime_operation_required', 'operation is required');
      const rows = await listConnections({ accountId: owner, lane: lane || null });
      const selected = selectRuntimeConnection(rows, { accountId: owner, lane, connectionId });
      const adapterId = clean(selected.runtime_adapter).toLowerCase();
      const adapter = runtimeAdapters?.[adapterId];
      if (!adapter || typeof adapter.invoke !== 'function') {
        throw runtimeError('runtime_operation_unsupported', `runtime adapter ${adapterId || 'unknown'} does not support operations`);
      }
      const endpoint = clean(selected.endpoint_url || selected.base_url);
      const credential = adapterId === 'provider_native' ? null : await resolveCredential(credentialResolver, selected, owner);
      const hydrated = {
        ...selected,
        id: clean(selected.id || selected.connection_id),
        base_url: endpoint,
        token: credential?.value || null,
        credential_source: credential?.source || null,
      };
      const result = await dispatch({
        connections: [hydrated],
        job: { operation: operationName, input },
        fetch: fetchImpl,
        maxAttempts,
        backoffMs,
        ...(sleep ? { sleep } : {}),
        adapters: runtimeAdapters,
      });
      if (!result.ok) throw runtimeError(result.error?.code || 'runtime_dispatch_failed', result.error?.message || 'runtime operation failed', {
        connectionId: hydrated.id,
        attempts: result.attempts || [],
      });
      const payload = result.result && typeof result.result === 'object' ? result.result : { value: result.result };
      return Object.freeze({
        ...payload,
        account_id: owner,
        connection_id: hydrated.id,
        connection_name: clean(selected.name) || null,
        runtime_adapter: adapterId,
        transport: clean(selected.transport) || null,
      });
    },
  });
}
