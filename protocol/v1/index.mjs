// AgentSam protocol v1 conventions: the single home for the shared grammar of
// every v1 resource (list envelope, metadata, idempotency, beta gate, errors).
// Handlers import these names; they never carry their own header or limit
// literals. Schemas in ./schemas are the source of truth for the limits below.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { createErrorEnvelope } from '@inneranimalmedia/agentsam-errors';

const schemaDir = new URL('./schemas/', import.meta.url);
const loadSchema = (name) => JSON.parse(readFileSync(new URL(name, schemaDir), 'utf8'));

export const SCHEMAS = Object.freeze({
  metadata: loadSchema('metadata.v1.schema.json'),
  listQuery: loadSchema('list-query.v1.schema.json'),
  list: loadSchema('list.v1.schema.json'),
});

const metaSchema = SCHEMAS.metadata;
export const METADATA_LIMITS = Object.freeze({
  maxPairs: metaSchema.maxProperties,
  maxKeyLength: metaSchema.propertyNames.maxLength,
  maxValueLength: metaSchema.additionalProperties.maxLength,
});

const queryProps = SCHEMAS.listQuery.properties;
export const LIST_LIMITS = Object.freeze({
  defaultLimit: queryProps.limit.default,
  minLimit: queryProps.limit.minimum,
  maxLimit: queryProps.limit.maximum,
  defaultOrder: queryProps.order.default,
  orders: Object.freeze([...queryProps.order.enum]),
  statuses: Object.freeze([...queryProps.status.oneOf[0].enum]),
  maxStatusFilter: queryProps.status.oneOf[1].maxItems,
  maxData: SCHEMAS.list.properties.data.maxItems,
});

export const IDEMPOTENCY = Object.freeze({ header: 'Idempotency-Key', minLength: 1, maxLength: 256 });
export const BETA = Object.freeze({ header: 'AgentSam-Beta', value: 'agents=v1' });
export const KEY_CLASSES = Object.freeze(['admin', 'project']);

const ajv = new Ajv2020({ allErrors: false, strict: true, useDefaults: false, verbose: true });
ajv.addSchema(SCHEMAS.metadata);
const validators = {
  metadata: ajv.compile(SCHEMAS.metadata),
  listQuery: ajv.compile(SCHEMAS.listQuery),
  list: ajv.compile(SCHEMAS.list),
};

// One registry: every schema keyword a client can violate maps to one named
// constraint, and every constraint maps to one error code and reason.
export const CONSTRAINTS = Object.freeze({
  type: 'type',
  const: 'const',
  enum: 'enum',
  oneOf: 'enum',
  minimum: 'minimum',
  maximum: 'maximum',
  minLength: 'minLength',
  maxLength: 'maxLength',
  minItems: 'minItems',
  maxItems: 'maxItems',
  maxProperties: 'maxProperties',
  required: 'required',
  additionalProperties: 'additionalProperties',
  propertyNames: 'propertyNames',
});
const VALIDATION_ERROR = Object.freeze({ code: 'INVALID_ARGUMENT', reason: 'input_invalid' });

const ERROR_KINDS = Object.freeze({
  validation: { ...VALIDATION_ERROR },
  beta_required: { ...VALIDATION_ERROR },
  unauthenticated: { code: 'UNAUTHENTICATED', reason: 'auth_invalid' },
  key_class_mismatch: { code: 'PERMISSION_DENIED', reason: 'permission_denied' },
  not_found: { code: 'NOT_FOUND', reason: 'target_not_found' },
  conflict: { code: 'ABORTED', reason: 'conflict' },
  spend_limit: { code: 'RESOURCE_EXHAUSTED', reason: 'provider_budget_exhausted' },
  rate_limited: { code: 'RESOURCE_EXHAUSTED', reason: 'rate_limited' },
});
export const ERROR_KIND_NAMES = Object.freeze(Object.keys(ERROR_KINDS));

/** Build a v1 error envelope. details are redacted by the shared errors package. */
export function v1Error(kind, { message, details = null, resource = null, retryAfterMs = null } = {}) {
  const spec = ERROR_KINDS[kind];
  if (!spec) throw new TypeError(`Unknown v1 error kind: ${kind}`);
  return createErrorEnvelope({
    code: spec.code,
    reason: spec.reason,
    message: message || kind.replace(/_/g, ' '),
    details,
    resource,
    retry_after_ms: retryAfterMs,
  });
}

