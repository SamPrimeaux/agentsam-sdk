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
  readDeviceEnrollment, listDeviceEnrollments, updateDeviceEnrollment,
  resolveDeviceSigner, ensureFileKey, deviceFileKeyPath,
} from './device-enrollment.js';
import { readMachineConfig, writeMachineConfig, listMachineConfigs } from './machine-connection.js';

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
  server, installationId, thumbprint, connectionId = null, instanceId = null, scopes = [], sign,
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
      // connection_id when a local pairing config names one; otherwise
      // instance_id and the server resolves its one live connection.
      ...(connectionId ? { connection_id: connectionId } : {}),
      ...(instanceId ? { instance_id: instanceId } : {}),
      scope: scopes.join(' '),
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.credential) {
    const code = body.error || 'device_credential_refresh_failed';
    const detail = Array.isArray(body.connectionIds) && body.connectionIds.length
      ? `${code} for instance ${body.instanceId || instanceId || 'unknown'}: ${body.connectionIds.join(', ')} — select one with --connection`
      : body.instanceId ? `${code} for instance ${body.instanceId}` : code;
    const error = new Error(detail);
    error.code = code;
    error.status = response.status;
    if (body.instanceId) error.instanceId = body.instanceId;
    if (Array.isArray(body.connectionIds)) error.connectionIds = body.connectionIds;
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

function writeCredentialRefreshState(state, home, env, key = state.connectionId) {
  const file = credentialRefreshStatePath(key, home, env);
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
 * Mint once for one connection — or, when cfg names an enrolled instance
 * with no local pairing config yet, mint by instance and materialize that
 * instance's per-connection pairing config from the mint response (the
 * default/legacy mirror is untouched unless this is the first pairing).
 * Returns a truthful result object; never throws for expected failures and
 * never logs or returns the credential secret to callers that print.
 */
export async function refreshConnectionCredential({
  cfg, home = os.homedir(), env = process.env, fetchImpl = fetch,
  signerImpl = null, helperPath, helperRequestImpl, now = () => Math.floor(Date.now() / 1000),
} = {}) {
  if (!cfg?.server || (!cfg?.connectionId && !cfg?.instanceId)) {
    return { state: 'not_paired', connectionId: cfg?.connectionId || null, instanceId: cfg?.instanceId || null };
  }
  const enrollment = readDeviceEnrollment(home, env, cfg.instanceId || null);
  if (!enrollment) {
    // No enrollment: existing pairing flow is unchanged, nothing recorded.
    return { state: 'not_enrolled', connectionId: cfg.connectionId || null, instanceId: cfg.instanceId || null };
  }
  const instanceId = cfg.instanceId || enrollment.instanceId || null;
  const base = {
    schema: 'agentsam.credential-refresh.v1',
    connectionId: cfg.connectionId || null,
    instanceId,
    installationId: enrollment.installationId,
    storageClass: enrollment.storageClass,
    thumbprintPrefix: String(enrollment.thumbprint).slice(0, 12),
  };
  // Refresh state is keyed by connection once one is known; before the
  // pairing materializes it is keyed by instance so status can report the
  // failure against the enrollment instead of claiming nothing happened.
  const stateKey = cfg.connectionId || `instance:${instanceId}`;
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
      connectionId: cfg.connectionId || null,
      instanceId: cfg.connectionId ? null : instanceId,
      scopes,
      sign: signer.sign,
      fetch: fetchImpl,
      now: now(),
    });
    if (!minted.connectionId) {
      throw Object.assign(
        new Error('The mint response did not name a connection; no pairing was saved.'),
        { code: 'device_credential_refresh_failed' },
      );
    }
    // Store per-connection (0600 via writeMachineConfig), preserving every
    // other field (remoteAccess, endpointUrl, ...). When no config existed
    // for this instance, this creates it from the mint response. Legacy
    // mirror follows the default-connection rule inside writeMachineConfig,
    // so an existing default pairing stays default.
    const existing = readMachineConfig(home, env, { connectionId: minted.connectionId });
    const saved = existing || {
      server: cfg.server,
      connectionId: minted.connectionId,
      instanceId: minted.instanceId || instanceId,
    };
    writeMachineConfig({
      ...saved,
      server: saved.server || cfg.server,
      connectionId: minted.connectionId,
      instanceId: saved.instanceId || minted.instanceId || instanceId,
      credential: minted.credential,
      credentialExpiresAt: minted.expiresAt,
      credentialScopes: minted.scopes || scopes,
      credentialIssuedByDeviceKeyId: minted.issuedByDeviceKeyId || enrollment.keyId || null,
      credentialThumbprint: enrollment.thumbprint,
    }, home, env);
    // The enrollment record learns where it lives, so the next refresh
    // needs no other pairing's server to find the mint endpoint.
    updateDeviceEnrollment(instanceId, {
      server: cfg.server, connectionId: minted.connectionId,
    }, home, env);
    const state = writeCredentialRefreshState({
      ...base, connectionId: minted.connectionId,
      instanceId: minted.instanceId || instanceId,
      state: 'refreshed', scopes: minted.scopes || scopes,
      expiresAt: minted.expiresAt, issuedByDeviceKeyId: minted.issuedByDeviceKeyId || enrollment.keyId || null,
      lastRefreshAt: now(), lastError: null,
    }, home, env);
    return { ...state, ok: true, server: cfg.server, materializedPairing: !existing };
  } catch (error) {
    const previous = readCredentialRefreshState(stateKey, home, env);
    const state = writeCredentialRefreshState({
      ...base,
      state: 'failed',
      scopes: previous?.scopes || enrollment.scopes || [],
      expiresAt: previous?.expiresAt || cfg.credentialExpiresAt || null,
      issuedByDeviceKeyId: previous?.issuedByDeviceKeyId || null,
      lastRefreshAt: previous?.lastRefreshAt || null,
      lastError: error?.code || error?.message || 'device_credential_refresh_failed',
      lastErrorMessage: error?.message || null,
      ...(Array.isArray(error?.connectionIds) ? { connectionIds: error.connectionIds } : {}),
      lastErrorAt: now(),
    }, home, env, stateKey);
    return { ...state, ok: false, error: state.lastError, message: state.lastErrorMessage };
  }
}

