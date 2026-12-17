import { EXECUTION_TIMEOUTS } from '../../packages/runtime-protocol/src/timeouts.js';
import { listSamOperations, toSamOperationCard } from './registry.js';
import { buildSamResult } from './result.js';
import { createSamOS, ensureOS, evaluateSamAuthorizers, operationRequiresAuthorization, hostCapabilityRequiresAuthorization } from './os.js';
import { evaluate as evaluateSamDecisions } from './decision/evaluate.js';

// Runtime-owned observation, never evidence handed in by the caller.
const observedReceipts = new WeakMap();

/**
 * Resolve root/cwd from common input shapes.
 * @param {unknown} input
 */
function resolveRoot(input, fallbackRoot = process.cwd()) {
  if (input == null) return fallbackRoot;
  if (typeof input === 'string') return input;
  if (typeof input === 'object') {
    const o = /** @type {Record<string, unknown>} */ (input);
    if (typeof o.root === 'string') return o.root;
    if (typeof o.cwd === 'string') return o.cwd;
    if (typeof o.projectRoot === 'string') return o.projectRoot;
  }
  return fallbackRoot;
}

/**
 * AgentSamClient — public facade over Systematic Autonomous Machinery (SAM).
 *
 * `sam` is the conventional variable name for this client. It is machinery,
 * not a human identity.
 *
 * @example
 * import { AgentSamClient } from '@inneranimalmedia/agentsam-sdk';
 * const sam = new AgentSamClient();
 * const result = await sam.invoke('repository.inspect', { root: '.' });
 */
export class AgentSamClient {
  /**
   * @param {object} [options]
   * @param {string} [options.apiKey] Explicit platform credential (AGENTSAM_API_KEY). Local ops do not require it.
   * @param {string} [options.cwd]
   * @param {Record<string, string|undefined>} [options.env]
   * @param {boolean} [options.autoSeed=true]
   */
  constructor(options = {}) {
    this.apiKey = options.apiKey ?? options.env?.AGENTSAM_API_KEY ?? process.env.AGENTSAM_API_KEY ?? null;
    // ACP remains the durable run authority; never build a second run store.
    this.controlPlane = options.controlPlane || null;
    // A host-scoped capability adapter is opt-in; never borrow another app's authority.
    this.capabilityAdapter = options.capabilityAdapter || null;
    this.authorizeCapability = options.authorizeCapability || null;
    observedReceipts.set(this, new Map());
    this.cwd = options.cwd ?? process.cwd();
    this.env = options.env ?? process.env;
    if (options.os) {
      this.os = options.os;
    } else {
      // Bootstrap the compatibility catalog once, then give this client its
      // own operation map. Execution never falls back to the shared registry.
      if (options.autoSeed !== false) ensureOS();
      this.os = createSamOS({
        core: false,
        operations: options.autoSeed === false ? [] : listSamOperations(),
        capabilityAdapter: this.capabilityAdapter,
        authorizeHostCapability: this.authorizeCapability,
      });
    }

    this.system = Object.freeze({
      status: (options = {}) => {
        if (typeof this.os?.observeSystem !== 'function') {
          throw Object.assign(new Error('This SamOS instance does not expose system observation'), {
            code: 'sam_system_observation_unavailable',
          });
        }
        return this.os.observeSystem({ ...options, cwd: this.cwd, env: this.env });
      },
    });

    /** Domain projections → sam.invoke(canonicalId, …) */
    this.projects = Object.freeze({
      list: opts => this.invoke('project.list',{},opts),
      get: (id,opts) => this.invoke('project.get',{id},opts),
      create: (input,opts) => this.invoke('project.create',input,opts),
      edit: (input,opts) => this.invoke('project.edit',input,opts),
      delete: (input,opts) => this.invoke('project.delete',input,opts),
      restore: (input,opts) => this.invoke('project.restore',input,opts),
    });
    this.databases = Object.freeze({
      sqlite:Object.freeze({
        list: opts => this.invoke('agentsam_sqlite_list',{},opts),
        get: (name,opts) => this.invoke('agentsam_sqlite_get',{name},opts),
        create: (input,opts) => this.invoke('agentsam_sqlite_create',input,opts),
        edit: (input,opts) => this.invoke('agentsam_sqlite_edit',input,opts),
        delete: (input,opts) => this.invoke('agentsam_sqlite_delete',input,opts),
        restore: (input,opts) => this.invoke('agentsam_sqlite_restore',input,opts),
      }),
      d1:Object.freeze({
        list: opts => this.invoke('agentsam_cf_d1_list',{},opts),
        create: (input,opts) => this.invoke('agentsam_d1_create',input,opts),
      }),
    });
    this.repository = {
      inspect: (input = {}, opts) => this.invoke('repository.inspect', normalizeRootInput(input, this.cwd), opts),
    };
    this.brand = {
      scan: (input = {}, opts) => this.invoke('brand.scan', normalizeRootInput(input, this.cwd), opts),
    };
    this.security = {
      scan: (input = {}, opts) => this.invoke('security.scan', normalizeRootInput(input, this.cwd), opts),
    };
    this.terminal = {
      exec: (input = {}, opts) => this.invoke('terminal.exec', input, opts),
    };
    this.cad = {
      blender: {
        inspect: (input = {}, opts) => this.invoke('cad.blender.inspect', input, opts),
      },
    };
    this.codebaseindex = {
      ingest: (input = {}, opts) => this.invoke('codebaseindex.ingest', normalizeRootInput(input, this.cwd), opts),
    };
    this.decision = {
      evaluate: (input = {}, opts) => this.invoke('decision.evaluate', input, opts),
    };
    this.artifacts = {
      render: (input = {}, opts) => this.invoke('artifact.render', input, opts),
    };
    this.planning = {
      astar: (input = {}, opts) => this.invoke('planning.astar', input, opts),
      goap: (input = {}, opts) => this.invoke('planning.goap', input, opts),
    };
  }

