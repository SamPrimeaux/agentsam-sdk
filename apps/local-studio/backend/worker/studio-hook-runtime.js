import { createHookRuntime, matchesHookInput } from '@inneranimalmedia/agentsam-hooks';
import {
  AGENT_HOOK_DEFINITION_SCHEMA,
  assertAgentHookDefinition,
  projectAgentHookExecutionReceipt,
} from '@inneranimalmedia/agentsam-contracts/hooks';

/** @typedef {import('@inneranimalmedia/agentsam-contracts').AgentOrchestrationEvent} AgentOrchestrationEvent */
/** @typedef {import('@inneranimalmedia/agentsam-contracts').AgentHookDefinition} AgentHookDefinition */
/** @typedef {import('@inneranimalmedia/agentsam-contracts').AgentHookExecutionReceipt} AgentHookExecutionReceipt */

const RUNTIME_EVENT = 'platform_event';
const clean = value => value == null ? '' : String(value).trim();
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const parse = (value, fallback = {}) => {
  try { const result = JSON.parse(value); return object(result) ? result : fallback; }
  catch { return fallback; }
};
const safeError = value => {
  const code = clean(value?.error_code || value?.code);
  return /^[A-Za-z][A-Za-z0-9_.:-]{2,100}$/.test(code) ? code : 'HOOK_EXECUTION_FAILED';
};

function executionStatus(receipt) {
  if (receipt.status === 'completed') return 'success';
  if (receipt.error?.failure_class === 'timeout' || receipt.error?.error_code === 'DEADLINE_EXCEEDED') return 'timeout';
  return 'fail';
}

function hookDefinition(row, accountId, eventType) {
  const handlerType = clean(row.handler_type || 'log_only');
  const workflowId = clean(row.workflow_id) || null;
  /** @type {AgentHookDefinition} */
  const definition = {
    schema: AGENT_HOOK_DEFINITION_SCHEMA,
    hookKey: clean(row.hook_key) || String(row.id),
    displayName: clean(parse(row.metadata_json).name || row.hook_key || row.id),
    description: clean(row.description || parse(row.metadata_json).description) || undefined,
    eventKeys: [eventType],
    enabled: Number(row.is_active) === 1,
    priority: Math.max(0, Math.min(10000, Number(row.priority) || 100)),
    timeoutMs: Math.min(60_000, Math.max(1_000, Number(row.timeout_ms || parse(row.handler_config_json).timeout_ms) || 15_000)),
    failureMode: ['open', 'closed', 'error'].includes(clean(row.failure_mode)) ? clean(row.failure_mode) : 'open',
    filter: parse(row.match_json),
    actions: [{
      type: handlerType === 'workflow' && workflowId ? 'workflow' : 'event',
      target: workflowId || handlerType,
    }],
    metadata: {
      accountId,
      provider: clean(row.provider),
      handlerType,
      workflowId,
    },
  };
  assertAgentHookDefinition(definition);
  return definition;
}

/**
 * Dispatch one authenticated account-owned orchestration event through the
 * portable lifecycle runtime. The host maps accountId to storage ownership,
 * resolves the initiating user separately for membership checks, and adapts
 * the portable receipt into the established D1 evidence table.
 *
 * @param {unknown} env
 * @param {AgentOrchestrationEvent & { metadata?: Record<string, unknown> }} event
 */
