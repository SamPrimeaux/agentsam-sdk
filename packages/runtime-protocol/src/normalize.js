function clean(value) {
  return value == null ? '' : String(value).trim();
}

function objectValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Resolve an execution lane from an explicit registration field.
 * Substrate is only a fallback; provider identity never determines a lane.
 */
export function runtimeLane(connection = {}) {
  const metadata = objectValue(connection.metadata_json || connection.metadata);
  const explicit = clean(
    connection.execution_lane || connection.lane || metadata.execution_lane || metadata.lane
      || metadata.runtime?.execution_lane || metadata.runtime?.lane,
  ).toLowerCase();
  const substrate = clean(connection.substrate || connection.instance_substrate).toLowerCase();
  if (explicit === 'sandbox') {
    return ['sandbox', 'container', 'vm', 'microvm'].includes(substrate) ? 'sandbox' : null;
  }
  if (['local', 'remote'].includes(explicit)) return explicit;
  if (['host', 'workstation'].includes(substrate)) return 'local';
  if (['vm', 'microvm', 'kubernetes'].includes(substrate)) return 'remote';
  if (substrate === 'sandbox') return 'sandbox';
  return null;
}
