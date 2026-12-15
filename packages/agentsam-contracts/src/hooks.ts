export const AGENT_HOOK_DEFINITION_SCHEMA = 'agentsam.hook-definition.v1' as const;
export const AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA = 'agentsam.hook-execution-receipt.v1' as const;

export const AGENT_HOOK_ACTION_TYPES = ['tool', 'workflow', 'event'] as const;
export type AgentHookActionType = typeof AGENT_HOOK_ACTION_TYPES[number];

export const AGENT_HOOK_FAILURE_MODES = ['open', 'closed', 'error'] as const;
export type AgentHookFailureMode = typeof AGENT_HOOK_FAILURE_MODES[number];

export interface AgentHookAction {
  actionId?: string;
  type: AgentHookActionType;
  target: string;
  input?: unknown;
  metadata?: Record<string, unknown>;
}

/** Portable, host-neutral declaration of an event-triggered hook. */
export interface AgentHookDefinition {
  schema: typeof AGENT_HOOK_DEFINITION_SCHEMA;
  hookKey: string;
  displayName?: string;
  description?: string;
  eventKeys: string[];
  enabled: boolean;
  priority?: number;
  timeoutMs?: number;
  failureMode?: AgentHookFailureMode;
  filter?: Record<string, unknown>;
  actions: AgentHookAction[];
  metadata?: Record<string, unknown>;
}

export const AGENT_HOOK_EXECUTION_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
export type AgentHookExecutionStatus = typeof AGENT_HOOK_EXECUTION_STATUSES[number];

