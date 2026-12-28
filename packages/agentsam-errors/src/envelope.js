import {
  DEFAULT_HTTP_STATUS,
  ERROR_CODE,
  ERROR_DOMAIN,
  ERROR_FAILURE_BEHAVIOR,
  ERROR_FAILURE_CLASS,
  ERROR_REASON_POLICY,
  ERROR_RESOLUTION_OWNER,
  ERROR_SCHEMA_VERSION,
  ERROR_SEVERITY,
  ERROR_SIDE_EFFECT_STATE,
  ERROR_SOURCE_KIND,
  ERROR_STAGE,
  GRPC_STATUS,
  REMEDIATION_ACTION,
} from './vocabulary.js';
import { fingerprintError } from './fingerprint.js';
import { redactErrorValue, redactString, sanitizeNativeEvidence } from './redaction.js';

const REASON_PATTERN = /^[a-z][a-z0-9_]{0,127}$/;
const VALUES = object => new Set(Object.values(object));
const CODE_VALUES = VALUES(ERROR_CODE);
const SEVERITY_VALUES = VALUES(ERROR_SEVERITY);
const SOURCE_VALUES = VALUES(ERROR_SOURCE_KIND);
const OWNER_VALUES = VALUES(ERROR_RESOLUTION_OWNER);
const DOMAIN_VALUES = VALUES(ERROR_DOMAIN);
const FAILURE_CLASS_VALUES = VALUES(ERROR_FAILURE_CLASS);
const STAGE_VALUES = VALUES(ERROR_STAGE);
const FAILURE_BEHAVIOR_VALUES = VALUES(ERROR_FAILURE_BEHAVIOR);
const SIDE_EFFECT_STATE_VALUES = VALUES(ERROR_SIDE_EFFECT_STATE);
const ACTION_VALUES = VALUES(REMEDIATION_ACTION);
const FEATURE_PATTERN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const STAGE_ALIASES = new Map([
  ['discovery', 'discover'], ['configuration', 'configure'], ['request', 'execute'], ['run', 'execute'],
  ['dispatch', 'execute'], ['adapter', 'execute'], ['spawn', 'start'], ['parse', 'transform'],
  ['render', 'transform'], ['compaction', 'transform'], ['persistence', 'persist'],
  ['persistence_read', 'load'], ['persistence_write', 'persist'], ['search', 'discover'],
  ['inventory', 'discover'], ['approve', 'authorize'],
]);
const GRPC_CODE_BY_NUMBER = new Map(Object.entries(GRPC_STATUS).map(([name, value]) => [value, ERROR_CODE[name]]));
const HTTP_OVERRIDES = new Map([
  [400, ERROR_CODE.INVALID_ARGUMENT], [401, ERROR_CODE.UNAUTHENTICATED], [403, ERROR_CODE.PERMISSION_DENIED],
  [404, ERROR_CODE.NOT_FOUND], [408, ERROR_CODE.DEADLINE_EXCEEDED], [409, ERROR_CODE.ABORTED],
  [412, ERROR_CODE.FAILED_PRECONDITION], [413, ERROR_CODE.RESOURCE_EXHAUSTED], [415, ERROR_CODE.INVALID_ARGUMENT],
  [422, ERROR_CODE.INVALID_ARGUMENT], [429, ERROR_CODE.RESOURCE_EXHAUSTED], [499, ERROR_CODE.CANCELLED],
  [500, ERROR_CODE.INTERNAL], [501, ERROR_CODE.UNIMPLEMENTED], [502, ERROR_CODE.UNAVAILABLE],
  [503, ERROR_CODE.UNAVAILABLE], [504, ERROR_CODE.DEADLINE_EXCEEDED], [520, ERROR_CODE.UNAVAILABLE],
  [521, ERROR_CODE.UNAVAILABLE], [522, ERROR_CODE.UNAVAILABLE], [523, ERROR_CODE.UNAVAILABLE],
  [524, ERROR_CODE.DEADLINE_EXCEEDED], [525, ERROR_CODE.UNAVAILABLE], [526, ERROR_CODE.UNAVAILABLE],
  [530, ERROR_CODE.UNAVAILABLE],
]);
const USER_ACTIONS = new Set([
  REMEDIATION_ACTION.REAUTHENTICATE,
  REMEDIATION_ACTION.CONNECT_PROVIDER,
  REMEDIATION_ACTION.CONFIGURE_PROVIDER_CREDENTIAL,
  REMEDIATION_ACTION.REFRESH_PROVIDER_CREDENTIAL,
  REMEDIATION_ACTION.REQUEST_PERMISSION,
  REMEDIATION_ACTION.REENROLL_DEVICE,
  REMEDIATION_ACTION.INSTALL_DEPENDENCY,
  REMEDIATION_ACTION.UPGRADE_DEPENDENCY,
  REMEDIATION_ACTION.CONFIGURE_DEPENDENCY,
  REMEDIATION_ACTION.CHANGE_CONFIGURATION,
  REMEDIATION_ACTION.CHANGE_INPUT,
  REMEDIATION_ACTION.REDUCE_SCOPE,
  REMEDIATION_ACTION.INCREASE_QUOTA,
  REMEDIATION_ACTION.ADD_BUDGET,
  REMEDIATION_ACTION.SELECT_MODEL,
  REMEDIATION_ACTION.CHANGE_REGION,
  REMEDIATION_ACTION.RESTART_RUNTIME,
  REMEDIATION_ACTION.RESTART_SERVICE,
  REMEDIATION_ACTION.REPAIR_SCHEMA,
  REMEDIATION_ACTION.RUN_MIGRATION,
  REMEDIATION_ACTION.UPDATE_LOCKFILE,
  REMEDIATION_ACTION.REINSTALL_WORKSPACE,
]);

