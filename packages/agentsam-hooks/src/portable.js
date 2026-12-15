import {
  assertAgentHookDefinition,
  projectAgentHookExecutionReceipt,
} from '@inneranimalmedia/agentsam-contracts/hooks';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clean = value => value == null ? '' : String(value).trim();

function matchesValue(expected, actual) {
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.length === actual.length
      && expected.every((value, index) => matchesValue(value, actual[index]));
  }
  if (isRecord(expected)) {
    if (!isRecord(actual)) return false;
    return Object.entries(expected).every(([key, value]) =>
      Object.prototype.hasOwnProperty.call(actual, key) && matchesValue(value, actual[key]));
  }
  return Object.is(expected, actual);
}

/**
 * Register a portable AgentHookDefinition with the callback lifecycle runtime.
 * The callback runtime remains responsible for ordering, timeout and failure
 * handling; the host-supplied handler remains responsible for executing actions.
 */
export function registerAgentHookDefinition(runtime, definition, handler, options = {}) {
  assertAgentHookDefinition(definition);
  if (!runtime || typeof runtime.register !== 'function') throw new TypeError('hook_runtime_register_required');
  if (typeof handler !== 'function') throw new TypeError('hook_definition_handler_required');

  const runtimeEvent = clean(options.runtimeEvent) || definition.eventKeys[0];
  const id = clean(options.id) || definition.hookKey;
  runtime.register(runtimeEvent, {
    id,
    enabled: definition.enabled,
    priority: definition.priority ?? 100,
    timeout_ms: definition.timeoutMs ?? 15000,
    failure_mode: definition.failureMode ?? 'open',
    metadata: {
      contract_schema: definition.schema,
      hook_key: definition.hookKey,
      event_keys: [...definition.eventKeys],
      ...(isRecord(definition.metadata) ? definition.metadata : {}),
    },
    matches: async envelope => {
      const input = envelope?.input ?? {};
      const candidates = [clean(input.eventType), clean(input.trigger)].filter(Boolean);
      if (!candidates.length) candidates.push(runtimeEvent);
      const eventMatches = definition.eventKeys.includes('*')
        || definition.eventKeys.some(key => candidates.includes(key));
      if (!eventMatches) return false;
      if (definition.filter && !matchesValue(definition.filter, input)) return false;
      if (typeof options.matches === 'function' && !await options.matches(envelope)) return false;
      return true;
    },
    handler: envelope => {
      const input = envelope?.input ?? {};
      const candidates = [clean(input.eventType), clean(input.trigger)].filter(Boolean);
      const matchedEventKey = definition.eventKeys.find(key => key === '*' || candidates.includes(key))
        || candidates[0] || runtimeEvent;
      return handler({ definition, eventKey: matchedEventKey, envelope });
    },
  });
  return runtime;
}

/** Project a callback-runtime receipt into the contracts package's durable receipt. */
export function toAgentHookExecutionReceipt(definition, callbackReceipt, options = {}) {
  assertAgentHookDefinition(definition);
  return projectAgentHookExecutionReceipt(callbackReceipt, {
    executionId: options.executionId,
    hookKey: definition.hookKey,
    eventId: options.eventId,
    actionExecutionIds: options.actionExecutionIds,
    metadata: options.metadata,
  });
}
