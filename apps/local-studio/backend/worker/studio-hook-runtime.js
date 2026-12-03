import { createHookRuntime } from '@inneranimalmedia/agentsam-hooks';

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

/**
 * Dispatches one host event through the portable AgentSam hook runtime while
 * adapting receipts to the long-lived production D1 schema. Handler configs
 * are only passed to trusted server adapters and are never returned to clients.
 */
export async function dispatchStudioHookEvent(env, event, adapters = {}) {
  const db = env?.DB;
  const userId = clean(event?.userId);
  const trigger = clean(event?.trigger);
  const eventType = clean(event?.eventType);
  if (!db?.prepare || !userId || !trigger || !eventType) {
    return { ok: false, dispatched: 0, receipts: [], errors: ['hook_event_context_invalid'] };
  }

  const rows = await db.prepare(`SELECT id,user_id,tenant_id,workspace_id,provider,trigger,event_type,
      hook_key,handler_type,handler_config,metadata,priority,workflow_id
    FROM agentsam_hook
    WHERE is_active=1 AND user_id=?
      AND (trigger=? OR event_type=? OR event_type='*')
      AND COALESCE(handler_type,'')!='web_push'
      AND (CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata,'$.archived'),0) ELSE 0 END)=0
    ORDER BY priority ASC,hook_key COLLATE NOCASE ASC`).bind(userId, trigger, eventType).all();
  const definitions = rows.results || [];
  if (!definitions.length) return { ok: true, dispatched: 0, receipts: [], errors: [] };

  const byId = new Map(definitions.map(row => [String(row.id), row]));
  // The portable receipt intentionally contains output keys, never output values.
  // Capture only the workflow correlation fields needed by the host audit row.
  const handlerResults = new Map();
  const persistenceErrors = [];
  const runtime = createHookRuntime({
    onReceipt: async receipt => {
      const row = byId.get(String(receipt.hook_id));
      if (!row) return;
      const outputKeys = Array.isArray(receipt.output_keys) ? receipt.output_keys : [];
      const handlerResult = handlerResults.get(String(receipt.hook_id)) || {};
      const payload = object(event.payload) ? event.payload : {};
      const invocation = object(receipt.invocation) ? receipt.invocation : {};
      const eventMetadata = object(event.metadata) ? event.metadata : {};
      const payloadJson = JSON.stringify({
        event_type: eventType,
        trigger,
        event_id: clean(event.eventId) || null,
        payload_keys: Object.keys(payload).slice(0, 80),
      });
      const receiptMetadata = JSON.stringify({
        runtime: 'agentsam-hooks',
        schema: receipt.schema,
        source: clean(event.source) || 'local-studio',
        trace_id: clean(event.traceId) || null,
        request_id: clean(event.requestId) || null,
        output_keys: outputKeys.slice(0, 40),
        workflow_id: clean(handlerResult.workflowId) || null,
      });
      const error = receipt.error ? safeError(receipt.error) : null;
      const workflowRunId = clean(handlerResult.workflowRunId || event.workflowRunId) || null;
      const id = `hexec_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
      const insertReceipt = db.prepare(`INSERT INTO agentsam_hook_execution (
        id,tenant_id,workspace_id,hook_id,user_id,agent_id,session_id,workflow_run_id,
        capability_key,workflow_key,tool_key,handler_key,route_key,source,event_type,action,
        actor,target_type,target_id,payload_json,metadata_json,status,duration_ms,output,error,
        person_uuid,ran_at,created_at_unix
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),unixepoch())`)
        .bind(
          id, row.tenant_id || null, row.workspace_id || null, row.id, row.user_id,
          clean(invocation.agent_id) || null, clean(invocation.session_id) || null, workflowRunId,
          clean(eventMetadata.capability_key) || null, clean(eventMetadata.workflow_key) || null,
          clean(eventMetadata.tool_key) || null, clean(row.handler_type) || 'log_only',
          clean(eventMetadata.route_key) || null, clean(event.source) || 'local-studio', eventType,
          clean(row.handler_type) || 'log_only', clean(event.actor) || userId,
          handlerResult.workflowId ? 'workflow' : null, clean(handlerResult.workflowId) || null,
          payloadJson, receiptMetadata, executionStatus(receipt), Number(receipt.duration_ms) || 0,
          JSON.stringify({ output_keys: outputKeys.slice(0, 40) }), error,
          clean(event.personUuid) || null,
        );
      const updateHook = db.prepare(`UPDATE agentsam_hook SET run_count=COALESCE(run_count,0)+1,
        last_run_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND user_id=?`)
        .bind(row.id, row.user_id);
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
    runtime.register(RUNTIME_EVENT, {
      id: String(row.id),
      priority: Number(row.priority) || 100,
      timeout_ms: Math.min(60_000, Math.max(1_000, Number(parse(row.handler_config).timeout_ms) || 15_000)),
      failure_mode: 'open',
      metadata: { provider: clean(row.provider), handler_type: handlerType },
      matches: envelope => {
        const configuredEvent = clean(row.event_type);
        return configuredEvent === '*' || configuredEvent === eventType || !configuredEvent && clean(row.trigger) === trigger;
      },
      handler: async envelope => {
        if (typeof adapter !== 'function') throw new Error(`hook_handler_unavailable:${handlerType}`);
        const result = await adapter({
          hook: {
            id: String(row.id), hookKey: clean(row.hook_key), userId: String(row.user_id),
            provider: clean(row.provider), trigger: clean(row.trigger), eventType: clean(row.event_type),
            handlerType, handlerConfig: parse(row.handler_config), metadata: parse(row.metadata),
            workflowId: clean(row.workflow_id) || null, priority: Number(row.priority) || 100,
          },
          eventType, trigger, payload: envelope.input.payload || {},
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
    eventType, trigger, eventId: clean(event.eventId) || null,
    payload: object(event.payload) ? event.payload : {},
    metadata: object(event.metadata) ? event.metadata : {},
    workflowRunId: clean(event.workflowRunId) || null,
  }, {
    source: clean(event.source) || 'local-studio',
    ...(event.sessionId ? { session_id: String(event.sessionId) } : {}),
    ...(event.agentId ? { agent_id: String(event.agentId) } : {}),
    metadata: { event_type: eventType, trigger, user_id: userId },
  });
  const errors = [...result.errors, ...persistenceErrors];
  return { ok: errors.length === 0, dispatched: result.receipts.length, receipts: result.receipts, errors };
}