  /**
   * Inspect account, machine and resource observations through the same
   * collector used by the CLI. Diagnostic evidence never grants authority.
   * Explicit credential roles are independent of operation-level permission.
   */
  async inspectContext(options = {}) {
    const { collectWhoami } = await import('../lib/whoami-capabilities.js');
    return collectWhoami({ ...options, cwd: options.cwd || this.cwd,
      env: options.env || this.env, token: options.token ?? this.apiKey ?? '' });
  }

  /**
   * Report what this host actually knows, not what the global manifest promises.
   * Authorization is actor/request-specific and must be rechecked at invocation.
   */
  async status(operationId) {
    const def = this.os?.get?.(operationId) || null;
    if (!def && this.capabilityAdapter) {
      const adapter=this.capabilityAdapter;
      let reported=null;
      try {
        if (adapter.canInvoke?.('capability.status') === true) {
          const row=await adapter.invoke('capability.status',{id:operationId});
          reported=row?.result||row;
          if (row?.ok === false || !reported?.readiness) {
            reported={readiness:'unverified',reason:'capability_status_probe_failed'};
          }
        }
      } catch {
        reported={readiness:'unverified',reason:'capability_status_probe_failed'};
      }
      const observed=observedReceipts.get(this).get(operationId)||null;
      const fresh=Boolean(observed && Date.now()-Date.parse(observed.completed_at)<60_000);
      let spec=null, bound=false;
      try {
        spec=adapter.describe(operationId);
        bound=Boolean(spec && adapter.canInvoke?.(operationId)===true);
      } catch {}
      const readOnly=!hostCapabilityRequiresAuthorization(spec);
      // Historical success cannot overrule a current explicit probe result.
      const readiness=reported?.readiness||(fresh?'available':'unverified');
      const available=bound && readiness==='available';
      return {
        schema:'sam.capability.readiness.v1',id:operationId,
        declared:Boolean(spec||reported?.id||reported?.capability_id),
        registered:Boolean(spec||reported?.id||reported?.capability_id),bound,
        authorized:null,authorization_state:'requires_execution_check',
        authorization_required:!readOnly,approval_state:'not_evaluated',
        available,
        verified:Boolean(observed),ready:available && readOnly && fresh,
        readiness:!bound?'unavailable':readiness,
        reason:!bound?'capability_handler_unavailable':reported?.reason||null,
        ...(reported?.next ? {next:reported.next} : {}),
        evidence_refs:observed?[observed.id]:[],last_verified_at:observed?.completed_at||null,
      };
    }
    if (!def) return {
      schema:'sam.capability.readiness.v1',id:operationId,declared:false,registered:false,bound:false,
      authorized:null,available:false,verified:false,ready:false,readiness:'unavailable',
      reason:'sam_operation_not_registered',
    };
    const needsRemote = def.execution.network === 'required' ||
      def.execution.model === 'required' || def.auth?.account === true ||
      def.execution.sideEffects === 'remote_read';
    const requiresAuthorization = operationRequiresAuthorization(def);
    const kernel = this.os?.status?.();
    const boundLanes = Array.isArray(kernel?.execution_lanes)
      ? def.execution.lanes.filter(lane => kernel.execution_lanes.includes(lane)) : null;
    const defaultBound = boundLanes === null ? null
      : boundLanes.includes(kernel.default_lane || 'local');
    const available = defaultBound === true && !needsRemote;
    const actual = observedReceipts.get(this).get(operationId) || null;
    return {
      schema:'sam.capability.readiness.v1',id:def.id,version:def.version,declared:true,registered:true,
      bound:boundLanes === null ? true : boundLanes.length > 0,
      declared_lanes:[...def.execution.lanes],bound_lanes:boundLanes,
      authorized:null,authorization_state:'requires_execution_check',available,
      authorization_required:requiresAuthorization,approval_state:'not_evaluated',
      verified:Boolean(actual),ready:available && !requiresAuthorization,
      readiness:defaultBound === false?'unavailable':!available?'unverified':'available',
      reason:defaultBound === false?'sam_execution_lane_unavailable':
        !available?'dependency_not_probed':requiresAuthorization?'request_authorization_required':null,
      evidence_refs:actual?[actual.id]:[], last_verified_at:actual?.completed_at||null,
    };
  }

