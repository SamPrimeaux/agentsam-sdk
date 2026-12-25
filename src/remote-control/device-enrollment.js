/**
 * Client device enrollment (Slice 2): generate/prove the device key and
 * register it with the account, so this computer holds a per-device
 * installation + key instead of only a bearer pairing credential.
 *
 * Key custody, in order:
 *   1. Slice 4 native helper (Secure Enclave, else non-exportable
 *      Keychain) over its JSON-lines IPC — the private key never leaves
 *      the helper; this process only ever sees the public JWK, the
 *      RFC 7638 thumbprint, storageClass, and signatures.
 *   2. Explicit file fallback, ONLY when the user opts in
 *      (`allowFileKey` / `--allow-file-key`): a P-256 key in a 0600 file
 *      under ~/.agentsam, reported to the server as storage_class=file
 *      with a visible warning. Headless Linux/Docker lanes use this.
 * Never a silent downgrade: helper unavailable + no opt-in = refusal
 * with guidance, not a quiet file key.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { studioRequest } from './studio-client.js';
import { listMachineConfigs } from './machine-connection.js';

export const DEVICE_ENROLLMENT_SCHEMA = 'agentsam.device-enrollment.v1';

function agentsamHome(home = os.homedir(), env = process.env) {
  const override = String(env?.AGENTSAM_HOME || '').trim();
  return override ? path.resolve(override) : path.join(path.resolve(String(home || os.homedir())), '.agentsam');
}

// One hardware may hold several instances (accounts/connections); each
// instance/device installation gets its OWN key material and enrollment
// record. Sharing one keypair across installations makes compromise of
// one compromise both and provenance ambiguous (live-proven 2026-12-24:
// tinst_iam_tunnel and tinst_sams_imac enrolled with the same thumbprint).
function instanceScope(instanceId) {
  const clean = String(instanceId || '').trim();
  return clean ? clean.replace(/[^A-Za-z0-9._-]/g, '_') : null;
}

export function deviceEnrollmentPath(home = os.homedir(), env = process.env, instanceId = null) {
  const scope = instanceScope(instanceId);
  return scope
    ? path.join(agentsamHome(home, env), 'remote-controller', 'device-enrollments', `${scope}.json`)
    : path.join(agentsamHome(home, env), 'remote-controller', 'device-enrollment.json');
}

export function deviceFileKeyPath(home = os.homedir(), env = process.env, instanceId = null) {
  const scope = instanceScope(instanceId);
  return scope
    ? path.join(agentsamHome(home, env), 'remote-controller', 'device-keys', `${scope}.pem`)
    : path.join(agentsamHome(home, env), 'remote-controller', 'device-key.pem');
}

/** Helper key label: per-instance so Enclave/Keychain keys never share. */
export function deviceKeyLabel(instanceId = null) {
  const scope = instanceScope(instanceId);
  return scope ? `instance:${scope}` : null;
}

function writePrivateJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

export function readDeviceEnrollment(home = os.homedir(), env = process.env, instanceId = null) {
  const candidates = instanceId
    ? [deviceEnrollmentPath(home, env, instanceId), deviceEnrollmentPath(home, env)]
    : [deviceEnrollmentPath(home, env)];
  for (const file of candidates) {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (value?.schema !== DEVICE_ENROLLMENT_SCHEMA) continue;
      // A legacy global record only speaks for the instance it names.
      if (instanceId && value.instanceId && value.instanceId !== instanceId) continue;
      return value;
    } catch { /* try next */ }
  }
  return null;
}

/** Every enrollment record on this computer, scoped records first; a legacy
 * global record is included only when no scoped record names its instance. */
export function listDeviceEnrollments(home = os.homedir(), env = process.env) {
  const records = [];
  const dir = path.join(agentsamHome(home, env), 'remote-controller', 'device-enrollments');
  try {
    for (const name of fs.readdirSync(dir).sort()) {
      if (!name.endsWith('.json')) continue;
      try {
        const value = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (value?.schema === DEVICE_ENROLLMENT_SCHEMA) records.push(value);
      } catch { /* unreadable record is not an enrollment */ }
    }
  } catch { /* no enrollments directory yet */ }
  const legacy = readDeviceEnrollment(home, env);
  if (legacy && !records.some((record) => record.instanceId && record.instanceId === legacy.instanceId)) {
    records.push(legacy);
  }
  return records;
}

/** Backfill fields learned after enrollment (server, connectionId) without
 * touching key identity. Returns the updated record, or null if none. */
export function updateDeviceEnrollment(instanceId, patch = {}, home = os.homedir(), env = process.env) {
  const existing = readDeviceEnrollment(home, env, instanceId);
  if (!existing || (existing.instanceId && existing.instanceId !== instanceId)) return null;
  const record = { ...existing, ...patch, instanceId: existing.instanceId || instanceId };
  writePrivateJson(deviceEnrollmentPath(home, env, record.instanceId), record);
  return record;
}

