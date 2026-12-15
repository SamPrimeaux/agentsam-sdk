import { createHookRuntime, registerAgentHookDefinition, toAgentHookExecutionReceipt } from '@inneranimalmedia/agentsam-hooks';
import { AGENT_HOOK_DEFINITION_SCHEMA } from '@inneranimalmedia/agentsam-contracts/hooks';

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

function legacyExecutionStatus(receipt) {
  if (receipt.status === 'completed') return 'success';
  if (receipt.error?.failure_class === 'timeout' || ['DEADLINE_EXCEEDED','HOOK_TIMEOUT'].includes(receipt.error?.error_code)) return 'timeout';
  return 'fail';
}

function portableDefinition(row) {
  const metadata = parse(row.metadata);
  const config = parse(row.handler_config);
  const handlerType = clean(row.handler_type || 'log_only');
  const workflowId = clean(row.workflow_id);
  const configuredEvent = clean(row.event_type);
  const eventKeys = [configuredEvent || '*'];
  const actionType = handlerType === 'workflow' ? 'workflow' : handlerType === 'log_only' ? 'event' : 'tool';
  const actionTarget = actionType === 'workflow' ? workflowId || 'workflow'
    : actionType === 'tool' ? clean(config.tool_key || config.toolKey) || handlerType
    : handlerType;
  const timeout = Number(config.timeout_ms);
  const failureMode = ['open', 'closed', 'error'].includes(config.failure_mode) ? config.failure_mode : 'open';
  return {
    schema: AGENT_HOOK_DEFINITION_SCHEMA,
    hookKey: clean(row.hook_key) || String(row.id),
    displayName: clean(metadata.name || row.hook_key) || String(row.id),
    ...(clean(metadata.description) ? { description: clean(metadata.description) } : {}),
    eventKeys,
    enabled: Number(row.is_active) === 1,
    priority: Math.max(0, Math.min(10_000, Number(row.priority) || 100)),
    timeoutMs: Number.isInteger(timeout) ? Math.max(1_000, Math.min(60_000, timeout)) : 15_000,
    failureMode,
    ...(object(config.filter) ? { filter: config.filter } : {}),
    actions: [{
      actionId: `${row.id}:primary`,
      type: actionType,
      target: actionTarget,
      input: config,
      metadata: { workflowId: workflowId || null, handlerType, provider: clean(row.provider) },
    }],
    metadata: {
      provider: clean(row.provider),
      handlerType,
      workflowId: workflowId || null,
    },
  };
}

/**
 * Dispatches one account-scoped host event through the portable AgentSam hook
 * runtime. account_id is the ownership boundary. user_id is creator/audit
 * metadata only and is never used to authorize or select hooks.
 */