function clean(value) { return value == null ? '' : String(value).trim(); }
function optional(value, max = 512) { const text = clean(value); return text ? redactString(text, max) : null; }
function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
function normalizeSource(source, fallbackName = 'agentsam-sdk') {
  const input = source && typeof source === 'object' ? source : {};
  const kind = clean(input.kind || ERROR_SOURCE_KIND.AGENTSAM);
  if (!SOURCE_VALUES.has(kind)) throw new TypeError(`Unknown AgentSam error source kind: ${kind}`);
  return Object.freeze({
    kind,
    name: optional(input.name || fallbackName, 256) || fallbackName,
    service: optional(input.service, 256),
  });
}
function normalizeRemediation(remediation, policy) {
  const input = remediation && typeof remediation === 'object' ? remediation : {};
  const action = clean(input.action || policy.remediation_action || REMEDIATION_ACTION.NONE);
  if (!ACTION_VALUES.has(action)) throw new TypeError(`Unknown AgentSam remediation action: ${action}`);
  return Object.freeze({
    action,
    message: optional(input.message, 2_000),
    automatic: input.automatic === true,
    command: optional(input.command, 1_000),
    url: optional(input.url, 2_000),
  });
}
function normalizeResource(resource) {
  if (!resource || typeof resource !== 'object') return null;
  const type = optional(resource.type, 128);
  if (!type) return null;
  return Object.freeze({ type, id: optional(resource.id, 512), name: optional(resource.name, 512) });
}
function normalizeEnvironment(environment) {
  if (!environment || typeof environment !== 'object') return null;
  return Object.freeze({
    detected_version: optional(environment.detected_version, 512),
    required_version: optional(environment.required_version, 512),
    component: optional(environment.component, 512),
    runtime: optional(environment.runtime, 512),
    platform: optional(environment.platform, 512),
  });
}

export function canonicalCodeFromHttpStatus(status) {
  const value = Number(status || 0);
  return HTTP_OVERRIDES.get(value) || (value >= 500 ? ERROR_CODE.INTERNAL : ERROR_CODE.UNKNOWN);
}
export function canonicalCodeFromGrpcStatus(status) { return GRPC_CODE_BY_NUMBER.get(Number(status)) || ERROR_CODE.UNKNOWN; }
export function defaultHttpStatusForCode(code) { return DEFAULT_HTTP_STATUS[code] ?? 500; }
export function grpcStatusForCode(code) { return GRPC_STATUS[code] ?? GRPC_STATUS.UNKNOWN; }

function normalizeStage(value, fallback) {
  const requested = clean(value);
  if (!requested) return { stage: fallback, nativeStage: null };
  if (STAGE_VALUES.has(requested)) return { stage: requested, nativeStage: null };
  const generic = STAGE_ALIASES.get(requested);
  return { stage: generic || fallback, nativeStage: requested };
}