  /**
   * Evaluate real SAM choose/check/score machinery; does not grant permission.
   * Questions can be registered arrays or keyed typed descriptors.
   */
  async decide({ state = {}, questions, policy = {}, receipt = true, evaluators } = {}) {
    const qs = Array.isArray(questions) ? questions : Object.entries(questions || {}).map(([id,q]) =>
      (typeof q==='string'?{id,type:q}:{...q,id}));
    // Existing evaluator handles validated questions and raises explicit
    // no-evaluator errors rather than silently calling a language model.
    return evaluateSamDecisions({state,questions:qs,policy,receipt,evaluators});
  }

  /**
   * Create a durable ACP run. Only a configured host can schedule actual work.
   * Starting a run is not the same as completing its requested operations.
   */
  async run(request = {}) {
    if (!this.controlPlane || typeof this.controlPlane.start !== 'function' ||
        typeof this.controlPlane.getRun !== 'function') {
      const e=new Error('sam_acp_host_not_configured');e.code='sam_acp_host_not_configured';throw e;
    }
    if (!request || typeof request.goal !== 'string' || !request.goal.trim())
      throw new TypeError('sam_run_goal_required');
    const placement = request.runtime_requirements ?? request.runtimeRequirements;
    if (placement !== undefined && (!placement || typeof placement !== 'object' || Array.isArray(placement)))
      throw new TypeError('sam_runtime_requirements_invalid');
    const start = await this.controlPlane.start({
      objective:request.goal,source_client:'agentsam-sdk',surface:request.surface||'sdk',
      ...(placement !== undefined ? {runtime_requirements:placement} : {}),
      metadata:{requested_operations:Array.isArray(request.operations)?request.operations:[],
        requested_deliverables:request.deliverables||null,context:request.context||{}},
    });
    const run = start?.run || start;
    const runId=run?.id || run?.run_id;
    if (!runId) throw new Error('sam_acp_run_missing_id');
    const control=this.controlPlane;
    const handle = {
      id:runId, status:run.status, schema:'sam.run.handle.v1',
      get:()=>control.getRun(runId),
      events:(options={})=>control.events(runId,options),
      cancel:()=>control.cancel(runId),
      async wait({maxAttempts=EXECUTION_TIMEOUTS.runWaitAttempts,intervalMs=EXECUTION_TIMEOUTS.runWaitIntervalMs,signal}={}) {
        const terminal=new Set(['completed','failed','cancelled','timed_out','partial']);
        for(let attempt=0;attempt<maxAttempts;attempt++){
          if(signal?.aborted) throw Object.assign(new Error('sam_run_wait_cancelled'),{code:'sam_run_wait_cancelled'});
          const state=await control.getRun(runId);
          if(state && terminal.has(state.status)){
            const receipt=typeof control.receipt==='function'?await control.receipt(runId):null;
            return {id:runId,status:state.status,run:state,receipt,
              deliverables:[],note:'Only executor-persisted artifacts may be included; request alone never creates a report.'};
          }
          if(attempt+1<maxAttempts) await new Promise(resolve=>setTimeout(resolve,intervalMs));
        }
        throw Object.assign(new Error('sam_run_wait_timeout'),{code:'sam_run_wait_timeout'});
      },
    };
    return Object.freeze(handle);
  }