/** Portable receipt for one durable hook invocation, not a callback-runtime receipt. */
export interface AgentHookExecutionReceipt {
  schema: typeof AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA;
  executionId: string;
  hookKey: string;
  eventId: string;
  status: AgentHookExecutionStatus;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  actionExecutionIds?: string[];
  error?: {
    code?: string;
    message?: string;
    failureClass?: string;
    retryable?: boolean;
  };
  metadata?: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Runtime guard shared by every host adapter before projecting a hook into a runtime. */
export function assertAgentHookDefinition(value: unknown): asserts value is AgentHookDefinition {
  if (!isRecord(value)) throw new TypeError('hook definition must be an object');
  if (value.schema !== AGENT_HOOK_DEFINITION_SCHEMA) throw new TypeError('hook definition schema is invalid');
  if (!nonEmptyString(value.hookKey)) throw new TypeError('hook definition hookKey is required');
  if (value.displayName !== undefined && !nonEmptyString(value.displayName)) throw new TypeError('hook definition displayName must be non-empty');
  if (value.description !== undefined && typeof value.description !== 'string') throw new TypeError('hook definition description must be a string');
  if (!Array.isArray(value.eventKeys) || value.eventKeys.length === 0 || !value.eventKeys.every(nonEmptyString)) {
    throw new TypeError('hook definition eventKeys must be a non-empty string array');
  }
  if (typeof value.enabled !== 'boolean') throw new TypeError('hook definition enabled must be boolean');
  if (value.priority !== undefined && (!Number.isInteger(value.priority) || Number(value.priority) < 0 || Number(value.priority) > 10000)) {
    throw new RangeError('hook definition priority is out of range');
  }
  if (value.timeoutMs !== undefined && (!Number.isInteger(value.timeoutMs) || Number(value.timeoutMs) < 1 || Number(value.timeoutMs) > 600000)) {
    throw new RangeError('hook definition timeoutMs is out of range');
  }
  if (value.failureMode !== undefined && !AGENT_HOOK_FAILURE_MODES.includes(value.failureMode as AgentHookFailureMode)) {
    throw new TypeError('hook definition failureMode is invalid');
  }
  if (value.filter !== undefined && !isRecord(value.filter)) throw new TypeError('hook definition filter must be an object');
  if (!Array.isArray(value.actions) || value.actions.length === 0) throw new TypeError('hook definition actions must be a non-empty array');
  for (const [index, action] of value.actions.entries()) {
    if (!isRecord(action)) throw new TypeError(`hook definition action ${index} must be an object`);
    if (!AGENT_HOOK_ACTION_TYPES.includes(action.type as AgentHookActionType)) throw new TypeError(`hook definition action ${index} type is invalid`);
    if (!nonEmptyString(action.target)) throw new TypeError(`hook definition action ${index} target is required`);
    if (action.actionId !== undefined && !nonEmptyString(action.actionId)) throw new TypeError(`hook definition action ${index} actionId must be non-empty`);
    if (action.metadata !== undefined && !isRecord(action.metadata)) throw new TypeError(`hook definition action ${index} metadata must be an object`);
  }
  if (value.metadata !== undefined && !isRecord(value.metadata)) throw new TypeError('hook definition metadata must be an object');
}

/** Runtime guard for durable receipts; host-specific fields stay in metadata. */
export function assertAgentHookExecutionReceipt(value: unknown): asserts value is AgentHookExecutionReceipt {
  if (!isRecord(value)) throw new TypeError('hook execution receipt must be an object');
  if (value.schema !== AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA) throw new TypeError('hook execution receipt schema is invalid');
  for (const field of ['executionId', 'hookKey', 'eventId'] as const) {
    if (!nonEmptyString(value[field])) throw new TypeError(`hook execution receipt ${field} is required`);
  }
  if (!AGENT_HOOK_EXECUTION_STATUSES.includes(value.status as AgentHookExecutionStatus)) {
    throw new TypeError('hook execution receipt status is invalid');
  }
  if (typeof value.startedAt !== 'number' || !Number.isFinite(value.startedAt) || value.startedAt < 0) {
    throw new TypeError('hook execution receipt startedAt must be a non-negative number');
  }
  for (const field of ['completedAt', 'durationMs'] as const) {
    if (value[field] !== undefined && (typeof value[field] !== 'number' || !Number.isFinite(value[field]) || Number(value[field]) < 0)) {
      throw new TypeError(`hook execution receipt ${field} must be a non-negative number`);
    }
  }
  if (value.actionExecutionIds !== undefined && (!Array.isArray(value.actionExecutionIds) || !value.actionExecutionIds.every(nonEmptyString))) {
    throw new TypeError('hook execution receipt actionExecutionIds must be a string array');
  }
  if (value.error !== undefined) {
    if (!isRecord(value.error)) throw new TypeError('hook execution receipt error must be an object');
    for (const field of ['code', 'message', 'failureClass'] as const) {
      if (value.error[field] !== undefined && typeof value.error[field] !== 'string') {
        throw new TypeError(`hook execution receipt error ${field} must be a string`);
      }
    }
    if (value.error.retryable !== undefined && typeof value.error.retryable !== 'boolean') {
      throw new TypeError('hook execution receipt error retryable must be boolean');
    }
  }
  if (value.metadata !== undefined && !isRecord(value.metadata)) throw new TypeError('hook execution receipt metadata must be an object');
}

export interface AgentHookExecutionReceiptProjectionOptions {
  executionId: string;
  hookKey: string;
  eventId: string;
  actionExecutionIds?: string[];
  metadata?: Record<string, unknown>;
}

/**
 * Project the hooks package's callback receipt into the durable contracts receipt.
 * Only keys and normalized error codes cross this boundary; output values and native
 * exception messages are deliberately excluded.
 */
export function projectAgentHookExecutionReceipt(
  callbackReceipt: unknown,
  options: AgentHookExecutionReceiptProjectionOptions,
): AgentHookExecutionReceipt {
  if (!isRecord(callbackReceipt) || callbackReceipt.schema !== 'agentsam.hook.receipt.v1') {
    throw new TypeError('hook_runtime_receipt_schema_invalid');
  }
  if (callbackReceipt.status !== 'completed' && callbackReceipt.status !== 'failed') {
    throw new TypeError('hook_runtime_receipt_status_invalid');
  }
  const startedAt = Number(callbackReceipt.started_at);
  const completedAt = Number(callbackReceipt.completed_at);
  const durationMs = Number(callbackReceipt.duration_ms);
  if (![startedAt, completedAt, durationMs].every(Number.isFinite) || startedAt < 0 || completedAt < startedAt || durationMs < 0) {
    throw new TypeError('hook_runtime_receipt_timing_invalid');
  }
  const runtimeError = isRecord(callbackReceipt.error) ? callbackReceipt.error : null;
  const error = runtimeError ? {
    ...(nonEmptyString(runtimeError.error_code) ? { code: runtimeError.error_code } : {}),
    ...(nonEmptyString(runtimeError.failure_class) ? { failureClass: runtimeError.failure_class } : {}),
    ...(typeof runtimeError.retryable === 'boolean' ? { retryable: runtimeError.retryable } : {}),
  } : undefined;
  const inputKeys = Array.isArray(callbackReceipt.input_keys)
    ? callbackReceipt.input_keys.filter(nonEmptyString).slice(0, 80)
    : [];
  const outputKeys = Array.isArray(callbackReceipt.output_keys)
    ? callbackReceipt.output_keys.filter(nonEmptyString).slice(0, 80)
    : [];
  const receipt: AgentHookExecutionReceipt = {
    schema: AGENT_HOOK_EXECUTION_RECEIPT_SCHEMA,
    executionId: options?.executionId,
    hookKey: options?.hookKey,
    eventId: options?.eventId,
    status: callbackReceipt.status,
    startedAt,
    completedAt,
    durationMs,
    ...(Array.isArray(options?.actionExecutionIds) ? { actionExecutionIds: options.actionExecutionIds } : {}),
    ...(error && Object.keys(error).length ? { error } : {}),
    metadata: {
      ...(isRecord(options?.metadata) ? options.metadata : {}),
      runtimeSchema: callbackReceipt.schema,
      hookId: nonEmptyString(callbackReceipt.hook_id) ? callbackReceipt.hook_id : null,
      runtimeEvent: nonEmptyString(callbackReceipt.hook) ? callbackReceipt.hook : null,
      inputKeys,
      outputKeys,
    },
  };
  assertAgentHookExecutionReceipt(receipt);
  return receipt;
}

/** Canonical lifecycle callback protocol shared by all hook runtimes. */
export const AGENT_HOOK_RUNTIME_PROTOCOL_SCHEMA = 'agentsam.hook.v1' as const;
export const AGENT_HOOK_RUNTIME_CONFIG_SCHEMA = 'agentsam.hooks.config.v1' as const;
export const AGENT_HOOK_RUNTIME_RECEIPT_SCHEMA = 'agentsam.hook.receipt.v1' as const;
export const AGENT_HOOK_RUNTIME_DISPATCH_SCHEMA = 'agentsam.hook.dispatch.v1' as const;

export const AGENT_HOOK_RUNTIME_EVENTS = Object.freeze([
  'session_start',
  'session_end',
  'user_prompt_submitted',
  'user_prompt_transformed',
  'pre_model_use',
  'post_model_use',
  'pre_tool_use',
  'post_tool_use',
  'post_tool_use_failure',
  'error_occurred',
  'agent_stop',
  'subagent_start',
  'subagent_stop',
  'platform_event',
] as const);
export type AgentHookRuntimeEvent = typeof AGENT_HOOK_RUNTIME_EVENTS[number];

export const AGENT_HOOK_RUNTIME_PERMISSION_DECISIONS = Object.freeze(['allow', 'deny', 'ask'] as const);
export type AgentHookRuntimePermissionDecision = typeof AGENT_HOOK_RUNTIME_PERMISSION_DECISIONS[number];
export const AGENT_HOOK_RUNTIME_ERROR_HANDLING_DECISIONS = Object.freeze(['retry', 'skip', 'abort'] as const);
export type AgentHookRuntimeErrorHandlingDecision = typeof AGENT_HOOK_RUNTIME_ERROR_HANDLING_DECISIONS[number];
export const AGENT_HOOK_RUNTIME_STOP_DECISIONS = Object.freeze(['allow', 'block'] as const);
export type AgentHookRuntimeStopDecision = typeof AGENT_HOOK_RUNTIME_STOP_DECISIONS[number];
export const AGENT_HOOK_RUNTIME_FAILURE_MODES = Object.freeze(['open', 'closed', 'error'] as const);
export type AgentHookRuntimeFailureMode = typeof AGENT_HOOK_RUNTIME_FAILURE_MODES[number];

export interface AgentHookRuntimeInvocation {
  session_id?: string;
  run_id?: string;
  turn_id?: string;
  message_id?: string;
  agent_id?: string;
  parent_agent_id?: string;
  source?: string;
  metadata?: Record<string, unknown>;
}

export interface AgentHookRuntimeEnvelope<TInput extends Record<string, unknown> = Record<string, unknown>> {
  schema: typeof AGENT_HOOK_RUNTIME_PROTOCOL_SCHEMA;
  hook: AgentHookRuntimeEvent;
  timestamp: number;
  cwd: string;
  invocation: AgentHookRuntimeInvocation;
  input: Readonly<TInput>;
}

export interface AgentHookRuntimeOutput {
  permission_decision?: AgentHookRuntimePermissionDecision;
  permission_decision_reason?: string;
  modified_args?: Record<string, unknown>;
  modified_request?: Record<string, unknown>;
  modified_result?: unknown;
  modified_prompt?: string;
  modified_transformed_prompt?: string;
  modified_config?: Record<string, unknown>;
  additional_context?: string;
  suppress_output?: boolean;
  error_handling?: AgentHookRuntimeErrorHandlingDecision;
  retry_count?: number;
  user_notification?: string;
  decision?: AgentHookRuntimeStopDecision;
  reason?: string;
  cleanup_actions?: string[];
  session_summary?: string;
  metadata?: Record<string, unknown>;
}

export type AgentHookRuntimeHandler = (
  envelope: AgentHookRuntimeEnvelope,
) => AgentHookRuntimeOutput | null | undefined | Promise<AgentHookRuntimeOutput | null | undefined>;

export interface AgentHookRuntimeDefinition {
  id?: string;
  handler: AgentHookRuntimeHandler;
  matches?: (envelope: AgentHookRuntimeEnvelope) => boolean | Promise<boolean>;
  priority?: number;
  timeout_ms?: number;
  failure_mode?: AgentHookRuntimeFailureMode;
  enabled?: boolean;
  metadata?: Record<string, unknown>;
}

export interface AgentHookRuntimeError {
  error_code: string;
  reason: string;
  domain: string;
  failure_class: string;
  stage: string;
  feature: string;
  failure_behavior: 'fail_closed' | 'fail_open' | 'observe_only' | 'retry_bounded' | 'skip' | 'abort' | 'no_replay';
  retryable: boolean;
  side_effect_state: 'none' | 'not_started' | 'confirmed_not_applied' | 'confirmed_applied' | 'partially_applied' | 'unknown';
  adapter: string | null;
  protocol: string | null;
  transport: string | null;
  fingerprint: string;
  message: string;
}

export interface AgentHookRuntimeNativeEvidence {
  code: string | null;
  exception_type: string | null;
  message: string;
}

export interface AgentHookRuntimeReceipt {
  schema: typeof AGENT_HOOK_RUNTIME_RECEIPT_SCHEMA;
  hook_id: string;
  hook: AgentHookRuntimeEvent;
  invocation?: Readonly<AgentHookRuntimeInvocation>;
  status: 'completed' | 'failed';
  started_at: number;
  completed_at: number;
  duration_ms: number;
  input_keys: readonly string[];
  output_keys: readonly string[];
  error?: AgentHookRuntimeError;
  native_evidence?: AgentHookRuntimeNativeEvidence;
}

export interface AgentHookRuntimeDispatchResult {
  schema: typeof AGENT_HOOK_RUNTIME_DISPATCH_SCHEMA;
  hook: AgentHookRuntimeEvent;
  input: Readonly<Record<string, unknown>>;
  output: Readonly<AgentHookRuntimeOutput>;
  receipts: readonly AgentHookRuntimeReceipt[];
  errors: readonly (AgentHookRuntimeError & {
    hook_id: string;
    hook: AgentHookRuntimeEvent;
    native_evidence?: AgentHookRuntimeNativeEvidence;
  })[];
}

export interface AgentHookRuntimePort {
  register(event: AgentHookRuntimeEvent | string, definition: AgentHookRuntimeDefinition | AgentHookRuntimeHandler): this;
  unregister(event: AgentHookRuntimeEvent | string, id: string): boolean;
  list(event?: AgentHookRuntimeEvent | string): readonly Omit<AgentHookRuntimeDefinition, 'handler' | 'matches'>[];
  dispatch(
    event: AgentHookRuntimeEvent | string,
    input?: Record<string, unknown>,
    invocation?: AgentHookRuntimeInvocation,
    options?: { cwd?: string },
  ): Promise<AgentHookRuntimeDispatchResult>;
}
