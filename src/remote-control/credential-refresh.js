/**
 * Background refresh: mint a fresh short-lived scoped connection credential
 * by proving possession of the device key. Signing is delegated to a `sign`
 * callback (native helper IPC on Apple, platform keystore elsewhere) — the
 * private key never enters this process.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readDeviceEnrollment, resolveDeviceSigner, ensureFileKey, deviceFileKeyPath,
} from './device-enrollment.js';
import { readMachineConfig, writeMachineConfig } from './machine-connection.js';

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

/** Refresh at 80% of TTL; returns a stop function. Failures retry with
 * exponential backoff (30s doubling, capped 10m, reset on success). */
export function scheduleCredentialRefresh({ expiresAt, refresh, onError = () => {}, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, now = () => Math.floor(Date.now() / 1000) }) {
  let timer = null; let stopped = false; let failures = 0;
  const arm = (target) => {
    const delayMs = Math.max(1000, (target - now()) * 1000);
    timer = setTimeoutImpl(async () => {
      if (stopped) return;
      try {
        const result = await refresh();
        failures = 0;
        if (!stopped) arm(now() + Math.max(1, Math.floor((result.expiresAt - now()) * 0.8)));
      } catch (error) {
        failures += 1;
        onError(error);
        if (!stopped) arm(now() + Math.min(600, 30 * 2 ** (failures - 1)));
      }
    }, delayMs);
    timer?.unref?.();
  };
  arm(now() + Math.max(1, Math.floor((expiresAt - now()) * 0.8)));
  return () => { stopped = true; if (timer) clearTimeoutImpl(timer); };
}

// ---------------------------------------------------------------------------
// Wiring: enrollment record + pairing config -> mint -> per-connection store.
// One hardware runs several instances/accounts concurrently, so every piece
// of state here is scoped by connectionId (store, refresh state, scheduler).
// A failed refresh NEVER replaces the saved credential: the last credential
// (legacy restricted or previously minted) stays until it expires, and the
// failure is recorded truthfully for status/whoami/doctor.
// ---------------------------------------------------------------------------

function stateRoot(home = os.homedir(), env = process.env) {
  const override = String(env?.AGENTSAM_HOME || '').trim();
  return override ? path.resolve(override) : path.join(path.resolve(String(home || os.homedir())), '.agentsam');
}

export function credentialRefreshStatePath(connectionId, home = os.homedir(), env = process.env) {
  return path.join(stateRoot(home, env), 'remote-controller', 'credential-refresh',
    `${encodeURIComponent(String(connectionId))}.json`);
}

export function readCredentialRefreshState(connectionId, home = os.homedir(), env = process.env) {
  if (!connectionId) return null;
  try {
    const value = JSON.parse(fs.readFileSync(credentialRefreshStatePath(connectionId, home, env), 'utf8'));
    return value?.schema === 'agentsam.credential-refresh.v1' ? value : null;
  } catch { return null; }
}