/** Where the staged helper lives inside AgentSam.app; env overrides. */
export function defaultHelperPath(env = process.env) {
  const override = String(env?.AGENTSAM_RC_HELPER || '').trim();
  if (override) return override;
  if (process.platform === 'darwin') {
    return '/Applications/AgentSam.app/Contents/MacOS/agentsam-rc-helper';
  }
  return null;
}

const HELPER_REQUEST_ID = 'enroll';

/**
 * One JSON-lines request to the native helper. Resolves null when the
 * helper binary is absent/unrunnable (caller decides fallback policy);
 * rejects only on a helper-reported error for an allowlisted command.
 */
export function helperRequest(command, fields = {}, { helperPath, env = process.env, timeoutMs = 10_000 } = {}) {
  const binary = helperPath || defaultHelperPath(env);
  if (!binary) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      resolve(null);
      return;
    }
    let stdout = '';
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* already gone */ }
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    child.on('error', () => finish(null));
    // The helper prints an id-less `ready` line before it reads anything, and
    // a chunk may end mid-line: buffer, then settle on the line answering this
    // request. Anything else (ready, other ids) is skipped, never trusted.
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      let newline;
      while ((newline = stdout.indexOf('\n')) !== -1) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (!line) continue;
        let parsed;
        try { parsed = JSON.parse(line); } catch { finish(null); return; }
        // An id-less ok:false is the helper's protocol error for our one request.
        if (parsed?.id !== HELPER_REQUEST_ID && !(parsed?.id === undefined && parsed?.ok === false)) continue;
        if (parsed.ok) finish(parsed);
        else finish(null, Object.assign(
          new Error(`agentsam-rc-helper ${command} failed: ${parsed?.error || 'unknown'}`),
          { code: 'device_helper_failed', storageClass: parsed?.storageClass || 'unavailable' },
        ));
        return;
      }
    });
    child.stdin.end(`${JSON.stringify({ v: 1, id: HELPER_REQUEST_ID, command, ...fields })}\n`);
  });
}

function base64Url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

/**
 * Explicit-opt-in file key. Existing file is reused (rotation/recovery
 * pass `regenerate`); permissions are enforced on every load.
 */
export function ensureFileKey({ home = os.homedir(), env = process.env, regenerate = false, instanceId = null } = {}) {
  const file = deviceFileKeyPath(home, env, instanceId);
  // Legacy migration: a pre-scoping global key is adopted ONLY by the
  // instance its enrollment record names; never silently reused for a
  // different instance (that was the shared-thumbprint flaw).
  if (instanceId && !regenerate && !fs.existsSync(file)) {
    const legacy = deviceFileKeyPath(home, env);
    const legacyRecord = readDeviceEnrollment(home, env);
    if (fs.existsSync(legacy) && legacyRecord?.instanceId === instanceId) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.renameSync(legacy, file);
      try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    }
  }
  let privateKey = null;
  if (!regenerate && fs.existsSync(file)) {
    const stat = fs.statSync(file);
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      throw Object.assign(
        new Error(`Device key file ${file} is readable by others; refusing to use it. chmod 600 it or delete it and re-enroll.`),
        { code: 'device_file_key_permissions' },
      );
    }
    privateKey = crypto.createPrivateKey(fs.readFileSync(file, 'utf8'));
  } else {
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    privateKey = pair.privateKey;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(temporary, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.renameSync(temporary, file);
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  }
  const jwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  return {
    storageClass: 'file',
    publicKeyJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
    sign: async (payload) => base64Url(crypto.sign('sha256', Buffer.from(payload), {
      key: privateKey, dsaEncoding: 'ieee-p1363',
    })),
  };
}

/**
 * Resolve the signing key: helper first, file only on explicit opt-in.
 * Returns { storageClass, publicKeyJwk, thumbprint?, sign(payload) }.
 */
