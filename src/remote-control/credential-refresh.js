/**
 * Background refresh: mint a fresh short-lived scoped connection credential
 * by proving possession of the device key. Signing is delegated to a `sign`
 * callback (native helper IPC on Apple, platform keystore elsewhere) — the
 * private key never enters this process.
 */
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const encodeJson = (value) => b64url(new TextEncoder().encode(JSON.stringify(value)));

export async function buildClientAssertion({ installationId, thumbprint, audience, sign, now = Math.floor(Date.now() / 1000) }) {
  if (!installationId || !thumbprint || !audience || typeof sign !== 'function') {
    throw new Error('device_assertion_context_required');
  }
  const header = encodeJson({ alg: 'ES256', typ: 'JWT', kid: thumbprint });
  const claims = encodeJson({
    iss: installationId, sub: installationId, aud: audience,
    iat: now, exp: now + 120, jti: globalThis.crypto.randomUUID(),
  });
  const signingInput = `${header}.${claims}`;
  const signature = await sign(new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(signature)}`;
}

export async function refreshDeviceCredential({
  server, installationId, thumbprint, connectionId, scopes = [], sign,
  fetch: fetchImpl = fetch, now,
}) {
  const audience = `${String(server).replace(/\/$/, '')}/api/machines/credential`;
  const assertion = await buildClientAssertion({ installationId, thumbprint, audience, sign, now });
  const response = await fetchImpl(audience, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: assertion,
      connection_id: connectionId,
      scope: scopes.join(' '),
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.credential) {
    const error = new Error(body.error || 'device_credential_refresh_failed');
    error.code = body.error || 'device_credential_refresh_failed';
    error.status = response.status;
    throw error;
  }
  return body;
}

/** Refresh at 80% of TTL; returns a stop function. Failures retry with backoff via onError. */
export function scheduleCredentialRefresh({ expiresAt, refresh, onError = () => {}, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, now = () => Math.floor(Date.now() / 1000) }) {
  let timer = null; let stopped = false;
  const arm = (target) => {
    const delayMs = Math.max(1000, (target - now()) * 1000);
    timer = setTimeoutImpl(async () => {
      if (stopped) return;
      try {
        const result = await refresh();
        if (!stopped) arm(now() + Math.floor((result.expiresAt - now()) * 0.8));
      } catch (error) {
        onError(error);
        if (!stopped) arm(now() + 30);
      }
    }, delayMs);
    timer?.unref?.();
  };
  arm(now() + Math.max(1, Math.floor((expiresAt - now()) * 0.8)));
  return () => { stopped = true; if (timer) clearTimeoutImpl(timer); };
}
