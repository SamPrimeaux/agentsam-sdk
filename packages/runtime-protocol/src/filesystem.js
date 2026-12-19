/**
 * Canonical filesystem boundary for SamOS.
 *
 * Binds the 13 canonical `filesystem.*` operation IDs (operations.js) to an
 * existing runtime client as a host capability adapter, so `sam.invoke()` and
 * the `sam.filesystem` projection share one kernel path, authorization and
 * receipt. Identity is the account + selected connection; callers cannot
 * supply authority (account, connection, adapter or confinement) in input.
 * No fallback: an unsupported operation on the selected connection fails with
 * the runtime client's stable error code.
 */
import { RUNTIME_FILESYSTEM_OPERATIONS } from './operations.js';

export const FILESYSTEM_READ_OPERATIONS = Object.freeze([
  'filesystem.capabilities', 'filesystem.list', 'filesystem.search', 'filesystem.stat',
  'filesystem.hash', 'filesystem.preview', 'filesystem.read',
]);

/** Fields that would confer authority; only the trusted host binding sets them. */
export const FILESYSTEM_AUTHORITY_FIELDS = Object.freeze([
  'account_id', 'accountId', 'connection_id', 'connectionId', 'runtime_adapter',
  'runtimeAdapter', 'lane', 'confinement', 'allowed_roots', 'root',
]);

const SIDE_EFFECTS = Object.freeze({
  'filesystem.write': 'filesystem-write',
  'filesystem.create': 'filesystem-write',
  'filesystem.patch': 'filesystem-write',
  'filesystem.rename': 'filesystem-write',
  'filesystem.mkdir': 'filesystem-write',
  'filesystem.remove': 'filesystem-delete',
});

const code = (c, message) => Object.assign(new Error(message), { code: c });

export function filesystemOperationContract(operationId) {
  if (!RUNTIME_FILESYSTEM_OPERATIONS.includes(operationId)) return null;
  const side_effects = SIDE_EFFECTS[operationId] || 'none';
  return Object.freeze({
    id: operationId, domain: 'filesystem', side_effects,
    risk: side_effects === 'none' ? 'read_only' : 'write',
    deterministic: true, package: 'runtime-protocol',
  });
}

/**
 * @param {object} options
 * @param {{invoke:Function}} options.runtimeClient  createRuntimeClient() result
 * @param {string} options.accountId   owning account (trusted host value)
 * @param {string} [options.connectionId] explicit selected connection; never replaced
 * @param {string} [options.lane]
 */
export function createRuntimeFilesystemAdapter({ runtimeClient, accountId, connectionId = null, lane = null } = {}) {
  if (typeof runtimeClient?.invoke !== 'function') {
    throw code('runtime_client_required', 'a runtime client with invoke() is required');
  }
  if (typeof accountId !== 'string' || !accountId.trim()) {
    throw code('runtime_account_required', 'accountId is required');
  }
  return Object.freeze({
    canInvoke: id => RUNTIME_FILESYSTEM_OPERATIONS.includes(id),
    list: () => RUNTIME_FILESYSTEM_OPERATIONS.map(filesystemOperationContract),
    describe: id => {
      const contract = filesystemOperationContract(id);
      if (!contract) throw code('sam_host_contract_missing', 'not a canonical filesystem operation');
      return contract;
    },
    async invoke(id, input = {}) {
      if (!RUNTIME_FILESYSTEM_OPERATIONS.includes(id)) {
        throw code('filesystem_operation_unknown', `not a canonical filesystem operation: ${id}`);
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw code('filesystem_input_invalid', 'input must be an object');
      }
      const forbidden = FILESYSTEM_AUTHORITY_FIELDS.find(key => key in input);
      if (forbidden) {
        throw code('filesystem_input_authority_forbidden', `${forbidden} cannot be supplied by a request`);
      }
      const result = await runtimeClient.invoke({
        accountId, lane: lane || undefined, connectionId, operation: id, input,
      });
      return { ok: true, result };
    },
  });
}