function fieldOf(error, prefix) {
  const parts = error.instancePath.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (error.keyword === 'required') parts.push(error.params.missingProperty);
  if (error.keyword === 'additionalProperties') parts.push(error.params.additionalProperty);
  if (error.keyword === 'propertyNames') parts.push(error.params.propertyName === '' ? '""' : error.params.propertyName);
  return [prefix, ...parts].filter(Boolean).join('.') || prefix || '(root)';
}

function validationFailure(errors, prefix) {
  // A oneOf reports every branch; keep only the branch that matches the value's shape.
  const union = errors.find((e) => e.keyword === 'oneOf');
  const relevant = union
    ? errors.filter((e) => e === union || e.schemaPath.startsWith(`${union.schemaPath}/${Array.isArray(union.data) ? 1 : 0}/`) || !e.schemaPath.startsWith(`${union.schemaPath}/`))
    : errors;
  // Prefer the innermost, most specific violation (propertyNames wraps the real keyword).
  const specific = relevant.find((e) => e.keyword !== 'propertyNames' && e.keyword !== 'oneOf') || relevant[0];
  const wrapper = relevant.find((e) => e.keyword === 'propertyNames');
  const keyword = specific.keyword;
  const constraint = CONSTRAINTS[keyword] || keyword;
  const field = fieldOf(wrapper && keyword !== 'propertyNames' ? { ...wrapper } : specific, prefix);
  const limit = specific.params?.limit ?? specific.params?.allowedValues ?? specific.params?.type ?? null;
  return v1Error('validation', {
    message: `${field}: violates ${constraint}${limit != null ? ` (${JSON.stringify(limit)})` : ''}`,
    details: { field, constraint, ...(limit != null ? { limit } : {}) },
  });
}

function run(name, value, prefix) {
  const validate = validators[name];
  return validate(value) ? { ok: true, value } : { ok: false, error: validationFailure(validate.errors, prefix) };
}

export const validateMetadata = (value, field = 'metadata') => run('metadata', value, field);
export const validateListEnvelope = (value) => run('list', value, '');

/** Update semantics: omit preserves, {} clears, any other object replaces ALL metadata. */
export function applyMetadataUpdate(current, patch, field = 'metadata') {
  if (patch === undefined) return { ok: true, value: { ...(current || {}) } };
  const checked = validateMetadata(patch, field);
  if (!checked.ok) return checked;
  return { ok: true, value: { ...patch } };
}

/**
 * Parse a list query from URLSearchParams or a plain object. metadata[key]=value
 * pairs become a metadata object; repeated status values become an array.
 */
export function parseListQuery(input = {}) {
  const raw = {};
  const entries = input instanceof URLSearchParams ? [...input.entries()] : Object.entries(input);
  for (const [key, value] of entries) {
    const meta = /^metadata\[(.*)\]$/.exec(key);
    if (meta) {
      raw.metadata = raw.metadata || {};
      raw.metadata[meta[1]] = value;
    } else if (key === 'status' || key === 'status[]') {
      const list = Array.isArray(value) ? value : [value];
      raw.status = raw.status === undefined ? (list.length > 1 || key === 'status[]' ? list : list[0]) : [].concat(raw.status, list);
    } else if (key === 'limit') {
      raw.limit = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
    } else {
      raw[key] = value;
    }
  }
  const checked = run('listQuery', raw, '');
  if (!checked.ok) return checked;
  const statuses = raw.status === undefined ? [...LIST_LIMITS.statuses] : [].concat(raw.status);
  return {
    ok: true,
    value: {
      after: raw.after ?? null,
      limit: raw.limit ?? LIST_LIMITS.defaultLimit,
      order: raw.order ?? LIST_LIMITS.defaultOrder,
      statuses,
      metadata: raw.metadata || {},
    },
  };
}

/**
 * Reference pagination over items shaped { id, status, created_at, metadata }.
 * Ordering is (created_at, id), so a cursor taken from last_id with identical
 * order and filters returns the next page with no gaps and no repeats.
 */