/** Local pairings + enrollments, secret-free, for truthful errors/status. */
export function knownLocalPairings(home = os.homedir(), env = process.env) {
  return {
    pairings: listMachineConfigs(home, env).map((cfg) => ({
      connectionId: cfg.connectionId, instanceId: cfg.instanceId || null, server: cfg.server,
    })),
    enrollments: listDeviceEnrollments(home, env).map((record) => ({
      instanceId: record.instanceId || null,
      installationId: record.installationId || null,
      connectionId: record.connectionId || null,
      server: record.server || null,
    })),
  };
}

function knownInstancesText(known) {
  const instances = [...new Set([
    ...known.pairings.map((pairing) => pairing.instanceId),
    ...known.enrollments.map((enrollment) => enrollment.instanceId),
  ].filter(Boolean))];
  return instances.length ? instances.join(', ') : 'none';
}

/**
 * Refresh by explicit instance. An enrolled instance with no local pairing
 * config is NOT "not paired": its enrollment record (plus any local
 * pairing's server, same host) is enough to mint by instance, and the
 * mint materializes its pairing config. Unknown instances name what was
 * searched and what is actually known locally.
 */
export async function refreshCredentialForInstance({
  instanceId, server: serverOverride = null, home = os.homedir(), env = process.env, fetchImpl = fetch,
  signerImpl = null, helperPath, helperRequestImpl, now,
  refreshConnectionCredentialImpl = refreshConnectionCredential,
} = {}) {
  const known = knownLocalPairings(home, env);
  const configs = listMachineConfigs(home, env);
  const pairing = configs.find((cfg) => cfg.instanceId === instanceId) || null;
  const enrollment = listDeviceEnrollments(home, env)
    .find((record) => record.instanceId === instanceId) || null;
  if (!pairing && !enrollment) {
    return {
      ok: false, state: 'unknown_instance', error: 'machine_instance_not_found_locally',
      instanceId, knownPairings: known.pairings, knownEnrollments: known.enrollments,
      message: `No local pairing or device enrollment for instance ${instanceId}. `
        + `Known instances on this computer: ${knownInstancesText(known)}. `
        + 'Run remote enroll-device --instance-id <id> first, or select a known instance.',
    };
  }
  if (pairing) {
    return refreshConnectionCredentialImpl({
      cfg: pairing, home, env, fetchImpl, signerImpl, helperPath, helperRequestImpl, now,
    });
  }
  const server = String(serverOverride || '').replace(/\/+$/, '') || enrollment.server || configs.find((cfg) => cfg.server)?.server || null;
  if (!server) {
    return {
      ok: false, state: 'server_unknown', error: 'device_enrollment_server_unknown',
      instanceId, knownPairings: known.pairings, knownEnrollments: known.enrollments,
      message: `Instance ${instanceId} is enrolled, but its enrollment record names no server `
        + 'and this computer has no local pairing to borrow one from. '
        + `Known instances on this computer: ${knownInstancesText(known)}. `
        + 'Re-run remote enroll-device --instance-id ' + instanceId + ' --server <url> to record it.',
    };
  }
  // Mint by instance (connectionId deliberately null): the server resolves
  // the one live connection for this instance, and the result creates the
  // per-connection pairing config this instance was missing.
  return refreshConnectionCredentialImpl({
    cfg: { server, instanceId, connectionId: null },
    home, env, fetchImpl, signerImpl, helperPath, helperRequestImpl, now,
  });
}