function writeCredentialRefreshState(state, home, env) {
  const file = credentialRefreshStatePath(state.connectionId, home, env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  return state;
}

function thumbprintOfJwk(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return crypto.createHash('sha256').update(canonical).digest('base64url');
}

/**
 * Signer for an EXISTING enrollment. Never creates key material: a file
 * enrollment requires its per-instance key file to already exist (the
 * explicit opt-in was recorded at enrollment); a helper enrollment signs
 * via IPC with the per-instance keyLabel. The resolved key's thumbprint
 * must match the enrollment record, else we refuse rather than mint under
 * an unregistered key.
 */
export async function resolveEnrollmentSigner({ enrollment, home = os.homedir(), env = process.env, helperPath, helperRequestImpl } = {}) {
  if (!enrollment?.installationId || !enrollment?.thumbprint) {
    throw Object.assign(new Error('device enrollment record is incomplete'), { code: 'device_enrollment_incomplete' });
  }
  let signer;
  if (enrollment.storageClass === 'file') {
    const scoped = deviceFileKeyPath(home, env, enrollment.instanceId);
    const legacy = deviceFileKeyPath(home, env);
    if (!fs.existsSync(scoped) && !fs.existsSync(legacy)) {
      throw Object.assign(
        new Error(`Enrolled file device key is missing (${scoped}); re-enroll with --allow-file-key --mode recover.`),
        { code: 'device_file_key_missing' },
      );
    }
    signer = ensureFileKey({ home, env, instanceId: enrollment.instanceId });
  } else {
    signer = await resolveDeviceSigner({
      home, env, allowFileKey: false, instanceId: enrollment.instanceId, helperPath, helperRequestImpl,
    });
  }
  const actual = signer.thumbprint || (signer.publicKeyJwk ? thumbprintOfJwk(signer.publicKeyJwk) : null);
  if (actual && actual !== enrollment.thumbprint) {
    throw Object.assign(
      new Error('Resolved device key does not match the enrolled key; refusing to mint. Re-enroll or recover this device.'),
      { code: 'device_key_mismatch' },
    );
  }
  // Enrollment signers return base64url; the assertion builder wants bytes.
  return {
    storageClass: signer.storageClass,
    sign: async (payload) => Buffer.from(await signer.sign(payload), 'base64url'),
  };
}

/**
 * Mint once for one connection and store the result per-connection.
 * Returns a truthful result object; never throws for expected failures and
 * never logs or returns the credential secret to callers that print.
 */
export async function refreshConnectionCredential({
  cfg, home = os.homedir(), env = process.env, fetchImpl = fetch,
  signerImpl = null, helperPath, helperRequestImpl, now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (!cfg?.connectionId || !cfg?.server) {
    return { state: 'not_paired', connectionId: cfg?.connectionId || null };
  }
  const enrollment = readDeviceEnrollment(home, env, cfg.instanceId || null);
  if (!enrollment) {
    // No enrollment: existing pairing flow is unchanged, nothing recorded.
    return { state: 'not_enrolled', connectionId: cfg.connectionId, instanceId: cfg.instanceId || null };
  }
  const base = {
    schema: 'agentsam.credential-refresh.v1',
    connectionId: cfg.connectionId,
    instanceId: cfg.instanceId || enrollment.instanceId || null,
    installationId: enrollment.installationId,
    storageClass: enrollment.storageClass,
    thumbprintPrefix: String(enrollment.thumbprint).slice(0, 12),
  };
  try {
    const scopes = Array.isArray(enrollment.scopes) ? enrollment.scopes.filter(Boolean) : [];
    if (!scopes.length) {
      // Minting with no scopes would supersede the live credential with an
      // authenticate-only one. Refuse; legacy restricted path stays.
      throw Object.assign(
        new Error('Enrolled grant scopes are not recorded locally; re-enroll to record them before minting.'),
        { code: 'device_grant_scopes_unknown' },
      );
    }
    const signer = signerImpl
      ? await signerImpl({ enrollment, cfg, home, env })
      : await resolveEnrollmentSigner({ enrollment, home, env, helperPath, helperRequestImpl });
    const minted = await refreshDeviceCredential({
      server: cfg.server,
      installationId: enrollment.installationId,
      thumbprint: enrollment.thumbprint,
      connectionId: cfg.connectionId,
      scopes,
      sign: signer.sign,
      fetch: fetchImpl,
      now: now(),
    });
    // Store per-connection (0600 via writeMachineConfig), preserving every
    // other field (remoteAccess, endpointUrl, ...). Legacy mirror follows
    // the default-connection rule inside writeMachineConfig.
    const saved = readMachineConfig(home, env, { connectionId: cfg.connectionId }) || cfg;
    writeMachineConfig({
      ...saved,
      credential: minted.credential,
      credentialExpiresAt: minted.expiresAt,
      credentialScopes: minted.scopes || scopes,
      credentialIssuedByDeviceKeyId: minted.issuedByDeviceKeyId || enrollment.keyId || null,
      credentialThumbprint: enrollment.thumbprint,
    }, home, env);
    const state = writeCredentialRefreshState({
      ...base, state: 'refreshed', scopes: minted.scopes || scopes,
      expiresAt: minted.expiresAt, issuedByDeviceKeyId: minted.issuedByDeviceKeyId || enrollment.keyId || null,
      lastRefreshAt: now(), lastError: null,
    }, home, env);
    return { ...state, ok: true };
  } catch (error) {
    const previous = readCredentialRefreshState(cfg.connectionId, home, env);
    const state = writeCredentialRefreshState({
      ...base,
      state: 'failed',
      scopes: previous?.scopes || enrollment.scopes || [],
      expiresAt: previous?.expiresAt || cfg.credentialExpiresAt || null,
      issuedByDeviceKeyId: previous?.issuedByDeviceKeyId || null,
      lastRefreshAt: previous?.lastRefreshAt || null,
      lastError: error?.code || error?.message || 'device_credential_refresh_failed',
      lastErrorAt: now(),
    }, home, env);
    return { ...state, ok: false, error: state.lastError };
  }
}

/**
 * Boot wiring: refresh every enrolled connection independently and keep
 * each on its own 80%-TTL scheduler. Returns { results, stop } — stop()
 * clears every timer. Connections without enrollment are untouched.
 */
export async function startCredentialRefresh({
  configs = [], home = os.homedir(), env = process.env, fetchImpl = fetch,
  signerImpl = null, helperPath, helperRequestImpl, write = () => {},
  setTimeoutImpl, clearTimeoutImpl, now,
} = {}) {
  const stops = [];
  const results = await Promise.all(configs.map(async (cfg) => {
    const refresh = () => refreshConnectionCredential({
      cfg: readMachineConfig(home, env, { connectionId: cfg.connectionId }) || cfg,
      home, env, fetchImpl, signerImpl, helperPath, helperRequestImpl, now,
    }).then((result) => {
      if (!result.ok) throw Object.assign(new Error(result.error || 'refresh_failed'), { code: result.error });
      return result;
    });
    const first = await refreshConnectionCredential({
      cfg, home, env, fetchImpl, signerImpl, helperPath, helperRequestImpl, now,
    });
    if (first.state === 'refreshed') {
      write(`  ✓ Device credential minted — scopes ${first.scopes.join(', ')} · expires ${new Date(first.expiresAt * 1000).toISOString()}`);
      stops.push(scheduleCredentialRefresh({
        expiresAt: first.expiresAt, refresh,
        onError: (error) => write(`  ◇ Device credential refresh failed (${error.code || error.message}); keeping the current credential until it expires.`),
        setTimeoutImpl, clearTimeoutImpl, now,
      }));
    } else if (first.state === 'failed') {
      write(`  ◇ Device credential refresh failed (${first.error}); keeping the current credential until it expires.`);
      // Still schedule retries: a transient failure at boot must not strand
      // the connection on an expiring credential.
      stops.push(scheduleCredentialRefresh({
        expiresAt: (now ? now() : Math.floor(Date.now() / 1000)) + 40, refresh,
        onError: () => {}, setTimeoutImpl, clearTimeoutImpl, now,
      }));
    }
    return first;
  }));
  return { results, stop: () => { for (const stop of stops) stop(); } };
}
