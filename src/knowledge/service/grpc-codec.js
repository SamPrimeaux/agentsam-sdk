import grpc from '@grpc/grpc-js';
import { createRequire } from 'node:module';
import {
  ERROR_CODE,
  ERROR_REASON,
  canonicalCodeFromHttpStatus,
  createErrorEnvelope,
  defaultHttpStatusForCode,
  grpcStatusForCode,
} from '../../errors/contract.js';
import {
  AgentSamError,
  isErrorEnvelope,
  normalizeError,
  classifyAsrustFailure,
} from '../../errors/index.js';

const require = createRequire(import.meta.url);
const knowledgePb = require('../../rpc/generated/knowledge_pb.js');
const errorsPb = require('../../rpc/generated/errors_pb.js');
const { KnowledgeServiceService, KnowledgeServiceClient } = require('../../rpc/generated/knowledge_grpc_pb.js');
const { Timestamp } = require('google-protobuf/google/protobuf/timestamp_pb.js');

const operationToProto = {
  index: knowledgePb.JobOperation.JOB_OPERATION_INDEX,
  plan: knowledgePb.JobOperation.JOB_OPERATION_PLAN,
  search: knowledgePb.JobOperation.JOB_OPERATION_SEARCH,
};
const operationFromProto = new Map(Object.entries(operationToProto).map(([key, value]) => [value, key]));
const statusToProto = {
  queued: knowledgePb.JobStatus.JOB_STATUS_QUEUED,
  running: knowledgePb.JobStatus.JOB_STATUS_RUNNING,
  completed: knowledgePb.JobStatus.JOB_STATUS_COMPLETED,
  failed: knowledgePb.JobStatus.JOB_STATUS_FAILED,
};
const statusFromProto = new Map(Object.entries(statusToProto).map(([key, value]) => [value, key]));
const protoErrorCode = code => errorsPb.ErrorCode[`ERROR_CODE_${code}`] ?? errorsPb.ErrorCode.ERROR_CODE_UNKNOWN;
const errorCodeNames = new Map(Object.entries(errorsPb.ErrorCode).map(([key, value]) => [value, key.replace(/^ERROR_CODE_/, '')]));

const grpcToHttp = new Map(Object.entries({
  1: 499, 2: 500, 3: 400, 4: 504, 5: 404, 6: 409, 7: 403, 8: 429,
  9: 400, 10: 409, 11: 400, 12: 501, 13: 500, 14: 503, 15: 500, 16: 401,
}).map(([key, value]) => [Number(key), value]));