export async function dispatchStudioHookEvent(env, event, adapters = {}) {
  const db = env?.DB;
  const accountId = clean(event?.accountId || event?.account_id);
  const actorId = clean(event?.actorId || event?.userId || event?.actorUserId);
  const trigger = clean(event?.trigger);
  const eventType = clean(event?.eventType);
  const eventId = clean(event?.eventId);
  if (!db?.prepare || !accountId || !trigger || !eventType || !eventId) {
    return { ok: false, dispatched: 0, receipts: [], errors: ['hook_event_context_invalid'] };
  }

  const rows = await db.prepare(`SELECT id,account_id,user_id,provider,trigger,event_type,
      hook_key,handler_type,handler_config,metadata,priority,workflow_id,is_active
    FROM agentsam_hook
    WHERE is_active=1 AND account_id=?
      AND COALESCE(handler_type,'')!='web_push'
      AND (CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata,'$.archived'),0) ELSE 0 END)=0
    ORDER BY priority ASC,hook_key COLLATE NOCASE ASC`).bind(accountId).all();
  const definitions = rows.results || [];
  if (!definitions.length) return { ok: true, dispatched: 0, receipts: [], errors: [] };

  const byId = new Map(definitions.map(row => [String(row.id), row]));
  const definitionsById = new Map();
  const handlerResults = new Map();
  const persistenceErrors = [];
  const portableReceipts = [];
  const runtime = createHookRuntime({
    onReceipt: async callbackReceipt => {
      const row = byId.get(String(callbackReceipt.hook_id));
      const definition = definitionsById.get(String(callbackReceipt.hook_id));
      if (!row || !definition) return;
      const handlerResult = handlerResults.get(String(callbackReceipt.hook_id)) || {};
      const payload = object(event.payload) ? event.payload : {};
      const invocation = object(callbackReceipt.invocation) ? callbackReceipt.invocation : {};
      const eventMetadata = object(event.metadata) ? event.metadata : {};
      const workflowRunId = clean(handlerResult.workflowRunId || event.workflowRunId) || null;
      const workflowId = clean(handlerResult.workflowId || event.workflowId) || null;
      const id = `hexec_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
      const portableReceipt = toAgentHookExecutionReceipt(definition, callbackReceipt, {
        executionId: id,
        eventId,
        actionExecutionIds: handlerResult.actionExecutionIds,
        metadata: {
          accountId,
          eventType,
          trigger,
          source: clean(event.source) || 'local-studio',
          traceId: clean(event.traceId) || null,
          requestId: clean(event.requestId) || null,
          workflowId,
          workflowRunId,
        },
      });
      portableReceipts.push(portableReceipt);

      const inputKeys = Array.isArray(portableReceipt.metadata?.inputKeys) ? portableReceipt.metadata.inputKeys : [];
      const outputKeys = Array.isArray(portableReceipt.metadata?.outputKeys) ? portableReceipt.metadata.outputKeys : [];
      const receiptMetadata = JSON.stringify(portableReceipt.metadata || {});
      const receiptJson = JSON.stringify(portableReceipt);
      const errorCode = portableReceipt.error?.code || null;
      const correlation = {
        accountId,
        eventId,
        eventType,
        trigger,
        source: clean(event.source) || 'local-studio',
        traceId: clean(event.traceId) || null,
        requestId: clean(event.requestId) || null,
        workflowId,
        workflowRunId,
      };
      const payloadJson = JSON.stringify({
        event_type: eventType,
        trigger,
        event_id: eventId,
        payload_keys: Object.keys(payload).slice(0, 80),
      });
      const insertReceipt = db.prepare(`INSERT INTO agentsam_hook_execution (
        id,account_id,hook_id,user_id,agent_id,session_id,workflow_run_id,
        capability_key,workflow_key,tool_key,handler_key,route_key,source,event_type,action,
        actor,target_type,target_id,payload_json,metadata_json,status,duration_ms,output,error,
        person_uuid,ran_at,created_at_unix,receipt_status,receipt_json,invocation_id,
        input_keys_json,output_keys_json,error_code,error_message,correlation_json,ran_at_unix
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),unixepoch(),?,?,?,?,?,?,?,?,?)`)
        .bind(
          id, accountId, row.id, row.user_id,
          clean(invocation.agent_id) || null, clean(invocation.session_id) || null, workflowRunId,
          clean(eventMetadata.capability_key) || null, clean(eventMetadata.workflow_key) || null,
          clean(eventMetadata.tool_key) || null, clean(row.handler_type) || 'log_only',
          clean(eventMetadata.route_key) || null, clean(event.source) || 'local-studio', eventType,
          clean(row.handler_type) || 'log_only', clean(event.actor) || actorId || 'system',
          workflowId ? 'workflow' : null, workflowId,
          payloadJson, receiptMetadata, legacyExecutionStatus(callbackReceipt), Number(callbackReceipt.duration_ms) || 0,
          JSON.stringify({ output_keys: outputKeys.slice(0, 40) }), errorCode,
          clean(event.personUuid) || null,
          portableReceipt.status, receiptJson, eventId,
          JSON.stringify(inputKeys.slice(0, 80)), JSON.stringify(outputKeys.slice(0, 80)),
          errorCode, null, JSON.stringify(correlation), Math.floor(Number(portableReceipt.completedAt || Date.now()) / 1000),
        );
      const updateHook = db.prepare(`UPDATE agentsam_hook SET run_count=COALESCE(run_count,0)+1,
        last_run_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND account_id=?`)
        .bind(row.id, accountId);
      try {
        if (typeof db.batch === 'function') await db.batch([insertReceipt, updateHook]);
        else { await insertReceipt.run(); await updateHook.run(); }
      } catch (cause) {
        persistenceErrors.push({ hook_id: String(row.id), error: 'hook_receipt_persistence_failed' });
        throw cause;
      } finally {
        handlerResults.delete(String(callbackReceipt.hook_id));
      }
    },
  });

  for (const row of definitions) {
    const definition = portableDefinition(row);
    definitionsById.set(String(row.id), definition);
    registerAgentHookDefinition(runtime, definition, async ({ envelope }) => {
      const actionResults = [];
      for (const action of definition.actions) {
        const actionHandlerType = clean(action.metadata?.handlerType || definition.metadata?.handlerType || row.handler_type);
        const adapter = adapters[actionHandlerType];
        if (typeof adapter !== 'function') throw new Error(`hook_handler_unavailable:${actionHandlerType}`);
        actionResults.push(await adapter({
          hook: {
            id: String(row.id), hookKey: definition.hookKey, accountId,
            provider: clean(row.provider), trigger: clean(row.trigger),
            eventType: clean(row.event_type), handlerType: actionHandlerType,
            handlerConfig: action.input, metadata: parse(row.metadata),
            workflowId: clean(action.metadata?.workflowId || row.workflow_id) || null, priority: definition.priority,
          },
          action,
          eventType, trigger, payload: envelope.input.payload || {}, eventId,
          invocation: envelope.invocation, metadata: envelope.input.metadata || {},
          accountId, actorId,
        }));
      }
      const merged = actionResults.reduce((value, item) => object(item) ? Object.assign(value, item) : value, {});
      const resultMetadata = actionResults.reduce((value, item) => object(item?.metadata) ? Object.assign(value, item.metadata) : value, {});
      const actionExecutionIds = actionResults.flatMap(item => {
        const meta = object(item?.metadata) ? item.metadata : {};
        if (Array.isArray(meta.action_execution_ids)) return meta.action_execution_ids.map(clean).filter(Boolean);
        const id = clean(meta.action_execution_id || meta.execution_id);
        return id ? [id] : [];
      });
      handlerResults.set(String(row.id), {
        workflowRunId: clean(resultMetadata.workflow_run_id) || null,
        workflowId: clean(resultMetadata.workflow_id) || null,
        actionExecutionIds,
      });
      return { ...merged, metadata: { ...resultMetadata, action_execution_ids: actionExecutionIds } };
    }, {
      runtimeEvent: RUNTIME_EVENT,
      id: String(row.id),
      matches: envelope => clean(row.event_type) === '*' || clean(row.event_type) === eventType ||
        !clean(row.event_type) && clean(row.trigger) === trigger,
    });
  }

  const result = await runtime.dispatch(RUNTIME_EVENT, {
    eventType, trigger, eventId,
    payload: object(event.payload) ? event.payload : {},
    metadata: object(event.metadata) ? event.metadata : {},
    workflowRunId: clean(event.workflowRunId) || null,
    workflowId: clean(event.workflowId) || null,
  }, {
    source: clean(event.source) || 'local-studio',
    ...(event.sessionId ? { session_id: String(event.sessionId) } : {}),
    ...(event.agentId ? { agent_id: String(event.agentId) } : {}),
    metadata: { event_type: eventType, trigger, account_id: accountId, actor_id: actorId || null },
  });
  const runtimeErrors = result.errors.map(error => ({
    hook_id: String(error.hook_id),
    error_code: safeError(error),
    failure_class: clean(error.failure_class || error.error?.failure_class) || 'hook',
    retryable: error.retryable === true || error.error?.retryable === true,
  }));
  const errors = [...runtimeErrors, ...persistenceErrors];
  return { ok: errors.length === 0, dispatched: portableReceipts.length, receipts: portableReceipts, errors };
}