  /** Replay existing ACP run events, preserving their event sequence. */
  async events(runId, options={}) {
    if(!this.controlPlane || typeof this.controlPlane.events!=='function')
      throw Object.assign(new Error('sam_acp_host_not_configured'),{code:'sam_acp_host_not_configured'});
    return this.controlPlane.events(runId,options);
  }

  /**
   * Universal SAM execution doorway.
   * @param {string} operationId
   * @param {unknown} [input]
   * @param {object} [options]
   * @param {AbortSignal} [options.signal]
   * @param {Record<string, unknown>} [options.execution]
   * @returns {Promise<import('./types.js').SamResult>}
   */
  async invoke(operationId, input = {}, options = {}) {
    const def = this.os?.get?.(operationId) || null;
    let hostBound = false;
    try {
      hostBound = !def && this.capabilityAdapter?.canInvoke?.(operationId) === true;
    } catch {
      return buildSamResult({
        operation: operationId, ok: false, data: null, startedAt: new Date().toISOString(),
        error: { code: 'sam_host_binding_unavailable', message: 'Unable to resolve the host capability binding' },
        status: 'failed',
      });
    }
    if (typeof this.os?.execute !== 'function' ||
        (hostBound && typeof this.os?.executeHostCapability !== 'function')) {
      return buildSamResult({
        operation: operationId, ok: false, data: null,
        startedAt: new Date().toISOString(),
        error: {
          code: 'sam_os_executor_required',
          message: 'This SamOS instance does not expose the required kernel execution boundary',
        },
        status: 'failed',
      });
    }

    const hostAuthorization = this.authorizeCapability;
    const additionalAuthorization = options.authorizeCapability;
    const authorizers = [
      ['client', hostAuthorization], ['request', additionalAuthorization],
    ].filter(([, fn]) => typeof fn === 'function');
    const kernelOwnsHost = hostBound && this.os.hasHostBinding?.(operationId) === true;
    const outcome = kernelOwnsHost
      ? await this.os.execute(operationId, input, { ...options, cwd: this.cwd, env: this.env })
      : hostBound
      ? await this.os.executeHostCapability(this.capabilityAdapter, operationId, input, {
          ...options, cwd: this.cwd, env: this.env,
          hostAuthorizeCapability: hostAuthorization,
        })
      : await this.os.execute(operationId, input, {
          ...options, cwd: this.cwd, env: this.env,
          authorizeCapability: authorizers.length ? async context => {
            const authorization = await evaluateSamAuthorizers(authorizers, context, options.signal);
            return authorization.allowed ? true : authorization.denial;
          } : null,
        });
    if (outcome?.ok && outcome.receipt?.output_hash) {
      observedReceipts.get(this).set(def?.id || operationId, {
        id: outcome.receipt.id,
        completed_at: outcome.receipt.completed_at,
        hash: outcome.receipt.output_hash,
      });
    }
    return outcome;
  }