export async function resolveDeviceSigner({
  home = os.homedir(), env = process.env, allowFileKey = false, instanceId = null,
  helperPath, helperRequestImpl = helperRequest, regenerateFileKey = false,
} = {}) {
  const keyLabel = deviceKeyLabel(instanceId);
  const ensured = await helperRequestImpl('key.ensure', keyLabel ? { keyLabel } : {}, { helperPath, env }).catch((error) => {
    if (error?.code === 'device_helper_failed' && error.storageClass === 'unavailable') return null;
    throw error;
  });
  if (ensured?.publicKeyJWK && ['secure_enclave', 'keychain'].includes(ensured.storageClass)) {
    return {
      storageClass: ensured.storageClass,
      publicKeyJwk: typeof ensured.publicKeyJWK === 'string'
        ? JSON.parse(ensured.publicKeyJWK) : ensured.publicKeyJWK,
      thumbprint: ensured.thumbprint || null,
      sign: async (payload) => {
        const signed = await helperRequestImpl('key.sign', { payload: base64Url(Buffer.from(payload)), ...(keyLabel ? { keyLabel } : {}) }, { helperPath, env });
        if (!signed?.signatureBase64URL && !signed?.signature) {
          throw Object.assign(new Error('agentsam-rc-helper did not return a signature.'), { code: 'device_helper_failed' });
        }
        return signed.signatureBase64URL || signed.signature;
      },
    };
  }
  if (!allowFileKey) {
    throw Object.assign(
      new Error(
        'No native device-key helper is available on this computer, and file-backed keys are never created silently. '
        + 'Install/open AgentSam.app (which carries the helper), or explicitly opt in with --allow-file-key '
        + '(headless/Docker lanes; the key is a 0600 file and the server records storage_class=file).',
      ),
      { code: 'device_key_helper_unavailable' },
    );
  }
  return ensureFileKey({ home, env, regenerate: regenerateFileKey, instanceId });
}

/**
 * Full enrollment: key -> begin -> sign PoP payload -> activate.
 * Authorization is the signed-in account session by default, or a
 * Decision-D enrollment `code` (bound server-side to account+instance+
 * connection; instanceId is then server-derived). Adoption of an existing
 * pairing passes its instanceId and preserves IDs/live credentials.
 */
export async function enrollDevice({
  home = os.homedir(), env = process.env, instanceId = null, code = null,
  scopes = null, mode = 'enroll', label = null, allowFileKey = false,
  server = null, connectionId = null,
  helperPath, helperRequestImpl, requestImpl = studioRequest, write = () => {},
} = {}) {
  // The record must be able to find its way back to the mint endpoint even
  // when this instance has no local pairing config: store the host origin
  // used and, when a matching pairing config is known, its connectionId.
  // Explicit values win; otherwise the matching pairing config answers.
  const locate = (recordInstanceId) => {
    const matching = recordInstanceId
      ? listMachineConfigs(home, env).find((cfg) => cfg.instanceId === recordInstanceId)
      : null;
    return {
      server: String(server || matching?.server || '').replace(/\/+$/, '') || null,
      connectionId: connectionId || matching?.connectionId || null,
    };
  };
  const signer = await resolveDeviceSigner({
    home, env, allowFileKey, helperPath, helperRequestImpl, instanceId,
    regenerateFileKey: mode === 'recover',
  });
  if (signer.storageClass === 'file') {
    write('Warning: using an explicit file-backed device key (0600). '
      + 'The server records storage_class=file; this is weaker than Secure Enclave/Keychain custody.');
  }
  const request = (pathname, options) => requestImpl(pathname, { home, env, ...options });
  const begun = await request('/api/machines/device-enrollment/begin', {
    method: 'POST',
    authorityMode: code ? 'account' : 'session',
    body: {
      ...(code ? { code } : {}),
      ...(instanceId ? { instanceId } : {}),
      mode,
      ...(scopes ? { scopes } : {}),
      ...(label ? { label } : {}),
      storageClass: signer.storageClass,
      publicKeyJwk: signer.publicKeyJwk,
    },
  });
  if (begun.state === 'active' && begun.alreadyEnrolled) {
    const record = {
      schema: DEVICE_ENROLLMENT_SCHEMA, installationId: begun.installationId,
      keyId: begun.keyId, instanceId: instanceId || null, thumbprint: begun.thumbprint,
      storageClass: signer.storageClass, scopes: begun.scopes || [],
      ...locate(instanceId || null),
      enrolledAt: new Date().toISOString(),
    };
    writePrivateJson(deviceEnrollmentPath(home, env, record.instanceId), record);
    return { ...record, alreadyEnrolled: true };
  }
  const signature = await signer.sign(begun.popPayload);
  const activated = await request('/api/machines/device-enrollment/activate', {
    method: 'POST',
    authorityMode: code ? 'account' : 'session',
    body: { keyId: begun.keyId, popPayload: begun.popPayload, signature },
  });
  const record = {
    schema: DEVICE_ENROLLMENT_SCHEMA, installationId: activated.installationId,
    keyId: activated.keyId, instanceId: activated.instanceId,
    thumbprint: activated.thumbprint, storageClass: activated.storageClass,
    scopes: begun.scopes || [], ...locate(activated.instanceId),
    enrolledAt: new Date().toISOString(),
  };
  writePrivateJson(deviceEnrollmentPath(home, env, record.instanceId), record);
  return record;
}
