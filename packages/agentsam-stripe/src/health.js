// Truthful health: connected only when grant active + scopes cover tools +
// fresh probe passed. Anything else is degraded/read-only/unknown.
export function stripePluginHealth({ grant, requiredScopes = [], probe } = {}) {
  if (!grant) return { status: 'unknown', reason: 'no_grant_checked' };
  if (grant.revoked_at) return { status: 'disconnected', reason: 'grant_revoked' };
  const scopes = new Set(grant.scopes || []);
  const missing = requiredScopes.filter(s => !scopes.has(s));
  if (missing.length) return { status: 'read_only', reason: 'scopes_missing', missing };
  if (!probe || !probe.checked_at) return { status: 'unknown', reason: 'no_fresh_probe' };
  if (!probe.ok) return { status: 'degraded', reason: probe.error || 'probe_failed' };
  return { status: 'connected', checked_at: probe.checked_at };
}
