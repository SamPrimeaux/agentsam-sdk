/**
 * Shared eligibility predicates. Planning (candidates) and live execution
 * (connection selection) both start from the same activity rule; live
 * execution additionally applies the readiness deny-list. Neither predicate
 * grants anything by itself: account ownership, explicit target, registered
 * adapter, transport and operation support are checked by the callers, and
 * nothing here coerces a named adapter to another one.
 */
function clean(value) {
  return value == null ? '' : String(value).trim();
}

export function isActiveConnection(connection) {
  return connection?.active === true
    || connection?.is_active === true
    || Number(connection?.is_active) === 1;
}

const NOT_READY_STATUS = Object.freeze(['offline', 'error', 'failed', 'stopped', 'deleting', 'provisioning']);
const NOT_READY_HEALTH = Object.freeze(['unhealthy', 'unreachable', 'auth_error', 'disabled']);

export function isReadyConnection(connection) {
  const status = clean(connection?.status || connection?.instance_status).toLowerCase();
  const health = clean(connection?.health_status).toLowerCase();
  return !NOT_READY_STATUS.includes(status) && !NOT_READY_HEALTH.includes(health);
}

/** Live execution eligibility: active and not known-unready. */
export function isLiveEligible(connection) {
  return isActiveConnection(connection) && isReadyConnection(connection);
}
