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
export async function dispatchStudioHookEvent(env, event, adapters = {}, {exactEventOnly=false} = {}) {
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
  const definitions = (rows.results || []).filter(row => !exactEventOnly || (row.event_type === eventType && Object.hasOwn(adapters,row.handler_type || 'log_only') && typeof adapters[row.handler_type || 'log_only'] === 'function'));
  if (!definitions.length) return { ok: true, dispatched: 0, receipts: [], duplicates: [], errors: [] };

  const byId = new Map(definitions.map(row => [String(row.id), row]));
  const handlerResults = new Map();
  // A claim is committed before an adapter can run. Running/failed claims stay terminal
  // for this invocation key so uncertain side effects are never replayed automatically.
  const claimedExecutions = new Map();
  const duplicateInvocations = [];
  const persistenceErrors = [];
  const sourceRef = clean(event?.source?.ref) || null;
  const sourceWorkflowId = sourceKind === 'workflow' ? sourceRef : null;
  const sourceWorkflowRunId = clean(metadata.workflowRunId || (sourceKind === 'workflow' ? event?.correlationId : '')) || null;
  const defaultIdempotencyKey = clean(metadata.idempotencyKey) || eventId;
  const runtime = createHookRuntime({
    onReceipt: async receipt => {
      const hookId = String(receipt.hook_id);
      const row = byId.get(hookId);
      const claim = claimedExecutions.get(hookId);
      if (!row || !claim) return;
      try {
        const outputKeys = Array.isArray(receipt.output_keys) ? receipt.output_keys : [];
        const inputKeys = Array.isArray(receipt.input_keys) ? receipt.input_keys : [];
        const handlerResult = handlerResults.get(hookId) || {};
        const payload = object(event.payload) ? event.payload : {};
        const invocation = object(receipt.invocation) ? receipt.invocation : {};
        const actionWorkflowRunId = clean(handlerResult.workflowRunId) || null;
        const actionWorkflowId = clean(handlerResult.workflowId || row.workflow_id) || null;
        const workflowId = sourceWorkflowId || actionWorkflowId;
        const workflowRunId = actionWorkflowRunId || sourceWorkflowRunId;
        const errorCode = receipt.error ? safeError(receipt.error) : null;
        /** @type {AgentHookExecutionReceipt} */
        const portableReceipt = projectAgentHookExecutionReceipt(receipt, {
          executionId: claim.executionId,
          hookKey: clean(row.hook_key) || String(row.id),
          eventId,
          actionExecutionIds: actionWorkflowRunId ? [actionWorkflowRunId] : [],
          metadata: {
            accountId,
            eventKey: eventType,
            sourceKind,
            sourceRef,
            workflowId,
            workflowRunId: sourceWorkflowRunId,
            targetWorkflowId: actionWorkflowId,
            actionWorkflowRunId,
            idempotencyKey: claim.invocationId,
          },
        });
        const payloadJson = JSON.stringify({
          event_key: eventType,
          trigger,
          event_id: eventId,
          payload_keys: Object.keys(payload).slice(0, 80),
        });
        const receiptMetadata = JSON.stringify({
          runtime: 'agentsam-hooks',
          schema: portableReceipt.schema,
          source: sourceKind || 'system',
          source_ref: sourceRef,
          correlation_id: clean(event.correlationId) || null,
          causation_id: clean(event.causationId) || null,
          output_keys: outputKeys.slice(0, 40),
          workflow_id: workflowId,
          target_workflow_id: actionWorkflowId,
          workflow_run_id: sourceWorkflowRunId,
          action_workflow_run_id: actionWorkflowRunId,
          idempotency_key: claim.invocationId,
        });
        const correlationJson = JSON.stringify({
          account_id: accountId,
          event_id: eventId,
          event_key: eventType,
          trigger,
          correlation_id: clean(event.correlationId) || null,
          causation_id: clean(event.causationId) || null,
          source_ref: sourceRef,
          workflow_id: sourceWorkflowId,
          workflow_run_id: sourceWorkflowRunId,
          action_workflow_id: actionWorkflowId,
          action_workflow_run_id: actionWorkflowRunId,
          execution_step_id: clean(metadata.executionStepId) || null,
          actor_user_id: actorUserId || null,
          trace_id: clean(metadata.traceId) || null,
          request_id: clean(metadata.requestId) || null,
          idempotency_key: claim.invocationId,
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
            claim.executionId, accountId, row.id, actorUserId || 'system',
            clean(invocation.agent_id) || null, clean(invocation.session_id) || null, workflowRunId,
            clean(metadata.executionStepId) || null,
            clean(metadata.capability_key) || null, clean(metadata.workflow_key) || null,
            clean(metadata.tool_key) || null, clean(row.handler_type) || 'log_only',
            clean(metadata.route_key) || null, sourceKind || 'system', eventType,
            clean(row.handler_type) || 'log_only', actorUserId || sourceKind || 'system',
            actionWorkflowId ? 'workflow' : null, actionWorkflowId,
            payloadJson, receiptMetadata, executionStatus(receipt), portableReceipt.status, Math.max(0, Number(receipt.duration_ms) || 0),
            JSON.stringify({ output_keys: outputKeys.slice(0, 40) }), errorCode,
            clean(metadata.agentRunId) || null, clean(metadata.conversationId) || null,
            clean(row.source_kind) || 'stored', claim.invocationId,
            JSON.stringify(inputKeys.slice(0, 80)), JSON.stringify(outputKeys.slice(0, 40)),
            ['allow','deny','ask'].includes(clean(receipt.permission_decision)) ? clean(receipt.permission_decision) : null,
            /^[A-Za-z0-9_.:-]{1,120}$/.test(clean(receipt.permission_decision_reason)) ? clean(receipt.permission_decision_reason) : null,
            errorCode, null, JSON.stringify(portableReceipt), correlationJson,
          );
        const finalizeClaim = db.prepare(`UPDATE agentsam_hook_invocation_claims
          SET status=?,completed_at_unix=unixepoch(),metadata_json=?
          WHERE account_id=? AND hook_id=? AND invocation_id=? AND execution_id=? AND status='running'
            AND EXISTS (SELECT 1 FROM agentsam_hook_execution e
              WHERE e.id=? AND e.account_id=? AND e.hook_id=? AND e.invocation_id=?)`)
          .bind(portableReceipt.status, receiptMetadata, accountId, row.id, claim.invocationId, claim.executionId,
            claim.executionId, accountId, row.id, claim.invocationId);
        const updateHook = db.prepare(`UPDATE agentsam_hook SET run_count=COALESCE(run_count,0)+1,
          last_run_at=datetime('now'),updated_at=datetime('now'),updated_at_unix=unixepoch()
          WHERE id=? AND account_id=? AND EXISTS (
            SELECT 1 FROM agentsam_hook_execution e
            JOIN agentsam_hook_invocation_claims c
              ON c.account_id=e.account_id AND c.hook_id=e.hook_id AND c.invocation_id=e.invocation_id
            WHERE e.id=? AND e.account_id=? AND e.hook_id=? AND e.invocation_id=?
              AND c.execution_id=e.id AND c.status IN ('completed','failed'))`)
          .bind(row.id, accountId, claim.executionId, accountId, row.id, claim.invocationId);
        if (typeof db.batch === 'function') {
          const results = await db.batch([insertReceipt, finalizeClaim, updateHook]);
          const inserted = Number(results?.[0]?.meta?.changes);
          const finalized = Number(results?.[1]?.meta?.changes);
          if ((Number.isFinite(inserted) && inserted !== 1) || (Number.isFinite(finalized) && finalized !== 1)) {
            throw new Error('hook_receipt_finalize_conflict');
          }
        } else {
          const inserted = await insertReceipt.run();
          if (Number(inserted?.meta?.changes ?? inserted?.changes ?? 0) !== 1) throw new Error('hook_receipt_insert_conflict');
          const finalized = await finalizeClaim.run();
          if (Number(finalized?.meta?.changes ?? finalized?.changes ?? 0) !== 1) throw new Error('hook_invocation_finalize_conflict');
          await updateHook.run();
        }
      } catch (cause) {
        persistenceErrors.push({ hook_id: hookId, error: 'hook_receipt_persistence_failed' });
        throw cause;
      } finally {
        handlerResults.delete(hookId);
        claimedExecutions.delete(hookId);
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
      matches: async envelope => {
        const configuredEvent = clean(row.event_type);
        const eventMatches = configuredEvent === '*' || configuredEvent === eventType || !configuredEvent && clean(row.trigger) === trigger;
        if (!eventMatches || !matchesHookInput(parse(row.match_json), envelope.input)) return false;
        const invocationId = clean(envelope.input?.idempotencyKey) || defaultIdempotencyKey;
        const executionId = `hexec_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
        const targetWorkflowId = clean(row.workflow_id) || null;
        const workflowId = sourceWorkflowId || targetWorkflowId;
        const claimMetadata = JSON.stringify({
          sourceKind,
          sourceRef,
          workflowId,
          workflowRunId: sourceWorkflowRunId,
          targetWorkflowId,
          idempotencyKey: invocationId,
        });
        try {
          // The composite primary key makes this an atomic cross-request claim, not a read-then-write check.
          const claimResult = await db.prepare(`INSERT INTO agentsam_hook_invocation_claims (
            account_id,hook_id,invocation_id,execution_id,status,started_at_unix,metadata_json
          ) VALUES (?,?,?,?,'running',unixepoch(),?) ON CONFLICT DO NOTHING`)
            .bind(accountId, row.id, invocationId, executionId, claimMetadata).run();
          const changes = Number(claimResult?.meta?.changes ?? claimResult?.changes ?? 0);
          if (changes !== 1) {
            const existing = await db.prepare(`SELECT execution_id,status FROM agentsam_hook_invocation_claims
              WHERE account_id=? AND hook_id=? AND invocation_id=?`).bind(accountId, row.id, invocationId).first();
            duplicateInvocations.push({
              hook_id: String(row.id),
              invocation_id: invocationId,
              execution_id: clean(existing?.execution_id) || null,
              status: clean(existing?.status) || 'already_claimed',
            });
            return false;
          }
          claimedExecutions.set(String(row.id), { executionId, invocationId });
          return true;
        } catch (cause) {
          persistenceErrors.push({ hook_id: String(row.id), error: 'hook_invocation_claim_failed' });
          throw cause;
        }
      },
      handler: async envelope => {
        if (typeof adapter !== 'function') throw new Error(`hook_handler_unavailable:${handlerType}`);
        const claim = claimedExecutions.get(String(row.id));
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
          idempotencyKey: claim?.invocationId || defaultIdempotencyKey,
          executionId: claim?.executionId || null,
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
    idempotencyKey: defaultIdempotencyKey,
    payload: object(event.payload) ? event.payload : {},
    metadata,
    workflowRunId: clean(metadata.workflowRunId || event.correlationId) || null,
  }, {
    source: sourceKind || 'system',
    metadata: { account_id: accountId, actor_user_id: actorUserId, event_type: eventType, trigger },
  });
  const errors = [...result.errors, ...persistenceErrors];
  return { ok: errors.length === 0, dispatched: result.receipts.length, receipts: result.receipts, duplicates: duplicateInvocations, errors };
}
