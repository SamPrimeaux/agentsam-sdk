/**
 * SAM OS bootstrap. Local packaged operations never require D1/network calls.
 * Hosts may register independently installed operation packs; a D1 tool record
 * alone does not bind a handler or grant an execution permission.
 */
import { CORE_OPERATIONS } from './packs/core.js';
import { getSamOperation, registerSamOperation, listSamOperations, toSamOperationCard } from './registry.js';
import { getCapabilityManifest } from '../capabilities/manifest.js';
import { OPERATION_CATALOG } from './operation-packs/generated-v2/catalog.js';
import { RUNTIME_OPERATION_IDS, RUNTIME_OPERATION_ID_SET, runtimeOperationEffect } from '../../packages/runtime-protocol/src/operations.js';
import { createGeneratedSamOperations } from './operation-packs/generated-v2/operation-pack.js';
import { defineSamOperation } from './define.js';
import { validateSamInput, validateSamOutput } from './validation.js';
import { buildSamResult } from './result.js';
import { createCmsOperations } from './packs/cms/machine.js';
import { createAuthoringOperations } from './packs/authoring/index.js';
import { createEvidenceOperations } from './packs/evidence/index.js';
import { createCadOperations } from './packs/cad/index.js';
import { createAcpOperations } from './packs/acp.js';
import { createProviderAgentOperations } from './packs/provider-agent.js';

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
    scope: 'catalog',
    registered: operations.map(op => op.id),
    available: operations.map(op => op.id),
    core_count: CORE_OPERATIONS.filter(op => operations.some(item => item.id === op.id)).length,
    pack_status: [...packs.values()].map(({ id, result }) => ({
      id, installed: result !== null,
      registered: result?.registered || [],
      unavailable: result?.unavailable || [],
    })),
  };
}

export function operationRequiresAuthorization(def) {
  const declared = value => Array.isArray(value) ? value.length > 0 : Boolean(value);
  return def.risk !== 'read_only' ||
    def.execution.sideEffects !== 'none' ||
    declared(def.auth?.account) ||
    declared(def.auth?.provider) ||
    declared(def.authority) ||
    declared(def.capability_refs);
}

/** Legacy host manifests use a different vocabulary; unknown effects or
 * explicitly elevated risk require trusted authorization, never assumed read.
 */
export function hostCapabilityRequiresAuthorization(spec) {
  return !['none', 'network-read'].includes(spec?.side_effects) ||
    (spec?.risk != null && !['read', 'read_only'].includes(spec.risk));
}

function decisionAllows(decision) {
  return decision === true || decision?.allow === true;
}

function requireNotCancelled(signal) {
  if (!signal?.aborted) return;
  throw Object.assign(new Error('Operation was cancelled before dispatch'), {
    name: 'AbortError', code: 'sam_operation_cancelled',
  });
}

/** Shared authorization semantics for registered and explicitly bound host operations.
 * Additional restrictions can deny, never override a previous denial.
 * Cancellation is rechecked after asynchronous authorization, before dispatch.
 */
