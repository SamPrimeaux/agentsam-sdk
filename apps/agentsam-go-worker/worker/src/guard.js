/**
 * Edge guard for the go-worker. The container's own token is not
 * account-bound, so this Worker is registered/discovered only — it never
 * offers account exec/PTY. Health stays public for deploy verification;
 * when the deployer sets AGENTSAM_BRIDGE_KEY, every other path must
 * present it, so the container surface is not anonymously reachable.
 * Without the secret the historical behavior is unchanged (the container
 * token still gates its API), and health says so plainly.
 */

export function isPublicGoWorkerPath(pathname) {
  return pathname === '/' || pathname === '/edge/health' || pathname === '/health';
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function goWorkerGuard(request, env) {
  const url = new URL(request.url);
  if (isPublicGoWorkerPath(url.pathname)) return null;
  const bridgeKey = String(env?.AGENTSAM_BRIDGE_KEY || '').trim();
  if (!bridgeKey) return null;
  const presented = String(request.headers.get('x-bridge-key') || '');
  if (timingSafeEqual(presented, bridgeKey)) return null;
  return Response.json(
    { ok: false, error: 'go_worker_bridge_key_required' },
    { status: 401, headers: { 'cache-control': 'private, no-store' } },
  );
}

export function goWorkerClassification(env) {
  return {
    classification: 'agentsam_go_worker',
    registration: 'registered_only',
    exec_available: false,
    pty_available: false,
    exec_unavailable_reason: 'The go-worker container token is not account-bound; account exec/PTY runs through the AgentSam sandbox Worker.',
    bridge_key_configured: Boolean(String(env?.AGENTSAM_BRIDGE_KEY || '').trim()),
  };
}