export function paginate(items, query) {
  const parsed = query && query.limit !== undefined && query.statuses ? { ok: true, value: query } : parseListQuery(query);
  if (!parsed.ok) return parsed;
  const q = parsed.value;
  const sign = q.order === 'asc' ? 1 : -1;
  const matches = items
    .filter((item) => q.statuses.includes(item.status))
    .filter((item) => Object.entries(q.metadata).every(([k, v]) => item.metadata?.[k] === v))
    .sort((a, b) => sign * (a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
  let start = 0;
  if (q.after !== null) {
    const at = matches.findIndex((item) => item.id === q.after);
    if (at < 0) {
      return { ok: false, error: v1Error('not_found', { message: 'after: no such item in this list', details: { field: 'after', constraint: 'cursor' } }) };
    }
    start = at + 1;
  }
  const page = matches.slice(start, start + q.limit);
  return {
    ok: true,
    value: {
      object: 'list',
      data: page,
      first_id: page.length ? page[0].id : null,
      last_id: page.length ? page[page.length - 1].id : null,
      has_more: start + q.limit < matches.length,
    },
  };
}

const headerOf = (headers, name) => {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const wanted = name.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === wanted);
  return key === undefined ? undefined : headers[key];
};

/** Beta routes require the protocol header; absence is a clear 400. */
export function requireBeta(headers) {
  const presented = headerOf(headers, BETA.header);
  const values = String(presented ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (values.includes(BETA.value)) return { ok: true };
  return {
    ok: false,
    error: v1Error('beta_required', {
      message: `This route is in beta. Send the header ${BETA.header}: ${BETA.value}.`,
      details: { field: `header.${BETA.header}`, constraint: 'required', required: BETA.value },
    }),
  };
}

/** Admin-only and project-only routes reject the other key class with a named mismatch. */
export function requireKeyClass(required, principal) {
  if (!KEY_CLASSES.includes(required)) throw new TypeError(`Unknown key class: ${required}`);
  if (!principal || !principal.key_class) {
    return { ok: false, error: v1Error('unauthenticated', { message: 'A valid API key is required.' }) };
  }
  if (principal.key_class !== required) {
    return {
      ok: false,
      error: v1Error('key_class_mismatch', {
        message: `This route requires a ${required} key; a ${principal.key_class} key was presented.`,
        details: { field: 'authorization', constraint: 'key_class', required, presented: principal.key_class },
      }),
    };
  }
  return { ok: true };
}

export function idempotencyKeyFrom(headers) {
  const key = headerOf(headers, IDEMPOTENCY.header);
  if (key === undefined) return { ok: true, key: null };
  if (typeof key !== 'string' || key.length < IDEMPOTENCY.minLength || key.length > IDEMPOTENCY.maxLength) {
    return {
      ok: false,
      error: v1Error('validation', {
        message: `header.${IDEMPOTENCY.header}: length must be ${IDEMPOTENCY.minLength}-${IDEMPOTENCY.maxLength}`,
        details: { field: `header.${IDEMPOTENCY.header}`, constraint: key.length < IDEMPOTENCY.minLength ? 'minLength' : 'maxLength' },
      }),
    };
  }
  return { ok: true, key };
}

export const bodyDigest = (body) => createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}

/**
 * Run a create exactly once per (scope, key). store is { get(id), put(id, record) }
 * (a D1-backed store lives with the resource; this module owns only the rule):
 * same key + same body replays the original response and creates nothing,
 * same key + different body is a conflict.
 */
export async function withIdempotency({ store, scope, headers, body, create }) {
  const parsed = idempotencyKeyFrom(headers);
  if (!parsed.ok) return parsed;
  if (parsed.key === null) return { ok: true, replayed: false, response: await create() };
  const id = `${scope}\u0000${parsed.key}`;
  const digest = bodyDigest(body);
  const existing = await store.get(id);
  if (existing) {
    if (existing.digest !== digest) {
      return {
        ok: false,
        error: v1Error('conflict', {
          message: `${IDEMPOTENCY.header} was already used with a different request body.`,
          details: { field: `header.${IDEMPOTENCY.header}`, constraint: 'idempotency_key_reuse' },
        }),
      };
    }
    return { ok: true, replayed: true, response: existing.response };
  }
  const response = await create();
  await store.put(id, { digest, response });
  return { ok: true, replayed: false, response };
}