  /**
   * Inspect operation metadata without executing.
   * @param {string} operationId
   * @param {{ schema?: boolean }} [options]
   */
  async describe(operationId, options = {}) {
    const def = this.os?.get?.(operationId) || null;
    if (!def && this.capabilityAdapter?.canInvoke?.(operationId)) {
      try { return {ok:true,...this.capabilityAdapter.describe(operationId),id:operationId,
        owner:'injected-capability-adapter'}; }
      catch { return {ok:false,error:{code:'sam_host_contract_missing'}}; }
    }
    if (!def && this.os?.catalog) {
      const row = this.os.catalog().find(item => item.id === operationId);
      if (row && !row.handler_bound) return {
        ok: false, id: operationId, declared: true, executable: false,
        handler_bound: false, reason: 'handler_not_installed',
        sources: row.sources, implementation_owner: row.implementation_owner,
        contract: row.contract || null,
      };
    }
    if (!def) {
      return {
        ok: false,
        error: { code: 'sam_operation_not_found', message: `Unknown operation: ${operationId}` },
      };
    }
    const skillId = typeof def.skill === 'string' ? def.skill : def.skill?.id || null;
    const info = {
      ok: true,
      id: def.id,
      version: def.version,
      module: def.module,
      action: def.action,
      summary: def.summary,
      purpose: def.purpose || def.description,
      outcome: def.outcome || null,
      description: def.description,
      execution: { ...def.execution, lanes: [...def.execution.lanes] },
      auth: def.auth || {},
      risk: def.risk,
      accepts: def.accepts || [],
      phases: def.phases || [],
      artifacts: def.artifacts || [],
      capabilities: def.capabilities || [],
      skill: skillId,
      preview: def.preview || null,
      cli: def.cli || {},
      docs: def.docs || {},
      status: def.status || 'stable',
      input_schema: def.input_schema || null,
      output_schema: def.output_schema || null,
    };
    if (options.schema) {
      info.schemas_requested = true;
    }
    return info;
  }

  /**
   * Compact operation cards matching a query (substring / token match).
   * @param {{ query?: string, module?: string, model?: string, limit?: number }} [query]
   */
  async discover(query = {}) {
    const q = String(query.query || '').trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const limit = Number.isInteger(query.limit) ? query.limit : 20;
    // The kernel owns the union of registered and declared operations. Tool
    // discovery defaults to bound handlers; inventory may include unavailable
    // contracts without making them model-callable.
    let cards = this.os?.catalog
      ? this.os.catalog({includeUnbound: query.includeUnbound === true})
      : (this.os?.list?.() || []).map(toSamOperationCard);
    // Explicit custom OS integrations predating host binding keep their
    // compatibility projection. They cannot inject executable kernel handlers.
    const known = new Set(cards.map(x=>x.id));
    if (this.capabilityAdapter?.list && this.capabilityAdapter?.canInvoke) {
      for (const row of this.capabilityAdapter.list({status:null})) {
        if (known.has(row.id) || !this.capabilityAdapter.canInvoke(row.id)) continue;
        cards.push({
          id:row.id,module:row.domain||'host',
          action:row.id.split('.').at(-1),summary:row.description||row.id,
          model:row.model_required?'required':'never',
          risk:hostCapabilityRequiresAuthorization(row)?'write':'read_only',
          network:row.side_effects==='network-read'?'required':'optional',
          side_effects:row.side_effects||'unknown',lanes:[],
          status:row.status||'stable',handler_bound:true,binding_kind:'host',cli:[],
        });
        known.add(row.id);
      }
    }
    if (query.module) {
      cards = cards.filter((c) => c.module === query.module);
    }
    if (query.model) {
      cards = cards.filter((c) => c.model === query.model);
    }
    if (tokens.length) {
      cards = cards
        .map((card) => {
          const hay = `${card.id} ${card.summary} ${card.module} ${card.action}`.toLowerCase();
          const score = tokens.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
          return { card, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.card.id.localeCompare(b.card.id))
        .map((x) => x.card);
    }

    return {
      ok: true,
      count: Math.min(cards.length, limit),
      operations: cards.slice(0, limit),
    };
  }
}

/**
 * @param {unknown} input
 */
function normalizeRootInput(input, fallbackRoot = process.cwd()) {
  if (typeof input === 'string') {
    return { root: input };
  }
  if (input && typeof input === 'object') {
    const o = /** @type {Record<string, unknown>} */ (input);
    const root = resolveRoot(input, fallbackRoot);
    return { ...o, root, cwd: o.cwd ?? root };
  }
  return { root: fallbackRoot, cwd: fallbackRoot };
}

/** Convenience factory matching docs examples. */
export function createAgentSamClient(options) {
  return new AgentSamClient(options);
}