export async function evaluateSamAuthorizers(authorizers, context, signal) {
  const decisions = [];
  const seen = new Set();
  requireNotCancelled(signal);
  for (const [source, authorize] of authorizers) {
    if (typeof authorize !== 'function' || seen.has(authorize)) continue;
    seen.add(authorize);
    const decision = await authorize(context);
    requireNotCancelled(signal);
    if (!decisionAllows(decision)) return { allowed: false, denial: decision, decisions };
    decisions.push({ source, decision });
  }
  return { allowed: true, decisions };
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
 * One operation inventory, projected from existing authorities. A declaration
 * is neither a handler nor an authorization grant. Do not persist a second
 * catalog or manufacture handlers for provider-dependent declarations.
 */
function projectOperationCatalog(definitions, adapter = null, { includeUnbound = true, runtimeBound = false } = {}) {
  const rows = new Map();
  function merge(id, fields, source) {
    if (typeof id !== 'string' || !id) return;
    const previous = rows.get(id) || { id, declared: true, handler_bound: false,
      binding_kind: 'unbound', authorization_state: 'not_evaluated',
      sources: [] };
    rows.set(id, { ...previous, ...fields, id,
      sources: [...new Set([...previous.sources, source])] });
  }
  for (const def of Object.values(getCapabilityManifest().capabilities)) {
    merge(def.id, { module: def.domain, action: def.id.split('.').at(-1),
      summary: def.description || def.id, model: def.model_required ? 'required' : 'never',
      risk: hostCapabilityRequiresAuthorization(def) ? 'write' : 'read_only',
      network: def.side_effects === 'network-read' ? 'required' : 'optional',
      side_effects: def.side_effects || 'unknown', lanes: [], status: def.status,
      contract: def, implementation_owner: def.package || null }, 'sdk-capability-manifest');
  }
  for (const def of OPERATION_CATALOG) {
    if (def.aliasFor) continue;
    const read = ['read','platform_read','script_artifact_read'].includes(def.policy?.effect);
    merge(def.name, { module: def.policy?.pack || 'generated',
      action: def.name.split('.').at(-1), summary: def.description || def.name,
      risk: read ? 'read_only' : 'write', model: 'never', lanes: [],
      side_effects: def.policy?.effect || 'unknown', status: 'stable',
      contract: def, implementation_owner: def.handler_ref || null }, 'generated-operation-contract');
  }
  for (const id of RUNTIME_OPERATION_IDS) {
    merge(id, { module: id.split('.')[0], action: id.split('.').slice(1).join('.'),
      summary: id + ' through a selected runtime-protocol adapter',
      risk: runtimeOperationEffect(id) === 'read' ? 'read_only' : 'write',
      side_effects: runtimeOperationEffect(id) === 'read' ? 'none' : 'runtime',
      handler_bound: runtimeBound, binding_kind: runtimeBound ? 'runtime' : 'unbound',
      implementation_owner: '@inneranimalmedia/runtime-protocol' }, 'runtime-protocol');
  }
  // Only this instance's attached adapter can bind a host capability.
  // Binding is evaluated dynamically; provider setup may change readiness.
  if (adapter && typeof adapter.list === 'function') {
    const hostRows = adapter.list({status:null}) || [];
    for (const row of hostRows) {
      const id = row.id || row.name;
      if (!id) continue;
      let spec = null, bound = false;
      try {
        spec = adapter.describe?.(id);
        bound = !!spec && typeof adapter.invoke === 'function' && adapter.canInvoke?.(id) === true;
      } catch { /* unavailable contract; do not advertise execution */ }
      const contract = spec || row;
      merge(id, {
        module: contract.domain || contract.category || 'host',
        action: id.split('.').at(-1), summary: contract.description || row.description || id,
        risk: hostCapabilityRequiresAuthorization(contract) ? 'write' : 'read_only',
        model: contract.model_required ? 'required' : 'never',
        network: contract.side_effects === 'network-read' ? 'required' : 'optional',
        side_effects: contract.side_effects || 'unknown', lanes: [],
        status: contract.status || 'stable', contract,
        handler_bound: bound, binding_kind: bound ? 'host' : 'unbound',
        implementation_owner: contract.package || rows.get(id)?.implementation_owner || null,
      }, 'installed-host-capability-adapter');
    }
  }
  // The kernel's explicit operation registration always wins on a collision.
  // Never pick a different handler based on which one happened to be reachable.
  for (const def of definitions) {
    merge(def.id, { ...toSamOperationCard(def), contract: operationContract(def),
      handler_bound: true, binding_kind: 'kernel',
      implementation_owner: def.module }, 'kernel-registration');
  }
  return [...rows.values()].filter(row => includeUnbound || row.handler_bound)
    .sort((a,b) => a.id.localeCompare(b.id));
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
  controlPlane = null,
  agentProvider = null,
  operations = [],
  capabilityAdapter = null,
  runtime = null,
  authorizeHostCapability = null,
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
  if (controlPlane) registerPack(createAcpOperations(controlPlane), true);
  if (agentProvider) registerPack(createProviderAgentOperations(agentProvider), false);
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
    /** Live observations are separate from registry-only status(). */
    async observeSystem(options = {}) {
      const { collectRuntimeStatus } = await import('./system-status.js');
      return collectRuntimeStatus(options);
    },
    list: () => [...registry.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    catalog: (options = {}) => projectOperationCatalog(registry.values(), capabilityAdapter, { runtimeBound: typeof runtime?.invoke === 'function', ...options }),
    hasHostBinding: id => !get(id) && !!capabilityAdapter && capabilityAdapter.canInvoke?.(id) === true,
    status: () => {
      const catalog = os.catalog();
      const bound = catalog.filter(row => row.handler_bound);
      return ({
      schema: 'agentsam.os.status.v1',
      runtime: 'sam_os',
      scope: 'kernel_instance',
      initialization_state: 'operations_registered',
      execution_engine: 'available',
      execution_lanes: ['local'],
      default_lane: defaultLane,
      core_count: CORE_OPERATIONS.filter(op => registry.has(op.id)).length,
      operation_count: registry.size,
      declared_count: catalog.length,
      bound_count: bound.length,
      unbound_count: catalog.length - bound.length,
      host_bound_count: bound.filter(row => row.binding_kind === 'host').length,
      available: bound.map(row => row.id),
      generated_unavailable: [...unavailable],
      generated_aliases: [...aliases].map(([name, aliasFor]) => ({
        name, aliasFor, bound: registry.has(aliasFor),
      })),
    }); },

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
        // One kernel entry: an owned binding wins, then a host adapter supplied
        // by the calling client. The adapter stays the downstream authority.
        const hostAdapter = capabilityAdapter || options.hostCapabilityAdapter || null;
        let bound = false;
        try { bound = !!hostAdapter && hostAdapter.canInvoke?.(operationId) === true; }
        catch {
          return failure({
            id: operationId, def: null, startedAt, lane, input,
            code: 'sam_host_binding_unavailable',
            message: 'Unable to resolve the host capability binding',
          });
        }
        if (bound) return os.executeHostCapability(hostAdapter, operationId, input, options);
        const runtimeBinding = runtime || options.runtime || null;
        if (RUNTIME_OPERATION_ID_SET.has(operationId) && typeof runtimeBinding?.invoke === 'function') {
          return os.executeRuntimeOperation(runtimeBinding, operationId, input, options);
        }
      }
      if (!def) {
        return failure({
          id: operationId, def: null, startedAt, lane, input,
          code: 'sam_operation_not_found',
          message: `Unknown operation: ${operationId}`,
        });
      }

      if (options.lane && options.execution?.lane && options.lane !== options.execution.lane) {
        return failure({
          id: operationId, def, startedAt, lane, input,
          code: 'sam_execution_lane_conflict',
          message: 'Conflicting execution lane requests',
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
          ['client', options.hostAuthorizeCapability],
          ['request', options.authorizeCapability],
        ].filter(([, candidate]) => typeof candidate === 'function');
        if (operationRequiresAuthorization(def) && !operationHost && authorizers.length === 0) {
          return failure({
            id: operationId, def, startedAt, lane, input,
            code: 'sam_authorization_unavailable',
            message: `Operation ${def.id} requires a trusted host authorization provider`,
          });
        }
        const authorization = await evaluateSamAuthorizers(authorizers, {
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
        }, options.signal);
        if (!authorization.allowed) {
          return failure({
            id: operationId, def, startedAt, lane, input,
            code: authorization.denial?.code || 'sam_operation_not_authorized',
            message: authorization.denial?.message || `access_denied: host authorization denied ${def.id}`,
          });
        }
        const authorizationDecisions = authorization.decisions;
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
        requireNotCancelled(options.signal);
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
              ...(domainError && typeof domainError === 'object' ? domainError : {}),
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

    /**
     * Execute an explicitly supplied host capability through this kernel's
     * authorization boundary. The adapter remains the downstream authority.
     * Legacy host capability IDs are not new registered SAM operations.
     */
    async executeHostCapability(adapter, operationId, input = {}, options = {}) {
      const startedAt = new Date().toISOString();
      let spec = null;
      let effects = 'unknown';
      let lane = 'local';
      const fail = (code, message, status = 'failed') => buildSamResult({
        operation: operationId, module: spec?.domain || 'host', ok: false,
        data: null, startedAt, lane, input,
        sideEffects: effects === 'none' ? [] : [effects], error: { code, message }, status,
      });
      try {
        requireNotCancelled(options.signal);
        if (capabilityAdapter && adapter !== capabilityAdapter) {
          return fail('sam_host_binding_conflict', 'This SamOS instance owns a different host binding');
        }
        const trustedHostAuthorize = capabilityAdapter
          ? authorizeHostCapability : options.hostAuthorizeCapability;
        if (get(operationId)) {
          return fail('sam_host_binding_conflict', 'A registered SAM operation owns this identifier');
        }
        if (adapter?.canInvoke?.(operationId) !== true || typeof adapter?.invoke !== 'function') {
          return fail('sam_host_contract_missing', 'Host capability is not bound');
        }
        try { spec = adapter.describe?.(operationId); }
        catch { return fail('sam_host_contract_missing', 'Host adapter has no contract'); }
        if (!spec || typeof spec !== 'object') {
          return fail('sam_host_contract_missing', 'Host adapter has no contract');
        }
        effects = String(spec.side_effects || 'unknown');
        // Preserve legacy receipt labels until the host catalog supplies
        // authoritative execution placement. Never select a runtime from this.
        lane = operationId.startsWith('agentsam_d1_') || operationId === 'agentsam_cf_d1_list' ? 'mcp' : 'local';
        if (options.lane && options.execution?.lane && options.lane !== options.execution.lane) {
          return fail('sam_execution_lane_conflict', 'Conflicting execution lane requests');
        }
        const requestedLane = options.lane || options.execution?.lane;
        if (requestedLane && requestedLane !== lane) {
          return fail('sam_execution_lane_unavailable', 'Host capability does not bind the requested execution lane');
        }
        const readOnly = !hostCapabilityRequiresAuthorization(spec);
        // Preserve the existing trusted-client requirement for host mutations.
        // A request-supplied callback cannot grant missing host authority.
        if (!readOnly && typeof trustedHostAuthorize !== 'function') {
          return fail('sam_host_approval_required', 'Explicit trusted host authorization is required');
        }
        const identity = typeof resolveIdentity === 'function'
          ? await resolveIdentity({ operation: operationId, input, execution: options.execution })
          : null;
        const authorization = await evaluateSamAuthorizers([
          ['host', authorize],
          ['client', trustedHostAuthorize],
          ['request', options.authorizeCapability],
        ], {
          id: operationId, operation: operationId, input, contract: spec,
          risk: spec.risk || (readOnly ? 'read_only' : 'write'),
          side_effects: effects, identity, execution: options.execution,
          authorization_context: options.authorizationContext,
        }, options.signal);
        if (!authorization.allowed) {
          return fail(authorization.denial?.code || 'sam_host_approval_required',
            authorization.denial?.message || 'Host operation was not authorized');
        }
        requireNotCancelled(options.signal);
        // The legacy adapter has no cancellation contract after dispatch.
        const raw = await adapter.invoke(operationId, input);
        const data = raw?.result ?? raw;
        const failed = raw?.ok === false || data?.ok === false;
        const domainError = failed ? (data?.error || raw?.error) : null;
        const outcome = buildSamResult({
          operation: operationId, module: spec.domain || 'host', ok: !failed, data,
          startedAt, lane, deterministic: spec.deterministic === true, modelUsed: false,
          sideEffects: effects === 'none' ? [] : [effects], input,
          ...(failed ? { status: 'failed', error: {
            ...(domainError && typeof domainError === 'object' ? domainError : {}),
            code: domainError?.code || (typeof domainError === 'string' ? domainError : 'sam_host_operation_failed'),
            message: domainError?.message || String(domainError || 'Host operation reported failure'),
          }} : {}),
        });
        if (typeof persistReceipt === 'function') {
          try {
            await persistReceipt(outcome, { operation: spec, input, identity });
          } catch (error) {
            outcome.warnings = [...(outcome.warnings || []), {
              code: 'sam_receipt_persistence_failed', message: error?.message || String(error),
            }];
          }
        }
        return outcome;
      } catch (error) {
        const cancelled = error?.name === 'AbortError' || error?.code === 'ABORT_ERR' ||
          error?.code === 'sam_operation_cancelled';
        return fail(error?.code || (cancelled ? 'sam_operation_cancelled' : 'sam_host_operation_failed'),
          String(error?.message || error).slice(0, 500), cancelled ? 'cancelled' : 'failed');
      }
    },

    /**
     * Execute a canonical runtime-protocol operation (filesystem, git, process,
     * terminal sessions, containers) through the same authorization boundary as
     * every other SAM operation. The runtime client stays the downstream
     * authority for lane, connection and credential selection; SAM never picks
     * a runtime, and never substitutes one for an unavailable selection.
     */
    async executeRuntimeOperation(binding, operationId, input = {}, options = {}) {
      const startedAt = new Date().toISOString();
      const effect = runtimeOperationEffect(operationId);
      const sideEffects = effect === 'read' ? [] : ['runtime'];
      const requestedLane = options.lane || options.execution?.lane || null;
      const fail = (code, message, status = 'failed') => buildSamResult({
        operation: operationId, module: operationId.split('.')[0], ok: false, data: null,
        startedAt, lane: requestedLane || 'local', input, sideEffects, error: { code, message }, status,
      });
      try {
        requireNotCancelled(options.signal);
        if (options.lane && options.execution?.lane && options.lane !== options.execution.lane) {
          return fail('sam_execution_lane_conflict', 'Conflicting execution lane requests');
        }
        const trusted = [authorize, authorizeHostCapability, options.hostAuthorizeCapability].filter(fn => typeof fn === 'function');
        if (effect !== 'read' && trusted.length === 0) {
          return fail('sam_host_approval_required', 'Explicit trusted host authorization is required');
        }
        const identity = typeof resolveIdentity === 'function'
          ? await resolveIdentity({ operation: operationId, input, execution: options.execution })
          : null;
        const authorization = await evaluateSamAuthorizers([
          ['host', authorize],
          ['client', authorizeHostCapability || options.hostAuthorizeCapability],
          ['request', options.authorizeCapability],
        ], {
          id: operationId, operation: operationId, input,
          contract: { id: operationId, domain: operationId.split('.')[0], side_effects: effect === 'read' ? 'none' : 'runtime' },
          risk: effect === 'read' ? 'read_only' : 'write', side_effects: effect === 'read' ? 'none' : 'runtime',
          identity, execution: options.execution, authorization_context: options.authorizationContext,
        }, options.signal);
        if (!authorization.allowed) {
          return fail(authorization.denial?.code || 'sam_host_approval_required',
            authorization.denial?.message || 'Runtime operation was not authorized');
        }
        requireNotCancelled(options.signal);
        const raw = await binding.invoke({
          accountId: identity?.account_id || identity?.accountId || options.execution?.account_id || options.execution?.accountId || undefined,
          lane: requestedLane || undefined,
          connectionId: options.execution?.connection_id || options.execution?.connectionId || undefined,
          operation: operationId, input, signal: options.signal,
        });
        const data = raw?.result ?? raw;
        const failed = raw?.ok === false || data?.ok === false;
        const domainError = failed ? (data?.error || raw?.error) : null;
        const outcome = buildSamResult({
          operation: operationId, module: operationId.split('.')[0], ok: !failed, data,
          startedAt, lane: raw?.execution_lane || raw?.lane || requestedLane || 'local',
          deterministic: true, modelUsed: false, sideEffects, input,
          ...(failed ? { status: 'failed', error: {
            ...(domainError && typeof domainError === 'object' ? domainError : {}),
            code: domainError?.code || (typeof domainError === 'string' ? domainError : 'sam_runtime_operation_failed'),
            message: domainError?.message || String(domainError || 'Runtime operation reported failure'),
          } } : {}),
        });
        if (typeof persistReceipt === 'function') {
          try { await persistReceipt(outcome, { operation: { id: operationId, side_effects: effect }, input, identity }); }
          catch (error) {
            outcome.warnings = [...(outcome.warnings || []), { code: 'sam_receipt_persistence_failed', message: error?.message || String(error) }];
          }
        }
        return outcome;
      } catch (error) {
        const cancelled = options.signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || error?.code === 'sam_operation_cancelled';
        return fail(error?.code || (cancelled ? 'sam_operation_cancelled' : 'sam_runtime_operation_failed'),
          String(error?.message || error).slice(0, 500), cancelled ? 'cancelled' : 'failed');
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