export async function dispatchStudioHookEvent(env, event, adapters = {}) {
  const db = env?.DB;
  const accountId = clean(event?.accountId);
  const eventType = clean(event?.eventKey);
  const metadata = object(event?.metadata) ? event.metadata : {};
  const trigger = clean(metadata.trigger);
  const actorUserId = clean(metadata.actorUserId);
  const eventId = clean(event?.id);
  const sourceKind = clean(event?.source?.kind);
  const occurredAt = Number(event?.occurredAt);
  if (!db?.prepare || !accountId || !eventType || !eventId || !trigger ||
      !['webhook','tool','workflow','provider','system','user'].includes(sourceKind) ||
      !Number.isFinite(occurredAt) || occurredAt < 0) {
    return { ok: false, dispatched: 0, receipts: [], errors: ['hook_event_context_invalid'] };
  }

  const rows = await db.prepare(`SELECT id,account_id,user_id,scope_type,scope_ref,provider,trigger,event_type,
      hook_key,handler_type,handler_config_json,metadata_json,match_json,failure_mode,timeout_ms,
      priority,workflow_id,description,is_active
    FROM agentsam_hook
    WHERE account_id=? AND scope_type='account' AND is_active=1
      AND (trigger=? OR event_type=? OR event_type='*')
      AND COALESCE(handler_type,'')!='web_push'
      AND (CASE WHEN json_valid(metadata_json) THEN COALESCE(json_extract(metadata_json,'$.archived'),0) ELSE 0 END)=0
    ORDER BY priority ASC,hook_key COLLATE NOCASE ASC`).bind(accountId, trigger, eventType).all();
  const definitions = rows.results || [];
  if (!definitions.length) return { ok: true, dispatched: 0, receipts: [], errors: [] };

  const byId = new Map(definitions.map(row => [String(row.id), row]));
  const handlerResults = new Map();
  const persistenceErrors = [];
  const runtime = createHookRuntime({
    onReceipt: async receipt => {
      const row = byId.get(String(receipt.hook_id));
      if (!row) return;
      const outputKeys = Array.isArray(receipt.output_keys) ? receipt.output_keys : [];
      const inputKeys = Array.isArray(receipt.input_keys) ? receipt.input_keys : [];
      const handlerResult = handlerResults.get(String(receipt.hook_id)) || {};
      const payload = object(event.payload) ? event.payload : {};
      const invocation = object(receipt.invocation) ? receipt.invocation : {};
      const workflowRunId = clean(handlerResult.workflowRunId || metadata.workflowRunId) || null;
      const workflowId = clean(handlerResult.workflowId || row.workflow_id) || null;
      const executionId = `hexec_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
      const errorCode = receipt.error ? safeError(receipt.error) : null;
      /** @type {AgentHookExecutionReceipt} */
      const portableReceipt = projectAgentHookExecutionReceipt(receipt, {
        executionId,
        hookKey: clean(row.hook_key) || String(row.id),
        eventId,
        actionExecutionIds: workflowRunId ? [workflowRunId] : [],
        metadata: {
          accountId,
          eventKey: eventType,
          sourceKind,
          workflowId,
          workflowRunId,
        },
      });
      const payloadJson = JSON.stringify({
        event_key: eventType,
        trigger,
        event_id: clean(event.id) || null,
        payload_keys: Object.keys(payload).slice(0, 80),
      });
      const receiptMetadata = JSON.stringify({
        runtime: 'agentsam-hooks',
        schema: portableReceipt.schema,
        source: clean(event.source?.kind) || 'system',
        source_ref: clean(event.source?.ref) || null,
        correlation_id: clean(event.correlationId) || null,
        causation_id: clean(event.causationId) || null,
        output_keys: outputKeys.slice(0, 40),
        workflow_id: workflowId,
      });
      const correlationJson = JSON.stringify({
        account_id: accountId,
        event_id: clean(event.id) || null,
        event_key: eventType,
        trigger,
        correlation_id: clean(event.correlationId) || null,
        causation_id: clean(event.causationId) || null,
        workflow_id: workflowId,
        workflow_run_id: workflowRunId,
        execution_step_id: clean(metadata.executionStepId) || null,
        actor_user_id: actorUserId || null,
        trace_id: clean(metadata.traceId) || null,
        request_id: clean(metadata.requestId) || null,
        hook_depth: Math.max(0, Number(metadata.hookDepth) || 0),
      });
      const insertReceipt = db.prepare(`INSERT INTO agentsam_hook_execution (
        id,account_id,hook_id,user_id,agent_id,session_id,workflow_run_id,execution_step_id,
        capability_key,workflow_key,tool_key,handler_key,route_key,source,event_type,action,
        actor,target_type,target_id,payload_json,metadata_json,status,receipt_status,duration_ms,output,error,
        ran_at,created_at_unix,agent_run_id,conversation_id,source_kind,invocation_id,
        input_keys_json,output_keys_json,decision,reason,error_code,error_message,receipt_json,correlation_json
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),unixepoch(),?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(
          executionId, accountId, row.id, actorUserId || 'system',
          clean(invocation.agent_id) || null, clean(invocation.session_id) || null, workflowRunId,
          clean(metadata.executionStepId) || null,
          clean(metadata.capability_key) || null, clean(metadata.workflow_key) || null,
          clean(metadata.tool_key) || null, clean(row.handler_type) || 'log_only',
          clean(metadata.route_key) || null, clean(event.source?.kind) || 'system', eventType,
          clean(row.handler_type) || 'log_only', actorUserId || clean(event.source?.kind) || 'system',
          workflowId ? 'workflow' : null, workflowId,
          payloadJson, receiptMetadata, executionStatus(receipt), portableReceipt.status, Math.max(0, Number(receipt.duration_ms) || 0),
          JSON.stringify({ output_keys: outputKeys.slice(0, 40) }), errorCode,
          clean(metadata.agentRunId) || null, clean(metadata.conversationId) || null,
          clean(row.source_kind) || 'stored', eventId,
          JSON.stringify(inputKeys.slice(0, 80)), JSON.stringify(outputKeys.slice(0, 40)),
          ['allow','deny','ask'].includes(clean(receipt.permission_decision)) ? clean(receipt.permission_decision) : null,
          /^[A-Za-z0-9_.:-]{1,120}$/.test(clean(receipt.permission_decision_reason)) ? clean(receipt.permission_decision_reason) : null,
          errorCode, null, JSON.stringify(portableReceipt), correlationJson,
        );
      const updateHook = db.prepare(`UPDATE agentsam_hook SET run_count=COALESCE(run_count,0)+1,
        last_run_at=datetime('now'),updated_at=datetime('now'),updated_at_unix=unixepoch()
        WHERE id=? AND account_id=?`).bind(row.id, accountId);
      try {
        if (typeof db.batch === 'function') await db.batch([insertReceipt, updateHook]);
        else { await insertReceipt.run(); await updateHook.run(); }
      } catch (cause) {
        persistenceErrors.push({ hook_id: String(row.id), error: 'hook_receipt_persistence_failed' });
        throw cause;
      } finally {
        handlerResults.delete(String(receipt.hook_id));
      }
    },
  });

  for (const row of definitions) {
    const handlerType = clean(row.handler_type || 'log_only');
    const adapter = adapters[handlerType];
    const definition = hookDefinition(row, accountId, eventType);
    runtime.register(RUNTIME_EVENT, {
      id: String(row.id),
      priority: Number(row.priority) || 100,
      timeout_ms: Math.min(60_000, Math.max(1_000, Number(row.timeout_ms || parse(row.handler_config_json).timeout_ms) || 15_000)),
      failure_mode: ['open', 'closed', 'error'].includes(clean(row.failure_mode)) ? clean(row.failure_mode) : 'open',
      metadata: { provider: clean(row.provider), handler_type: handlerType, account_id: accountId },
      matches: envelope => {
        const configuredEvent = clean(row.event_type);
        const eventMatches = configuredEvent === '*' || configuredEvent === eventType || !configuredEvent && clean(row.trigger) === trigger;
        return eventMatches && matchesHookInput(parse(row.match_json), envelope.input);
      },
      handler: async envelope => {
        if (typeof adapter !== 'function') throw new Error(`hook_handler_unavailable:${handlerType}`);
        const result = await adapter({
          hook: {
            id: String(row.id), hookKey: clean(row.hook_key), accountId,
            createdByUserId: clean(row.user_id) || null,
            provider: clean(row.provider), trigger: clean(row.trigger), eventType: clean(row.event_type),
            handlerType, handlerConfig: parse(row.handler_config_json), metadata: parse(row.metadata_json),
            workflowId: clean(row.workflow_id) || null, priority: Number(row.priority) || 100,
            definition,
          },
          accountId, eventType, trigger, payload: envelope.input.payload || {},
          eventId: clean(envelope.input.eventId) || null,
          invocation: envelope.invocation,
          metadata: envelope.input.metadata || {},
        });
        const resultMetadata = object(result?.metadata) ? result.metadata : {};
        handlerResults.set(String(row.id), {
          workflowRunId: clean(resultMetadata.workflow_run_id) || null,
          workflowId: clean(resultMetadata.workflow_id) || null,
        });
        return result;
      },
    });
  }

  const result = await runtime.dispatch(RUNTIME_EVENT, {
    eventType,
    trigger,
    eventId,
    payload: object(event.payload) ? event.payload : {},
    metadata,
    workflowRunId: clean(metadata.workflowRunId || event.correlationId) || null,
  }, {
    source: clean(event.source?.kind) || 'system',
    metadata: { account_id: accountId, actor_user_id: actorUserId, event_type: eventType, trigger },
  });
  const errors = [...result.errors, ...persistenceErrors];
  return { ok: errors.length === 0, dispatched: result.receipts.length, receipts: result.receipts, errors };
}
