/**
 * SAM OS bootstrap. Local packaged operations never require D1/network calls.
 * Hosts may register independently installed operation packs; a D1 tool record
 * alone does not bind a handler or grant an execution permission.
 */
import { CORE_OPERATIONS } from './packs/core.js';
import { getSamOperation, registerSamOperation, listSamOperations } from './registry.js';
import { createGeneratedSamOperations } from './operation-packs/generated-v2/operation-pack.js';
import { defineSamOperation } from './define.js';
import { validateSamInput, validateSamOutput } from './validation.js';
import { buildSamResult } from './result.js';
import { createCmsOperations } from './packs/cms/machine.js';
import { createAuthoringOperations } from './packs/authoring/index.js';
import { createEvidenceOperations } from './packs/evidence/index.js';
import { createCadOperations } from './packs/cad/index.js';

const packs = new Map();

export function registerOSPack({ id, install }) {
  if (typeof id !== 'string' || !id.trim() || typeof install !== 'function') {
    throw new TypeError('sam_os_pack_requires_id_and_sync_install');
  }
  if (packs.has(id)) throw new Error('sam_os_pack_already_registered:' + id);
  packs.set(id, { id, install, result: null });
  return id;
}

export function ensureOS() {
  for (const op of CORE_OPERATIONS) {
    if (!getSamOperation(op.id)) registerSamOperation(op);
  }
  for (const pack of packs.values()) {
    if (pack.result) continue;
    const result = pack.install();
    if (result?.then) throw new TypeError('sam_os_pack_install_must_be_synchronous:' + pack.id);
    pack.result = result ?? { registered: [], unavailable: [] };
  }
  return getOSStatus();
}

export function getOSStatus() {
  const operations = listSamOperations();
  return {
    schema: 'agentsam.os.status.v1',
    available: operations.map(op => op.id),
    core_count: CORE_OPERATIONS.filter(op => operations.some(item => item.id === op.id)).length,
    pack_status: [...packs.values()].map(({ id, result }) => ({
      id, installed: result !== null,
      registered: result?.registered || [],
      unavailable: result?.unavailable || [],
    })),
  };
}

function operationRequiresAuthorization(def) {
  const declared = value => Array.isArray(value) ? value.length > 0 : Boolean(value);
  return def.risk !== 'read_only' ||
    def.execution.sideEffects !== 'none' ||
    declared(def.auth?.account) ||
    declared(def.auth?.provider) ||
    declared(def.authority) ||
    declared(def.capability_refs);
}

function decisionAllows(decision) {
  return decision === true || decision?.allow === true;
}

function operationContract(def) {
  return {
    id: def.id,
    version: def.version,
    module: def.module,
    action: def.action,
    summary: def.summary,
    execution: { ...def.execution, lanes: [...def.execution.lanes] },
    auth: def.auth || {},
    authority: def.authority || [],
    capability_refs: def.capability_refs || [],
    capabilities: def.capabilities || [],
    risk: def.risk,
  };
}

function failure({ id, def, startedAt, lane, input, code, message, status = 'failed' }) {
  const sideEffects = def?.execution?.sideEffects && def.execution.sideEffects !== 'none'
    ? [def.execution.sideEffects] : [];
  return buildSamResult({
    operation: id,
    module: def?.module,
    ok: false,
    data: null,
    startedAt,
    lane,
    deterministic: def?.execution?.model === 'never',
    sideEffects,
    input,
    error: { code, message },
    status,
  });
}

/**
 * Isolated SAM OS for one SDK host/account installation.
 *
 * SamOS owns the operation registry and the execution boundary. Authorization
 * is supplied by the trusted host; write-capable operations fail closed when
 * that host has not supplied an authorization decision.
 */
