import { capabilitiesSatisfy, RUNTIME_PROTOCOL_SCHEMA } from './schema.js';

const DEFAULT_RUNNABLE_STATUSES = Object.freeze(['ready', 'online', 'sleeping']);
const DEFAULT_PROVIDER_ORDER = Object.freeze(['local', 'google_cloud', 'cloudflare', 'aws', 'azure', 'fly', 'custom']);
const DEFAULT_SUBSTRATE_ORDER = Object.freeze(['host', 'workstation', 'vm', 'microvm', 'container', 'kubernetes', 'sandbox']);

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function stringList(value) {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  const one = clean(value);
  return one ? [one] : [];
}

export function normalizeRequiredCapabilities(value = {}) {
  if (Array.isArray(value)) {
    return Object.freeze(Object.fromEntries(value.map(clean).filter(Boolean).map((key) => [key, true])));
  }
  if (!value || typeof value !== 'object') return Object.freeze({});
  return Object.freeze(Object.fromEntries(
    Object.entries(value).map(([key, enabled]) => [clean(key), Boolean(enabled)]).filter(([key]) => key),
  ));
}

export function normalizeRuntimeRequirements(value = {}) {
  const raw = value && typeof value === 'object' ? value : {};
  // Queue consumers add the approved connection to serialized requirements.
  // A schema tag alone must never discard those top-level constraints.
  const input = raw.schema === 'agentsam.runtime-requirements.v1'
    ? { ...raw.exact, ...raw }
    : raw;
  const exact = {};
  for (const [field, alias] of [
    ['runtime_id', 'runtimeId'],
    ['connection_id', 'connectionId'],
    ['instance_id', 'instanceId'],
  ]) {
    const resolved = clean(input[field] ?? input[alias]);
    if (resolved) exact[field] = resolved;
  }
  // Placement is a hard constraint even when a connection is explicitly pinned.
  const lanes = [input.execution_lane, input.executionLane, input.lane]
    .map(value => clean(value).toLowerCase()).filter(Boolean);
  if (lanes.length) {
    if (!['local', 'remote', 'sandbox'].includes(lanes[0]) || new Set(lanes).size !== 1) {
      throw Object.assign(new Error('acp_execution_lane_invalid'), { code: 'acp_execution_lane_invalid' });
    }
    exact.execution_lane = lanes[0];
  }
  for (const field of [
    'provider',
    'substrate',
    'provider_product',
    'lifecycle',
    'runtime_adapter',
    'architecture',
    'os',
    'transport',
    'auth_mode',
  ]) {
    const resolved = clean(input[field]);
    if (resolved) exact[field] = resolved;
  }

  return Object.freeze({
    schema: 'agentsam.runtime-requirements.v1',
    exact: Object.freeze(exact),
    capabilities: normalizeRequiredCapabilities(input.capabilities),
    statuses: Object.freeze(
      stringList(input.statuses ?? input.status).length
        ? stringList(input.statuses ?? input.status)
        : [...DEFAULT_RUNNABLE_STATUSES],
    ),
    preferredProviders: Object.freeze(stringList(input.preferred_providers ?? input.preferredProviders)),
    preferredSubstrates: Object.freeze(stringList(input.preferred_substrates ?? input.preferredSubstrates)),
    selectionMode: ['explicit', 'ranked'].includes(clean(input.selection_mode ?? input.selectionMode).toLowerCase())
      ? clean(input.selection_mode ?? input.selectionMode).toLowerCase()
      : 'ranked',
  });
}

function unwrapRuntime(candidate) {
  if (candidate?.runtime && typeof candidate.runtime === 'object') {
    return { id: clean(candidate.id || candidate.runtime_id || candidate.runtime.id) || null, runtime: candidate.runtime };
  }
  return { id: clean(candidate?.id || candidate?.runtime_id) || null, runtime: candidate || {} };
}

export function matchRuntimeCandidate(candidate, requirements = {}) {
  const normalized = normalizeRuntimeRequirements(requirements);
  const { id, runtime } = unwrapRuntime(candidate);
  const mismatches = [];

  if (runtime.schema && runtime.schema !== RUNTIME_PROTOCOL_SCHEMA) {
    mismatches.push({ field: 'schema', required: RUNTIME_PROTOCOL_SCHEMA, actual: runtime.schema });
  }

  for (const [field, required] of Object.entries(normalized.exact)) {
    const actual = field === 'runtime_id' ? clean(runtime.runtime_id || id) : clean(runtime[field]);
    if (actual !== required) {
      mismatches.push({ field, required, actual: actual || null });
    }
  }

  // Explicit placement never bypasses a disabled or unavailable connection.
  if (runtime.active === false || runtime.selectable === false) {
    mismatches.push({ field: 'selectable', required: true, actual: false });
  }
  const capabilityMatch = capabilitiesSatisfy(normalized.capabilities, runtime.capabilities || {});
  for (const missing of capabilityMatch.missing) {
    mismatches.push({ field: 'capabilities.' + missing, required: true, actual: runtime.capabilities?.[missing] ?? false });
  }

  if (normalized.statuses.length && !normalized.statuses.includes(clean(runtime.status))) {
    mismatches.push({
      field: 'status',
      required: normalized.statuses,
      actual: clean(runtime.status) || null,
    });
  }

  return Object.freeze({
    ok: mismatches.length === 0,
    id,
    runtime,
    mismatches: Object.freeze(mismatches),
    missingCapabilities: Object.freeze(capabilityMatch.missing),
  });
}