function enrollmentRefreshState(enrollment, configs, home, env) {
  const pairing = enrollment.instanceId
    ? configs.find((cfg) => cfg.instanceId === enrollment.instanceId)
    : null;
  const keys = [enrollment.connectionId, pairing?.connectionId,
    enrollment.instanceId ? `instance:${enrollment.instanceId}` : null].filter(Boolean);
  for (const key of keys) {
    const state = readCredentialRefreshState(key, home, env);
    if (state) return { ...state, instanceId: state.instanceId || enrollment.instanceId || null };
  }
  return {
    schema: 'agentsam.credential-refresh.v1',
    state: 'enrolled_not_refreshed',
    connectionId: enrollment.connectionId || pairing?.connectionId || null,
    instanceId: enrollment.instanceId || null,
    installationId: enrollment.installationId || null,
    storageClass: enrollment.storageClass || null,
    thumbprintPrefix: enrollment.thumbprint ? String(enrollment.thumbprint).slice(0, 12) : null,
    scopes: Array.isArray(enrollment.scopes) ? enrollment.scopes : [],
    expiresAt: null, lastRefreshAt: null, lastError: null,
  };
}

/**
 * Status/whoami view: every local pairing, every enrollment, and a
 * credential_refresh state that is non-null whenever an enrollment exists
 * — even when the enrolled instance is not the default pairing and has no
 * pairing config yet (enrolled_not_refreshed until its first mint).
 */
export function localCredentialRefreshStatus(home = os.homedir(), env = process.env, selectedConfig = null) {
  const configs = listMachineConfigs(home, env);
  if (selectedConfig?.connectionId
      && !configs.some((cfg) => cfg.connectionId === selectedConfig.connectionId)) {
    configs.push(selectedConfig);
  }
  const enrollments = listDeviceEnrollments(home, env);
  const credentialRefreshes = enrollments.map((enrollment) =>
    enrollmentRefreshState(enrollment, configs, home, env));
  const refreshForConfig = (cfg) => {
    const byInstance = cfg.instanceId
      ? credentialRefreshes.find((state) => state.instanceId === cfg.instanceId)
      : null;
    return byInstance || readCredentialRefreshState(cfg.connectionId, home, env) || null;
  };
  const defaultConnectionId = configs[0]?.connectionId || null;
  const pairings = configs.map((cfg) => ({
    connection_id: cfg.connectionId,
    instance_id: cfg.instanceId || null,
    server: cfg.server,
    is_default: cfg.connectionId === defaultConnectionId,
    credential_refresh: refreshForConfig(cfg),
  }));
  const selected = selectedConfig?.connectionId
    ? configs.find((cfg) => cfg.connectionId === selectedConfig.connectionId)
    : configs[0] || null;
  const credentialRefresh = (selected ? refreshForConfig(selected) : null)
    || credentialRefreshes[0] || null;
  return {
    pairings,
    enrollments: enrollments.map((record) => ({
      instance_id: record.instanceId || null,
      installation_id: record.installationId || null,
      connection_id: record.connectionId || null,
      server: record.server || null,
    })),
    credential_refreshes: credentialRefreshes,
    credential_refresh: credentialRefresh,
  };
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