function timestamp(value) {
  const message = new Timestamp();
  message.fromDate(new Date(value));
  return message;
}
function iso(message) { return message ? message.toDate().toISOString() : null; }
function jobId(value) {
  const id = new knowledgePb.JobId();
  id.setValue(value || '');
  return id;
}
function json(value) { return value == null ? '' : JSON.stringify(value); }
function parseJson(value) {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

export function encodeErrorDetail(value) {
  const envelope = isErrorEnvelope(value) ? value : normalizeError(value);
  const detail = new errorsPb.ErrorDetail();
  detail.setCode(protoErrorCode(envelope.code));
  detail.setMessage(envelope.message);
  detail.setRetryable(envelope.retryable);
  detail.setReason(envelope.reason);
  if (envelope.http_status != null) detail.setHttpStatus(envelope.http_status);
  if (envelope.retry_after_ms != null) detail.setRetryAfterMs(envelope.retry_after_ms);
  if (envelope.provider) detail.setProvider(envelope.provider);
  if (envelope.provider_code) detail.setProviderCode(envelope.provider_code);
  detail.setSeverity(envelope.severity);
  detail.setSourceKind(envelope.source.kind);
  detail.setSourceName(envelope.source.name);
  if (envelope.source.service) detail.setSourceService(envelope.source.service);
  detail.setResolutionOwner(envelope.resolution_owner);
  detail.setDomain(envelope.domain);
  if (envelope.tool) detail.setTool(envelope.tool);
  if (envelope.stage) detail.setStage(envelope.stage);
  if (envelope.native_stage) detail.setNativeStage(envelope.native_stage);
  detail.setRemediationAction(envelope.remediation.action);
  if (envelope.remediation.message) detail.setRemediationMessage(envelope.remediation.message);
  detail.setFingerprint(envelope.fingerprint);
  if (envelope.trace_id) detail.setTraceId(envelope.trace_id);
  if (envelope.transport) detail.setTransport(envelope.transport);
  if (envelope.resource) detail.setResourceJson(json(envelope.resource));
  if (envelope.native) detail.setNativeJson(json(envelope.native));
  if (envelope.environment) detail.setEnvironmentJson(json(envelope.environment));
  if (envelope.details != null) detail.setDetailsJson(json(envelope.details));
  detail.setOccurrenceCount(envelope.occurrence_count || 1);
  if (envelope.request_id) detail.setRequestId(envelope.request_id);
  detail.setSchemaVersion(envelope.schema_version || 1);
  // Actual protobuf fields for recovery/policy, not opaque JSON.
  for (const [setter, value] of [
    ['setFailureClass', envelope.failure_class], ['setFeature', envelope.feature],
    ['setFailureBehavior', envelope.failure_behavior], ['setSideEffectState', envelope.side_effect_state],
    ['setAdapter', envelope.adapter], ['setProtocol', envelope.protocol],
    ['setRemediationAutomatic', envelope.remediation.automatic],
    ['setRemediationCommand', envelope.remediation.command], ['setRemediationUrl', envelope.remediation.url],
  ]) if (value != null) detail[setter](value);
  const encodeFields = (Type, value, entries) => {
    if (!value) return null;
    const out = new Type();
    for (const [method, field] of entries) if (value[field] != null) out[method](value[field]);
    return out;
  };
  const operation = encodeFields(errorsPb.ErrorOperation, envelope.operation, [
    ['setKind','kind'], ['setAction','action'], ['setResourceType','resource_type'],
    ['setResourceId','resource_id'], ['setReadOnly','read_only'], ['setIdempotent','idempotent'],
    ['setSideEffectState','side_effect_state'],
  ]);
  const retry = encodeFields(errorsPb.ErrorRetry, envelope.retry, [
    ['setAllowed','allowed'], ['setStrategy','strategy'], ['setRetryAfterMs','retry_after_ms'],
    ['setMaxAttempts','max_attempts'], ['setRequiresIdempotencyKey','requires_idempotency_key'],
  ]);
  const fallback = encodeFields(errorsPb.ErrorFallback, envelope.fallback, [
    ['setAllowed','allowed'], ['setStrategy','strategy'], ['setPreserveSemantics','preserve_semantics'], ['setTarget','target'],
  ]);
  const notify = encodeFields(errorsPb.ErrorNotification, envelope.notify, [
    ['setUser','user'], ['setOperator','operator'], ['setAgent','agent'],
  ]);
  if (operation) detail.setOperation(operation);
  if (retry) detail.setRetry(retry);
  if (fallback) detail.setFallback(fallback);
  if (notify) detail.setNotify(notify);
  if (envelope.source.name === 'asrust' && envelope.details?.asrust) {
    const wire = envelope.details.asrust;
    const kms = new errorsPb.AsrustKmsErrorDetail();
    kms.setWireCode(wire.wire_code);
    kms.setCustodyMode(wire.custody_mode);
    kms.setRetryDirective(wire.retry_directive);
    kms.setFailClosed(wire.fail_closed === true);
    detail.setAsrustKms(kms);
  }
  return detail;
}

export function decodeErrorDetail(detail) {
  if (!detail) return null;
  const code = errorCodeNames.get(detail.getCode()) || ERROR_CODE.UNKNOWN;
  const provider = detail.hasProvider?.() ? detail.getProvider() : null;
  const optional = (message, field) => message?.['has' + field]?.() ? message['get' + field]() : undefined;
  const operation = detail.getOperation?.();
  const retry = detail.getRetry?.();
  const fallback = detail.getFallback?.();
  const notify = detail.getNotify?.();
  const kms = detail.getAsrustKms?.();
  if (kms) {
    // The wire code must agree with the canonical top-level gRPC code/reason.
    // Never accept wire retry/fallback claims that violate custody policy.
    return classifyAsrustFailure({
      code: kms.getWireCode(),
      custodyMode: kms.getCustodyMode(),
      canonicalReason: detail.getReason(),
      grpcStatus: detail.getCode(),
      fallbackPermitted: !kms.getFailClosed() || Boolean(fallback?.getAllowed()) ||
        Boolean(retry?.getAllowed()) || detail.getRetryable(),
      retry: { directive: kms.getRetryDirective() },
    }, { request_id: optional(detail, 'RequestId'), transport: optional(detail, 'Transport') });
  }
  return createErrorEnvelope({
    code,
    reason: detail.getReason?.() || ERROR_REASON.UNKNOWN,
    message: detail.getMessage?.() || 'Operation failed',
    retryable: detail.getRetryable?.() || false,
    retry_after_ms: detail.hasRetryAfterMs?.() ? detail.getRetryAfterMs() : null,
    http_status: detail.hasHttpStatus?.() ? detail.getHttpStatus() : defaultHttpStatusForCode(code),
    provider,
    provider_code: detail.hasProviderCode?.() ? detail.getProviderCode() : null,
    severity: detail.hasSeverity?.() ? detail.getSeverity() : undefined,
    source: {
      kind: detail.hasSourceKind?.() ? detail.getSourceKind() : (provider ? 'provider' : 'agentsam'),
      name: detail.hasSourceName?.() ? detail.getSourceName() : (provider || 'agentsam-sdk'),
      service: detail.hasSourceService?.() ? detail.getSourceService() : null,
    },
    resolution_owner: detail.hasResolutionOwner?.() ? detail.getResolutionOwner() : undefined,
    domain: detail.hasDomain?.() ? detail.getDomain() : 'runtime',
    tool: detail.hasTool?.() ? detail.getTool() : null,
    stage: detail.hasStage?.() ? detail.getStage() : null,
    native_stage: detail.hasNativeStage?.() ? detail.getNativeStage() : null,
    failure_class: optional(detail, 'FailureClass'),
    feature: optional(detail, 'Feature'),
    failure_behavior: optional(detail, 'FailureBehavior'),
    side_effect_state: optional(detail, 'SideEffectState'),
    adapter: optional(detail, 'Adapter'),
    protocol: optional(detail, 'Protocol'),
    operation: operation ? {
      kind: optional(operation,'Kind'), action: optional(operation,'Action'),
      resource_type: optional(operation,'ResourceType'), resource_id: optional(operation,'ResourceId'),
      read_only: operation.getReadOnly(), idempotent: operation.getIdempotent(),
      side_effect_state: optional(operation,'SideEffectState'),
    } : undefined,
    retry: retry ? {
      allowed: retry.getAllowed(), strategy: optional(retry,'Strategy'),
      retry_after_ms: optional(retry,'RetryAfterMs'), max_attempts: optional(retry,'MaxAttempts'),
      requires_idempotency_key: retry.getRequiresIdempotencyKey(),
    } : undefined,
    fallback: fallback ? {
      allowed: fallback.getAllowed(), strategy: optional(fallback,'Strategy'),
      preserve_semantics: fallback.getPreserveSemantics(), target: optional(fallback,'Target'),
    } : undefined,
    notify: notify ? {
      user: optional(notify,'User'), operator: optional(notify,'Operator'), agent: optional(notify,'Agent'),
    } : undefined,
    remediation: {
      action: detail.hasRemediationAction?.() ? detail.getRemediationAction() : undefined,
      message: detail.hasRemediationMessage?.() ? detail.getRemediationMessage() : null,
      automatic: optional(detail, 'RemediationAutomatic'),
      command: optional(detail, 'RemediationCommand'),
      url: optional(detail, 'RemediationUrl'),
    },
    fingerprint: detail.hasFingerprint?.() ? detail.getFingerprint() : undefined,
    trace_id: detail.hasTraceId?.() ? detail.getTraceId() : null,
    transport: detail.hasTransport?.() ? detail.getTransport() : null,
    resource: detail.hasResourceJson?.() ? parseJson(detail.getResourceJson()) : null,
    native: detail.hasNativeJson?.() ? parseJson(detail.getNativeJson()) : null,
    environment: detail.hasEnvironmentJson?.() ? parseJson(detail.getEnvironmentJson()) : null,
    details: detail.hasDetailsJson?.() ? parseJson(detail.getDetailsJson()) : null,
    occurrence_count: detail.hasOccurrenceCount?.() ? detail.getOccurrenceCount() : 1,
    request_id: detail.hasRequestId?.() ? detail.getRequestId() : null,
  });
}

export { grpc, knowledgePb, errorsPb, KnowledgeServiceService, KnowledgeServiceClient };

export function encodeJob(job) {
  const message = new knowledgePb.Job();
  message.setId(jobId(job.id));
  message.setStatus(statusToProto[job.status] ?? knowledgePb.JobStatus.JOB_STATUS_UNSPECIFIED);
  message.setAttempts(job.attempts || 0);
  message.setCreatedAt(timestamp(job.created_at));
  message.setUpdatedAt(timestamp(job.updated_at));
  if (job.result !== null && job.result !== undefined) message.setResultJson(JSON.stringify(job.result));
  const failure = job.failure || (job.error ? createErrorEnvelope({
    reason: ERROR_REASON.EXECUTION_FAILED,
    message: job.error,
    source: { kind: 'agentsam', name: 'agentsam-knowledge' },
    domain: 'knowledge',
    stage: 'execute',
  }) : null);
  if (failure) message.setFailure(encodeErrorDetail(failure));
  return message;
}

export function decodeJob(message) {
  const resultJson = message.getResultJson();
  const failure = message.hasFailure() ? decodeErrorDetail(message.getFailure()) : null;
  return {
    id: message.hasId() ? message.getId().getValue() : '',
    status: statusFromProto.get(message.getStatus()) || 'unknown',
    attempts: message.getAttempts(),
    created_at: iso(message.getCreatedAt()),
    updated_at: iso(message.getUpdatedAt()),
    result: resultJson ? JSON.parse(resultJson) : null,
    failure,
    error: failure?.message || null,
  };
}

export function encodeRepositoryList(value) {
  const response = new knowledgePb.ListRepositoriesResponse();
  response.setRepositoriesList(value.repositories.map(repo => {
    const ref = new knowledgePb.RepositoryRef();
    ref.setAlias(repo.alias);
    ref.setRepositoryId(repo.repository_id || '');
    return ref;
  }));
  response.setEmbeddingsEnabled(value.embeddings_enabled);
  return response;
}

export function decodeRepositoryList(message) {
  const details = message.getRepositoriesList().map(repo => ({ alias: repo.getAlias(), repository_id: repo.getRepositoryId() }));
  return { repositories: details.map(repo => repo.alias), repository_details: details, embeddings_enabled: message.getEmbeddingsEnabled() };
}

export function decodeSubmitRequest(message) {
  const body = { repository: message.getRepository(), operation: operationFromProto.get(message.getOperation()) };
  if (message.hasScope()) body.scope = message.getScope();
  if (message.hasInclude()) body.include = message.getInclude().getValuesList();
  if (message.hasExclude()) body.exclude = message.getExclude().getValuesList();
  if (message.hasEmbed()) body.embed = message.getEmbed();
  if (message.hasSemantic()) body.semantic = message.getSemantic();
  if (message.hasQuery()) body.query = message.getQuery();
  if (message.hasTopK()) body.top_k = message.getTopK();
  if (message.hasTokenBudget()) body.token_budget = message.getTokenBudget();
  if (message.hasGenerationId()) body.generation_id = message.getGenerationId();
  if (message.hasMaxInputs()) body.max_inputs = message.getMaxInputs();
  if (message.hasMaxCharacters()) body.max_characters = message.getMaxCharacters();
  return { body, idempotencyKey: message.hasIdempotencyKey() ? message.getIdempotencyKey() : undefined };
}

export function encodeSubmitRequest(body, idempotencyKey) {
  const message = new knowledgePb.SubmitJobRequest();
  if (body?.repository !== undefined) message.setRepository(body.repository);
  if (body?.operation !== undefined) message.setOperation(operationToProto[body.operation] ?? knowledgePb.JobOperation.JOB_OPERATION_UNSPECIFIED);
  if (body?.scope !== undefined) message.setScope(body.scope);
  if (body?.include !== undefined) {
    const list = new knowledgePb.StringList();
    list.setValuesList(body.include);
    message.setInclude(list);
  }
  if (body?.exclude !== undefined) {
    const list = new knowledgePb.StringList();
    list.setValuesList(body.exclude);
    message.setExclude(list);
  }
  if (body?.embed !== undefined) message.setEmbed(body.embed);
  if (body?.semantic !== undefined) message.setSemantic(body.semantic);
  if (body?.query !== undefined) message.setQuery(body.query);
  if (body?.top_k !== undefined) message.setTopK(body.top_k);
  if (body?.token_budget !== undefined) message.setTokenBudget(body.token_budget);
  if (body?.generation_id !== undefined) message.setGenerationId(body.generation_id);
  if (body?.max_inputs !== undefined) message.setMaxInputs(body.max_inputs);
  if (body?.max_characters !== undefined) message.setMaxCharacters(body.max_characters);
  if (idempotencyKey !== undefined) message.setIdempotencyKey(idempotencyKey);
  return message;
}

export function encodeGetJobRequest(id, RequestType = knowledgePb.GetJobRequest) {
  const request = new RequestType();
  request.setJobId(jobId(id));
  return request;
}
export function decodeJobId(request) { return request.hasJobId() ? request.getJobId().getValue() : ''; }

export function encodeJobEvent(job, sequence) {
  const event = new knowledgePb.JobEvent();
  event.setJob(encodeJob(job));
  event.setObservedAt(timestamp(new Date().toISOString()));
  event.setSequence(sequence);
  return event;
}
export function decodeJobEvent(event) {
  return { job: decodeJob(event.getJob()), observed_at: iso(event.getObservedAt()), sequence: event.getSequence() };
}

export function metadataForToken(token) {
  if (!token) throw new Error('A service token is required.');
  const metadata = new grpc.Metadata();
  metadata.set('authorization', `Bearer ${token}`);
  return metadata;
}
export function authorizationFromMetadata(metadata) {
  const values = metadata?.get('authorization') || [];
  return values.find(entry => typeof entry === 'string') || '';
}

export function toGrpcError(error) {
  let envelope;
  if (isErrorEnvelope(error) || error instanceof AgentSamError || isErrorEnvelope(error?.envelope)) {
    envelope = normalizeError(error);
  } else {
    const safeMessage = error?.status ? error.message : 'Service request failed.';
    const legacyCode = error?.code === 'CONFLICT' ? ERROR_CODE.ABORTED : error?.code;
    const code = Object.values(ERROR_CODE).includes(legacyCode) ? legacyCode : canonicalCodeFromHttpStatus(error?.status);
    const reason = error?.reason || (code === ERROR_CODE.UNAUTHENTICATED ? ERROR_REASON.AUTH_INVALID
      : code === ERROR_CODE.PERMISSION_DENIED ? ERROR_REASON.PERMISSION_DENIED
        : code === ERROR_CODE.NOT_FOUND ? ERROR_REASON.TARGET_NOT_FOUND
          : code === ERROR_CODE.ABORTED ? ERROR_REASON.CONFLICT
            : code === ERROR_CODE.RESOURCE_EXHAUSTED ? ERROR_REASON.CAPACITY_EXHAUSTED
              : code === ERROR_CODE.UNAVAILABLE ? ERROR_REASON.TRANSPORT_UNREACHABLE
                : code === ERROR_CODE.DEADLINE_EXCEEDED ? ERROR_REASON.DEADLINE_EXCEEDED
                  : code === ERROR_CODE.INVALID_ARGUMENT ? ERROR_REASON.INPUT_INVALID
                    : ERROR_REASON.INTERNAL);
    envelope = createErrorEnvelope({
      code,
      reason,
      message: safeMessage,
      retryable: error?.retryable ?? (error?.status === 429 || error?.status === 503 || error?.status === 504),
      retry_after_ms: error?.retry_after_ms ?? null,
      http_status: error?.status ?? defaultHttpStatusForCode(code),
      provider: error?.provider ?? null,
      provider_code: error?.provider_code ?? null,
      source: { kind: 'agentsam', name: 'agentsam-knowledge', service: 'grpc' },
      resolution_owner: code === ERROR_CODE.UNAVAILABLE ? 'agentsam' : undefined,
      domain: 'knowledge',
      stage: 'request',
      trace_id: error?.trace_id ?? null,
    });
  }
  const detail = encodeErrorDetail(envelope);
  const metadata = new grpc.Metadata();
  metadata.set('agentsam-error-bin', Buffer.from(detail.serializeBinary()));
  return Object.assign(new Error(envelope.message), {
    code: grpcStatusForCode(envelope.code),
    details: envelope.message,
    metadata,
    envelope,
  });
}

export function fromGrpcError(error) {
  let detail = null;
  try {
    const values = error?.metadata?.get('agentsam-error-bin') || [];
    const binary = values.find(value => Buffer.isBuffer(value));
    if (binary) detail = errorsPb.ErrorDetail.deserializeBinary(new Uint8Array(binary));
  } catch { /* fall back to gRPC status */ }
  let envelope;
  if (detail) {
    envelope = decodeErrorDetail(detail);
  } else {
    const status = grpcToHttp.get(error?.code) ?? 500;
    const code = canonicalCodeFromHttpStatus(status);
    envelope = createErrorEnvelope({
      code,
      reason: code === ERROR_CODE.UNAUTHENTICATED ? ERROR_REASON.AUTH_INVALID
        : code === ERROR_CODE.PERMISSION_DENIED ? ERROR_REASON.PERMISSION_DENIED
          : code === ERROR_CODE.NOT_FOUND ? ERROR_REASON.TARGET_NOT_FOUND
            : code === ERROR_CODE.RESOURCE_EXHAUSTED ? ERROR_REASON.CAPACITY_EXHAUSTED
              : code === ERROR_CODE.UNAVAILABLE ? ERROR_REASON.TRANSPORT_UNREACHABLE
                : code === ERROR_CODE.DEADLINE_EXCEEDED ? ERROR_REASON.DEADLINE_EXCEEDED
                  : code === ERROR_CODE.INVALID_ARGUMENT ? ERROR_REASON.INPUT_INVALID
                    : ERROR_REASON.INTERNAL,
      message: error?.details || error?.message || 'Knowledge RPC failed.',
      http_status: status,
      retryable: [8, 14, 4].includes(Number(error?.code)),
      source: { kind: 'agentsam', name: 'agentsam-knowledge', service: 'grpc' },
      domain: 'knowledge',
      stage: 'request',
    });
  }
  return Object.assign(new AgentSamError(envelope), {
    grpcCode: error?.code,
    rpcCode: envelope.code,
  });
}

export function isTerminalJob(job) { return job.status === 'completed' || job.status === 'failed'; }