export function createSamOS({
  core = true,
  generated = null,
  cms = null,
  authoring = null,
  cad = null,
  evidence = null,
  operations = [],
  authorize = null,
  resolveIdentity = null,
  persistReceipt = null,
  defaultLane = 'local',
} = {}) {
  const registry = new Map();
  const unavailable = [];
  const aliases = new Map();
  const operationHosts = new Map();

  // Compatibility aliases resolve to their canonical handler without creating
  // duplicate model tools or relaxing the canonical execution authorization.
  const get = (id) => registry.get(id) || registry.get(aliases.get(id)) || null;
  const register = (def) => {
    if (registry.has(def.id) || aliases.has(def.id)) throw new Error('sam_os_duplicate_operation:' + def.id);
    registry.set(def.id, def);
    return def;
  };

  const registerPack = (defs, host) => {
    for (const op of defs) {
      register(op);
      if (host) operationHosts.set(op.id, host);
    }
  };

  if (core) for (const op of CORE_OPERATIONS) register(op);
  if (operations.length) {
    const pending = [...operations].map(def => defineSamOperation(def));
    const seen = new Set([...registry.keys(), ...aliases.keys()]);
    for (const def of pending) {
      if (seen.has(def.id)) throw new Error('sam_os_duplicate_operation:' + def.id);
      seen.add(def.id);
    }
    for (const def of pending) registry.set(def.id, def);
  }
  // The domain pack's handler is the resource-scoped authority. Do not
  // reconstruct its grant or allow a caller-supplied context to bypass it.
  // A host-level authorization callback remains an additional restriction.
  if (cms) registerPack(createCmsOperations(cms), true);
  if (authoring) registerPack(createAuthoringOperations(authoring), true);
  if (cad) registerPack(createCadOperations(cad), true);
  if (evidence) registerPack(createEvidenceOperations(evidence), true);
  if (generated) {
    const result = createGeneratedSamOperations({
      defineSamOperation,
      getSamOperation: get,
      registerSamOperation: def => registerPack([def], true),
      ...generated,
    });
    unavailable.push(...result.unavailable);
    for (const alias of result.aliases || []) {
      if (registry.has(alias.name) || aliases.has(alias.name)) {
        throw new Error('sam_os_duplicate_operation:' + alias.name);
      }
      aliases.set(alias.name, alias.aliasFor);
    }
  }

  const os = {
    get,
    list: () => [...registry.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    status: () => ({
      schema: 'agentsam.os.status.v1',
      runtime: 'sam_os',
      execution_engine: 'available',
      core_count: CORE_OPERATIONS.filter(op => registry.has(op.id)).length,
      operation_count: registry.size,
      available: [...registry.keys()].sort(),
      generated_unavailable: [...unavailable],
      generated_aliases: [...aliases].map(([name, aliasFor]) => ({
        name, aliasFor, bound: registry.has(aliasFor),
      })),
    }),

    /**
     * Execute one registered operation through the single SAM runtime boundary.
     * This is the only supported handler-dispatch path for AgentSamClient.
     */
    async execute(operationId, input = {}, options = {}) {
      const startedAt = new Date().toISOString();
      const def = get(operationId);
      const requestedLane = options.lane || options.execution?.lane || defaultLane;
      const lane = requestedLane || 'local';

      if (!def) {
        return failure({
          id: operationId, def: null, startedAt, lane, input,
          code: 'sam_operation_not_found',
          message: `Unknown operation: ${operationId}`,
        });
      }

      if (!def.execution.lanes.includes(lane)) {
        return failure({
          id: operationId, def, startedAt, lane, input,
          code: 'sam_execution_lane_unsupported',
          message: `Operation ${def.id} does not declare the ${lane} execution lane`,
        });
      }
      // A declared remote/platform lane is not permission to execute its local
      // handler. Until a real lane adapter is bound, reject rather than lie.
      if (lane !== 'local') {
        return failure({
          id: operationId, def, startedAt, lane, input,
          code: 'sam_execution_lane_unavailable',
          message: `The ${lane} runtime adapter is not bound to this SamOS instance`,
        });
      }
      if (options.signal?.aborted) {
        return failure({
          id: operationId, def, startedAt, lane, input,
          code: 'sam_operation_cancelled',
          message: 'Operation was cancelled before execution',
          status: 'cancelled',
        });
      }

      let identity = null;
      let authorizationDecision = null;
      try {
        // Validate before asking the host for permission. Invalid input must
        // never create an approval prompt or authorization side effect.
        if (def.input_schema && typeof def.input_schema === 'object') {
          validateSamInput(input, def.input_schema);
        }
        const operationHost = operationHosts.get(def.id) || null;
        const identityProvider = resolveIdentity;
        if (typeof identityProvider === 'function') {
          identity = await identityProvider({
            operation: def.id, input, execution: options.execution,
          });
        }
        const authorizers = [
          ['host', authorize],
          ['client', options.authorizeCapability],
        ].filter(([, candidate]) => typeof candidate === 'function');
        if (operationRequiresAuthorization(def) && !operationHost && authorizers.length === 0) {
          return failure({
            id: operationId, def, startedAt, lane, input,
            code: 'sam_authorization_unavailable',
            message: `Operation ${def.id} requires a trusted host authorization provider`,
          });
        }
        const authorizationDecisions = [];
        for (const [source, authorize] of authorizers) {
          const decision = await authorize({
            id: def.id,
            operation: def.id,
            requestedAlias: operationId !== def.id ? operationId : null,
            input,
            contract: operationContract(def),
            risk: def.risk,
            side_effects: def.execution.sideEffects,
            identity,
            execution: options.execution,
            authorization_context: options.authorizationContext,
          });
          if (!decisionAllows(decision)) {
            return failure({
              id: operationId, def, startedAt, lane, input,
              code: decision?.code || 'sam_operation_not_authorized',
              message: decision?.message || `access_denied: host authorization denied ${def.id}`,
            });
          }
          authorizationDecisions.push({ source, decision });
        }
        authorizationDecision = authorizationDecisions[0]?.decision ?? null;

        const context = {
          signal: options.signal,
          execution: options.execution,
          cwd: options.cwd || process.cwd(),
          env: options.env || process.env,
          identity,
          requestedAlias: operationId !== def.id ? operationId : null,
          authorization: authorizationDecision == null ? undefined : {
            operation: def.id,
            action: def.action,
            contract: operationContract(def),
            requestedAlias: operationId !== def.id ? operationId : null,
            allow: true,
            decision: authorizationDecision,
            decisions: authorizationDecisions.map(item => ({ source: item.source, decision: item.decision })),
          },
          idempotencyKey: options.idempotencyKey,
        };
        const data = await def.handler(input, context);
        const failed = data && typeof data === 'object' && data.ok === false;
        const domainError = failed ? data.error : null;

        if (!failed && def.output_schema && typeof def.output_schema === 'object') {
          validateSamOutput(data, def.output_schema);
        }

        const outcome = buildSamResult({
          operation: def.id,
          module: def.module,
          ok: !failed,
          data,
          startedAt,
          lane,
          deterministic: def.execution.model === 'never',
          modelUsed: false,
          sideEffects: def.execution.sideEffects === 'none' ? [] : [def.execution.sideEffects],
          input,
          ...(failed ? {
            error: {
              code: domainError?.code || (typeof domainError === 'string' ? domainError : 'sam_operation_failed'),
              message: domainError?.message || String(domainError || 'Operation reported failure'),
            },
            status: 'failed',
          } : {}),
          warnings: Array.isArray(data?.warnings) ? data.warnings : undefined,
        });

        if (typeof persistReceipt === 'function') {
          try {
            await persistReceipt(outcome, { operation: operationContract(def), input, identity });
          } catch (error) {
            outcome.warnings = [
              ...(outcome.warnings || []),
              {
                code: 'sam_receipt_persistence_failed',
                message: error?.message || String(error),
              },
            ];
          }
        }
        return outcome;
      } catch (error) {
        const cancelled = options.signal?.aborted ||
          error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
        return failure({
          id: operationId, def, startedAt, lane, input,
          code: error?.code || (cancelled ? 'sam_operation_cancelled' : 'sam_operation_failed'),
          message: error?.message || String(error),
          status: cancelled ? 'cancelled' : 'failed',
        });
      }
    },

    // Explicitly installed adapters may register additional real SAM operations.
    install: (defs) => {
      // Validate the entire pack before modifying this instance. A duplicate ID
      // inside the batch must not leave a partially installed capability set.
      const pending = [...defs].map(def => defineSamOperation(def));
      const seen = new Set([...registry.keys(), ...aliases.keys()]);
      for (const def of pending) {
        if (seen.has(def.id)) throw new Error('sam_os_duplicate_operation:' + def.id);
        seen.add(def.id);
      }
      for (const def of pending) registry.set(def.id, def);
      return os.status();
    },
  };
  return Object.freeze(os);
}