function vocabularyValue(value, allowed, label, fallback = null) {
  const normalized = clean(value || fallback);
  if (!normalized && fallback == null) return null;
  if (!allowed.has(normalized)) throw new TypeError(`Unknown AgentSam error ${label}: ${normalized}`);
  return normalized;
}

export function createErrorEnvelope(input = {}) {
  const reason = clean(input.reason || 'unknown');
  if (!REASON_PATTERN.test(reason)) throw new TypeError(`Invalid AgentSam error reason: ${reason}`);
  const policy = ERROR_REASON_POLICY[reason] || ERROR_REASON_POLICY.unknown;
  const code = clean(input.code || policy.code);
  if (!CODE_VALUES.has(code) || code === ERROR_CODE.OK) throw new TypeError(`Unknown AgentSam error code: ${code}`);
  if (ERROR_REASON_POLICY[reason] && code !== policy.code) {
    throw new TypeError(`AgentSam error reason ${reason} requires canonical code ${policy.code}, received ${code}`);
  }
  const severity = clean(input.severity || policy.severity);
  if (!SEVERITY_VALUES.has(severity)) throw new TypeError(`Unknown AgentSam error severity: ${severity}`);
  const kmsFailure = reason.startsWith('kms_');
  const retryable = !kmsFailure && (input.retryable == null ? Boolean(policy.retryable) : Boolean(input.retryable));
  const resolutionOwner = clean(input.resolution_owner || policy.resolution_owner);
  if (!OWNER_VALUES.has(resolutionOwner)) throw new TypeError(`Unknown AgentSam error resolution owner: ${resolutionOwner}`);
  const domain = vocabularyValue(input.domain, DOMAIN_VALUES, 'domain', policy.domain || ERROR_DOMAIN.RUNTIME);
  const failureClass = vocabularyValue(input.failure_class, FAILURE_CLASS_VALUES, 'failure class', policy.failure_class || 'internal');
  const normalizedStage = normalizeStage(input.stage, policy.default_stage || ERROR_STAGE.EXECUTE);
  const nativeStage = optional(input.native_stage, 256) || normalizedStage.nativeStage;
  const feature = optional(input.feature, 256);
  if (feature && !FEATURE_PATTERN.test(feature)) throw new TypeError(`Invalid AgentSam error feature: ${feature}`);
  const failureBehavior = vocabularyValue(input.failure_behavior, FAILURE_BEHAVIOR_VALUES, 'failure behavior');
  const sideEffectState = vocabularyValue(
    input.side_effect_state || input.operation?.side_effect_state,
    SIDE_EFFECT_STATE_VALUES,
    'side effect state',
    input.operation ? ERROR_SIDE_EFFECT_STATE.UNKNOWN : ERROR_SIDE_EFFECT_STATE.NONE,
  );
  const remediation = normalizeRemediation(input.remediation, policy);
  if (severity === ERROR_SEVERITY.TRANSIENT && !retryable) throw new TypeError('transient AgentSam errors must be retryable');
  if ((remediation.action === REMEDIATION_ACTION.RETRY || remediation.action === REMEDIATION_ACTION.RETRY_LATER) && !retryable) {
    throw new TypeError(`${remediation.action} remediation requires retryable=true`);
  }
  if (severity === ERROR_SEVERITY.BLOCKING_INTERNAL && USER_ACTIONS.has(remediation.action)) {
    throw new TypeError(`blocking_internal errors cannot prescribe user remediation action ${remediation.action}`);
  }
  const source = normalizeSource(input.source);
  const native = sanitizeNativeEvidence(input.native);
  const environment = normalizeEnvironment(input.environment);
  const envelope = {
    ok: false,
    schema_version: ERROR_SCHEMA_VERSION,
    code,
    reason,
    domain,
    failure_class: failureClass,
    stage: normalizedStage.stage,
    native_stage: nativeStage,
    feature,
    failure_behavior: failureBehavior,
    severity,
    retryable,
    side_effect_state: sideEffectState,
    resolution_owner: resolutionOwner,
    source,
    adapter: optional(input.adapter, 256),
    protocol: optional(input.protocol, 256),
    transport: optional(input.transport, 256),
    tool: optional(input.tool, 256),
    message: redactString(input.message || 'Operation failed', 4_000),
    retry_after_ms: input.retry_after_ms == null ? null : Math.max(0, Math.round(Number(input.retry_after_ms) || 0)),
    remediation,
    resource: normalizeResource(input.resource),
    native,
    environment,
    http_status: input.http_status == null ? defaultHttpStatusForCode(code) : Number(input.http_status),
    grpc_status: input.grpc_status == null ? grpcStatusForCode(code) : Number(input.grpc_status),
    provider: optional(input.provider, 256),
    provider_code: optional(input.provider_code, 512),
    request_id: optional(input.request_id, 512),
    trace_id: optional(input.trace_id, 512),
    fingerprint: '',
    occurrence_count: Number.isInteger(input.occurrence_count) && input.occurrence_count > 0 ? input.occurrence_count : 1,
    details: input.details == null ? null : redactErrorValue(input.details),
  };
  if (!Number.isInteger(envelope.http_status) || envelope.http_status < 100 || envelope.http_status > 599) envelope.http_status = null;
  if (!Number.isInteger(envelope.grpc_status) || envelope.grpc_status < 0 || envelope.grpc_status > 16) envelope.grpc_status = null;
  envelope.fingerprint = optional(input.fingerprint, 128) || fingerprintError(envelope);

  // Optional recovery plans remain orthogonal to the canonical v2 failure dimensions.
  if (input.operation && typeof input.operation === 'object') {
    envelope.operation = Object.freeze({
      kind: optional(input.operation.kind, 256),
      action: optional(input.operation.action, 256),
      resource_type: optional(input.operation.resource_type, 128),
      resource_id: optional(input.operation.resource_id, 512),
      read_only: input.operation.read_only === true,
      idempotent: input.operation.idempotent === true,
      side_effect_state: sideEffectState,
    });
  }
  if (input.retry && typeof input.retry === 'object') {
    envelope.retry = Object.freeze({
      allowed: !kmsFailure && (input.retry.allowed == null ? retryable : Boolean(input.retry.allowed)),
      strategy: optional(input.retry.strategy, 64) || (retryable ? 'exponential_backoff' : 'none'),
      retry_after_ms: input.retry.retry_after_ms == null ? envelope.retry_after_ms : Math.max(0, Math.round(Number(input.retry.retry_after_ms) || 0)),
      max_attempts: Number.isInteger(input.retry.max_attempts) ? input.retry.max_attempts : null,
      requires_idempotency_key: input.retry.requires_idempotency_key === true,
    });
  }
  if (input.fallback && typeof input.fallback === 'object') {
    envelope.fallback = Object.freeze({
      allowed: !kmsFailure && Boolean(input.fallback.allowed),
      strategy: optional(input.fallback.strategy, 64),
      preserve_semantics: input.fallback.preserve_semantics !== false,
      target: kmsFailure ? null : optional(input.fallback.target, 256),
    });
  }
  if (input.notify && typeof input.notify === 'object') {
    envelope.notify = Object.freeze({
      user: optional(input.notify.user, 64) || 'immediately',
      operator: optional(input.notify.operator, 64) || 'never',
      agent: optional(input.notify.agent, 64) || 'stop',
    });
  }
  if (input.cause && typeof input.cause === 'object') {
    envelope.cause = input.cause;
  }
  if (input.status === 'partial' || input.status === 'success' || input.status === 'failure') {
    envelope.status = input.status;
  }
  if (input.completed != null || input.failed != null) {
    envelope.partial = Object.freeze({
      completed: Number(input.completed) || 0,
      failed: Number(input.failed) || 0,
      failures: Array.isArray(input.failures) ? input.failures : [],
    });
  }

  return deepFreeze(envelope);
}

export function isErrorEnvelope(value) {
  return Boolean(value && typeof value === 'object' && value.ok === false && value.schema_version === ERROR_SCHEMA_VERSION && CODE_VALUES.has(value.code) && typeof value.reason === 'string');
}

export function assertErrorEnvelope(value) {
  if (!isErrorEnvelope(value)) throw new TypeError('Expected an AgentSam ErrorEnvelope');
  return createErrorEnvelope(value);
}

export function serializeError(value) { return JSON.stringify(assertErrorEnvelope(value)); }
export function parseError(value) {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (parsed?.schema_version !== ERROR_SCHEMA_VERSION) throw new TypeError(`Unsupported AgentSam error schema version: ${parsed?.schema_version ?? 'missing'}`);
  return createErrorEnvelope(parsed);
}
