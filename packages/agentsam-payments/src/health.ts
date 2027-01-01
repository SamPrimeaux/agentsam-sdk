export interface ConnectionHealthInput {
  grant?: { revokedAt?: string | null; scopes?: string[] } | null;
  requiredScopes?: string[];
  probe?: { ok: boolean; checkedAt?: string; error?: string } | null;
}

export type ConnectionHealth =
  | { status: 'connected'; checkedAt: string }
  | { status: 'unknown' | 'disconnected' | 'degraded'; reason: string }
  | { status: 'read_only'; reason: 'scopes_missing'; missing: string[] };

/** "connected" only with a live grant, every required scope and a fresh probe. */
export function connectionHealth({ grant, requiredScopes = [], probe }: ConnectionHealthInput = {}): ConnectionHealth {
  if (!grant) return { status: 'unknown', reason: 'no_grant_checked' };
  if (grant.revokedAt) return { status: 'disconnected', reason: 'grant_revoked' };
  if (!requiredScopes.length) return { status: 'unknown', reason: 'no_required_scopes' };
  const granted = new Set(grant.scopes ?? []);
  const missing = requiredScopes.filter((scope) => !granted.has(scope));
  if (missing.length) return { status: 'read_only', reason: 'scopes_missing', missing };
  if (!probe?.checkedAt) return { status: 'unknown', reason: 'no_fresh_probe' };
  if (!probe.ok) return { status: 'degraded', reason: probe.error ?? 'probe_failed' };
  return { status: 'connected', checkedAt: probe.checkedAt };
}
