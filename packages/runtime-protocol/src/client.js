import { dispatch, ADAPTERS } from './dispatch.js';
import { createProviderNativeAdapter } from './adapters/provider-native.js';
import { discoverAgentsamdOperations, readLiveDaemonReport } from './adapters/agentsamd.js';
import { runtimeLane } from './normalize.js';
import { normalizeRuntimeCandidate } from './candidates.js';
import { selectRuntimeCandidate } from './selection.js';
import { isActiveConnection as isActive, isReadyConnection as isReady } from './eligibility.js';

export { runtimeLane } from './normalize.js';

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

function runtimeError(code, message, details = {}) {
  const error = new Error(message || code);
  error.code = code;
  Object.assign(error, details);
  return error;
}

function adapterSupportsOperation(runtimeAdapters, connection, operation) {
  const adapterId = clean(connection?.runtime_adapter).toLowerCase();
  const adapter = runtimeAdapters?.[adapterId];
  if (!adapter) return false;
  if (typeof adapter.supportsOperation === 'function') {
    return adapter.supportsOperation(clean(operation), connection) === true;
  }
  if (clean(operation) === 'terminal.execute') {
    return typeof adapter.execute === 'function' || typeof adapter.buildRequest === 'function';
  }
  return false;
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
  operation = null,
  runtimeAdapter = null,
  supportsOperation = null,
  probe = false,
} = {}) {
  const owner = clean(accountId);
  const targetLane = clean(lane).toLowerCase();
  const requestedId = clean(connectionId);
  const operationName = clean(operation);
  const requiredAdapter = clean(runtimeAdapter).toLowerCase();
  if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
  if (!targetLane && !requestedId) {
    throw runtimeError('runtime_lane_required', 'lane is required when a connection is not explicitly selected');
  }
  if (targetLane && !['local', 'remote', 'sandbox'].includes(targetLane)) {
    throw runtimeError('runtime_lane_invalid', 'lane must be local, remote, or sandbox');
  }
  if (!Array.isArray(connections)) {
    throw runtimeError('runtime_connection_store_invalid', 'connection store must return an array');
  }
  if (connections.some((connection) => !clean(connection?.account_id))) {
    throw runtimeError('runtime_connection_account_missing', 'runtime connection records must declare their owning account');
  }
  if (connections.some((connection) => clean(connection.account_id) !== owner)) {
    throw runtimeError('runtime_connection_account_mismatch', 'connection store returned a connection owned by another account');
  }

  const accountRows = connections.filter((connection) => clean(connection.account_id) === owner);
  const normalizeRow = (connection) => normalizeRuntimeCandidate(connection, connection);
  const requested = requestedId
    ? accountRows.find((connection) => clean(connection.id || connection.connection_id) === requestedId)
    : null;
  if (requestedId && !requested) {
    throw runtimeError('runtime_connection_not_found', 'selected connection does not belong to this account or does not exist', {
      connectionId: requestedId, reason: 'connection_not_found', retryable: false,
    });
  }

  if (requested) {
    const normalized = normalizeRow(requested);
    // An explicit probe (Check connection) must be able to re-test a connection
    // whose stored health is unreachable/unhealthy; otherwise that stored value
    // permanently blocks its own recovery. The bypass covers only the stored
    // readiness deny-list for this explicitly named connection: account
    // ownership, active state, lane, adapter and operation support below stay
    // strict, and ordinary execution selection never sets probe.
    const probeBypass = probe === true;
    if (!normalized || !isActive(requested) || (!probeBypass && !isReady(requested))) {
      throw runtimeError('runtime_connection_not_selectable', 'selected connection is not active, ready, and registered with the runtime protocol', {
        connectionId: requestedId,
        reason: !isActive(requested) ? 'connection_disabled' : 'connection_not_selectable',
        retryable: false,
      });
    }
    if (!normalized.execution_lane || (targetLane && normalized.execution_lane !== targetLane)) {
      throw runtimeError('runtime_connection_not_selectable', 'selected connection is not in the requested execution lane');
    }
    if (requiredAdapter && normalized.runtime_adapter !== requiredAdapter) {
      throw runtimeError('runtime_adapter_mismatch', 'selected connection does not use the requested runtime adapter', {
        connectionId: requestedId,
        requiredAdapter,
        actualAdapter: normalized.runtime_adapter || null,
      });
    }
    if (operationName && typeof supportsOperation === 'function' && !supportsOperation(requested, operationName)) {
      throw runtimeError('runtime_operation_unsupported', 'selected runtime adapter does not support ' + operationName, {
        connectionId: requestedId,
        runtimeAdapter: normalized.runtime_adapter || null,
        operation: operationName,
      });
    }
    try {
      // For a probe, validate identity/lane/adapter against a copy whose stored
      // health-derived status/selectable are neutralized; the real row is what
      // gets returned and dispatched to.
      const candidate = probeBypass ? { ...normalized, status: 'ready', selectable: true } : normalized;
      selectRuntimeCandidate([{ id: normalized.runtime_id, runtime: candidate }], {
        connection_id: requestedId,
        execution_lane: targetLane || normalized.execution_lane,
        runtime_adapter: requiredAdapter || undefined,
        statuses: ['ready', 'online', 'sleeping'],
        selection_mode: 'explicit',
      });
    } catch (error) {
      throw runtimeError('runtime_connection_not_selectable', error.message, {
        connectionId: requestedId,
        diagnostics: error.diagnostics || [],
      });
    }
    return requested;
  }

  const normalizedRows = accountRows
    .map((connection) => ({ connection, runtime: normalizeRow(connection) }))
    .filter(({ connection, runtime }) => runtime && isActive(connection) && isReady(connection))
    .filter(({ runtime }) => !targetLane || runtime.execution_lane === targetLane);

  if (!normalizedRows.length) {
    throw runtimeError('runtime_connection_missing', 'no active ' + targetLane + ' runtime connection is registered for this account');
  }

  const adapterRows = requiredAdapter
    ? normalizedRows.filter(({ runtime }) => runtime.runtime_adapter === requiredAdapter)
    : normalizedRows;
  if (!adapterRows.length) {
    throw runtimeError('runtime_adapter_unavailable', 'no active ' + targetLane + ' connection uses adapter ' + requiredAdapter, {
      runtimeAdapter: requiredAdapter,
    });
  }

  const operationRows = operationName && typeof supportsOperation === 'function'
    ? adapterRows.filter(({ connection }) => supportsOperation(connection, operationName))
    : adapterRows;
  if (!operationRows.length) {
    throw runtimeError('runtime_operation_unavailable', 'no active ' + targetLane + ' connection supports ' + operationName, {
      operation: operationName,
      connectionIds: adapterRows.map(({ connection }) => clean(connection.id || connection.connection_id)),
    });
  }

  const candidates = operationRows.map(({ runtime }) => ({ id: runtime.runtime_id, runtime }));
  let selection;
  try {
    selection = selectRuntimeCandidate(candidates, {
      execution_lane: targetLane,
      runtime_adapter: requiredAdapter || undefined,
      statuses: ['ready', 'online', 'sleeping'],
      selection_mode: 'explicit',
    });
  } catch (error) {
    if (error.code === 'runtime_selection_ambiguous') {
      throw runtimeError('runtime_connection_ambiguous', 'choose a runtime connection; multiple eligible connections are available', {
        connectionIds: error.diagnostics?.map((row) => row.id).filter(Boolean) || [],
      });
    }
    throw runtimeError(error.code || 'runtime_connection_missing', error.message, {
      diagnostics: error.diagnostics || [],
    });
  }

  return operationRows.find(({ runtime }) => runtime.runtime_id === selection.runtime_id)?.connection || null;
}