function preferenceIndex(list, value) {
  const index = list.indexOf(clean(value));
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function readinessIndex(status) {
  const value = clean(status);
  if (value === 'ready') return 0;
  if (value === 'online') return 1;
  if (value === 'sleeping') return 2;
  return 3;
}

/**
 * Hard-filter using agentsam.runtime.v1, then apply explicit preferences.
 * With no preference, choose a persistent/native host before a container or
 * sandbox. Docker remains eligible when requested capabilities require it.
 * The default order is provider-neutral placement policy, not provider coupling.
 */
export function selectRuntimeCandidate(candidates = [], requirements = {}) {
  const normalized = normalizeRuntimeRequirements(requirements);
  const evaluations = candidates.map((candidate, index) => ({
    index,
    candidate,
    match: matchRuntimeCandidate(candidate, normalized),
  }));
  const eligible = evaluations.filter((row) => row.match.ok);

  const providerOrder = normalized.preferredProviders.length
    ? normalized.preferredProviders
    : DEFAULT_PROVIDER_ORDER;
  const substrateOrder = normalized.preferredSubstrates.length
    ? normalized.preferredSubstrates
    : DEFAULT_SUBSTRATE_ORDER;

  eligible.sort((a, b) => {
    const ap = preferenceIndex(providerOrder, a.match.runtime.provider);
    const bp = preferenceIndex(providerOrder, b.match.runtime.provider);
    if (ap !== bp) return ap - bp;

    const as = preferenceIndex(substrateOrder, a.match.runtime.substrate);
    const bs = preferenceIndex(substrateOrder, b.match.runtime.substrate);
    if (as !== bs) return as - bs;

    const ar = readinessIndex(a.match.runtime.status);
    const br = readinessIndex(b.match.runtime.status);
    if (ar !== br) return ar - br;

    const aid = a.match.id || '';
    const bid = b.match.id || '';
    if (aid && bid && aid !== bid) return aid.localeCompare(bid);
    return a.index - b.index;
  });

  if (!eligible.length) {
    const error = new Error('runtime_unavailable');
    error.code = 'runtime_unavailable';
    error.requirements = normalized;
    error.diagnostics = evaluations.map(({ match }) => ({
      id: match.id,
      provider: match.runtime.provider ?? null,
      substrate: match.runtime.substrate ?? null,
      status: match.runtime.status ?? null,
      mismatches: match.mismatches,
    }));
    throw error;
  }

  let selectedRow = eligible[0];
  if (normalized.selectionMode === 'explicit') {
    const defaults = eligible.filter((row) => row.match.runtime.is_default === true || Number(row.match.runtime.is_default) === 1);
    if (defaults.length === 1) selectedRow = defaults[0];
    else if (defaults.length > 1 || eligible.length > 1) {
      const error = new Error('runtime_selection_ambiguous');
      error.code = 'runtime_selection_ambiguous';
      error.requirements = normalized;
      error.diagnostics = eligible.map((row) => ({
        id: row.match.id,
        is_default: Boolean(row.match.runtime.is_default),
        provider: row.match.runtime.provider ?? null,
        substrate: row.match.runtime.substrate ?? null,
      }));
      throw error;
    }
  }
  const selected = selectedRow.match;
  return Object.freeze({
    schema: 'agentsam.runtime-selection.v1',
    runtime_id: selected.id,
    runtime: selected.runtime,
    requirements: normalized,
    eligible_count: eligible.length,
    rejected_count: evaluations.length - eligible.length,
  });
}

export function createRuntimeSelector({ listRuntimes } = {}) {
  if (typeof listRuntimes !== 'function') throw new TypeError('listRuntimes function is required');
  return async function resolveRuntime(requirements = {}, context = {}) {
    const candidates = await listRuntimes(context);
    if (!Array.isArray(candidates)) throw new TypeError('runtime registry must return an array');
    return selectRuntimeCandidate(candidates, requirements);
  };
}