async function resolveCredential(resolver, connection, accountId) {
  const reference = clean(connection.credential_ref || connection.access_credential_ref);
  const authMode = clean(connection.auth_mode).toLowerCase();
  // An undeclared or unrecognized auth mode must never degrade into an
  // unauthenticated request. Explicit 'none' remains the only credential-free
  // basis, for routes whose trust is established elsewhere.
  if (!authMode) {
    throw runtimeError('runtime_auth_mode_required', 'the connection declares no auth_mode; declare one or "none" for explicitly trust-based routes');
  }
  const credentialRequired = ['connection_token', 'bridge_key', 'platform_bridge', 'api_key', 'service_token'].includes(authMode);
  if (authMode !== 'none' && !credentialRequired) {
    throw runtimeError('runtime_auth_mode_unsupported', 'the connection declares an unrecognized auth_mode: ' + authMode);
  }
  // "none" is an explicit no-credential contract, even if an obsolete
  // reference remains on the connection record.
  if (authMode === 'none') return null;
  if (authMode === 'connection_token' && !reference) {
    throw runtimeError('runtime_credential_reference_required', 'the selected machine has no registered runtime credential reference', { reason: 'credential_missing', retryable: false });
  }
  if (!resolver) {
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
  // A machine token is bound to this specific Vault row, not a provider
  // default or another credential selected after a failed exact lookup.
  if (!result && !(authMode === 'connection_token' && typeof resolver.resolveById === 'function')) {
    result = typeof resolver === 'function'
      ? await resolver(query, connection)
      : await resolver.resolve(query, connection);
  }
  if (!result?.value) {
    throw runtimeError('runtime_credential_missing', 'the selected connection credential is not available in the account Vault', { reason: 'credential_missing', retryable: false });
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
  // Compose one runtime registry. Consumers may add adapters, but a partial
  // product-specific map must never remove a built-in adapter.
  const runtimeAdapters = Object.freeze({
    ...ADAPTERS,
    ...(adapters && typeof adapters === 'object' ? adapters : {}),
    ...(pluginToolExecutor ? { provider_native: createProviderNativeAdapter(pluginToolExecutor) } : {}),
  });
  const supports = (connection, operation) => adapterSupportsOperation(runtimeAdapters, connection, operation);
  // Enrollment may contain exec only. Before refusing an explicitly named PTY
  // target, ask that exact account-owned daemon for its live protocol contract.
  // Do not probe unrelated machines or grant capabilities from catalog metadata.
  const selectWithDiscovery = async (rows, query) => {
    try {
      return selectRuntimeConnection(rows, query);
    } catch (error) {
      if (error.code !== 'runtime_operation_unsupported' || !query.connectionId
        || !clean(query.operation).startsWith('terminal.sessions.')) throw error;
      const row = selectRuntimeConnection(rows, { ...query, operation: null });
      if (row.runtime_adapter !== 'agentsamd') throw error;
      const report = await readLiveDaemonReport(query.accountId, row, '/v1/capabilities', {
        resolve: (_request, connection) => resolveCredential(credentialResolver, connection, query.accountId),
        fetchImpl,
      });
      if (report?.schema !== 'agentsam.runtime.v1') throw error;
      const live = objectValue(report.capabilities);
      const current = objectValue(row.capabilities ?? row.capabilities_json);
      const existing = Array.isArray(current.operations) ? current.operations.filter(name => typeof name === 'string' && !name.startsWith('terminal.sessions.')) : [];
      const ptyOperations = discoverAgentsamdOperations({}, live).filter(name => name.startsWith('terminal.sessions.'));
      const enriched = { ...row, capabilities: {
        ...current, pty: live.pty === true, 'pty.sessions': live['pty.sessions'] === true,
        'pty.io': live['pty.io'] === true, operations: [...new Set([...existing, ...ptyOperations])],
      } };
      return selectRuntimeConnection(rows.map(candidate => candidate === row ? enriched : candidate), query);
    }
  };
  const select = async ({ accountId, lane, connectionId = null, operation = null, runtimeAdapter = null, probe = false } = {}) => {
    const owner = clean(accountId);
    if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
    const rows = await listConnections({ accountId: owner, lane: lane || null, connectionId, operation });
    const selected = await selectWithDiscovery(rows, {
      accountId: owner,
      lane,
      connectionId,
      operation,
      runtimeAdapter,
      supportsOperation: supports,
      probe: probe === true && Boolean(connectionId),
    });
    const selectedLane = runtimeLane(selected);
    return { ...selected, lane: selectedLane, execution_lane: selected.execution_lane || selectedLane };
  };

  return Object.freeze({
    listAdapters() { return Object.keys(runtimeAdapters); },
    supports,
    select,
    async list({ accountId, lane, discoverCapabilities = false } = {}) {
      const owner = clean(accountId);
      if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
      const rows = await listConnections({ accountId: owner, lane: lane || null, discoverCapabilities });
      if (!Array.isArray(rows)) throw runtimeError('runtime_connection_store_invalid', 'connection store must return an array');
      if (rows.some((row) => !clean(row?.account_id))) {
        throw runtimeError('runtime_connection_account_missing', 'runtime connection records must declare their owning account');
      }
      if (rows.some((row) => clean(row.account_id) !== owner)) {
        throw runtimeError('runtime_connection_account_mismatch', 'connection store returned a connection owned by another account');
      }
      return rows.filter((row) => !lane || runtimeLane(row) === lane).map((row) => ({
        id: clean(row.id || row.connection_id),
        instance_id: clean(row.instance_id) || null,
        account_id: clean(row.account_id),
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
      const selected = selectRuntimeConnection(rows, {
        accountId: owner,
        lane,
        connectionId,
        operation: 'terminal.execute',
        supportsOperation: supports,
      });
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
        status: result.status,
        retryable: result.retryable === true,
        reason: result.error?.reason || null,
        remediation: result.error?.remediation || null,
        result: result.result,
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
    async invoke({ accountId, lane, connectionId = null, operation, input = {}, probe = false, binarySource } = {}) {
      const owner = clean(accountId);
      if (!owner) throw runtimeError('runtime_account_required', 'accountId is required');
      const operationName = clean(operation);
      if (!operationName) throw runtimeError('runtime_operation_required', 'operation is required');
      const rows = await listConnections({ accountId: owner, lane: lane || null, connectionId, operation: operationName });
      const selected = await selectWithDiscovery(rows, {
        accountId: owner,
        lane,
        connectionId,
        operation: operationName,
        supportsOperation: supports,
        probe: probe === true && Boolean(connectionId),
      });
      const adapterId = clean(selected.runtime_adapter).toLowerCase();
      const adapter = runtimeAdapters?.[adapterId];
      if (!adapter || typeof adapter.invoke !== 'function') {
        throw runtimeError('runtime_operation_unsupported', `runtime adapter ${adapterId || 'unknown'} does not support operations`);
      }
      if (binarySource && (adapterId !== 'agentsamd' || operationName !== 'filesystem.write' ||
          input.overwrite !== false || !input.path || typeof binarySource.open !== 'function')) {
        throw runtimeError('binary_transfer_unsupported', 'the selected adapter/operation does not support verified binary creation');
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
        job: { operation: operationName, input, ...(binarySource ? { binarySource } : {}) },
        fetch: fetchImpl,
        maxAttempts,
        backoffMs,
        ...(sleep ? { sleep } : {}),
        adapters: runtimeAdapters,
      });
      if (!result.ok) throw runtimeError(result.error?.code || 'runtime_dispatch_failed', result.error?.message || 'runtime operation failed', {
        connectionId: hydrated.id,
        status: result.status,
        retryable: result.retryable === true,
        reason: result.error?.reason || null,
        remediation: result.error?.remediation || null,
        result: result.result,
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
