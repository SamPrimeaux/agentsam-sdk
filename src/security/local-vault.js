import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { normalizeProviderId, PROVIDER_CREDENTIALS } from '../lib/provider-credentials.js';

function homeDirectory(options = {}) {
  return path.resolve(
    options.home ||
    options.env?.HOME ||
    options.env?.USERPROFILE ||
    os.homedir()
  );
}

export function localVaultDirectory(options = {}) {
  return path.join(homeDirectory(options), '.agentsam', 'vault');
}

export function localVaultPath(options = {}) {
  return path.join(localVaultDirectory(options), 'credentials.enc');
}

export function localVaultSaltPath(options = {}) {
  return path.join(localVaultDirectory(options), '.salt');
}

function ensureVaultDirectory(options = {}) {
  const dir = localVaultDirectory(options);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      try { fs.chmodSync(dir, 0o700); } catch { /* ignore */ }
    }
  }
  return dir;
}

function getMachineFingerprint() {
  // os.userInfo() can throw ENOENT under a macOS user-hosted terminal
  // even when USER/USERNAME and the home directory remain available.
  // Preserve the existing username precedence and fallback on lookup errors.
  let username;
  try { username = os.userInfo?.()?.username; } catch { /* use environment below */ }
  const parts = [
    os.hostname(),
    username || process.env.USER || process.env.USERNAME || 'unknown-user',
    os.homedir(),
    process.arch,
    process.platform,
  ];
  return parts.join(':');
}

function deriveLegacyKey(options = {}) {
  const salt = fs.readFileSync(localVaultSaltPath(options));
  if (salt.length !== 32) throw new Error('legacy_vault_salt_invalid');
  return crypto.pbkdf2Sync(getMachineFingerprint(), salt, 100_000, 32, 'sha256');
}

function encryptAes256Gcm(plaintext, aad, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: encrypted.toString('hex'),
  };
}

function decryptAes256Gcm(payload, aad, key) {
  if (!payload?.iv || !payload?.tag || !payload?.data) return null;
  const iv = Buffer.from(payload.iv, 'hex');
  const tag = Buffer.from(payload.tag, 'hex');
  const data = Buffer.from(payload.data, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

// --------------------------------------------------------------------------
// OS Credential Store Adapters
// --------------------------------------------------------------------------

function osStoreReadDarwin(provider) {
  try {
    const res = spawnSync('/usr/bin/security', ['find-generic-password', '-a', `agentsam:${provider}`, '-s', 'agentsam', '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 12_000,
    });
    if (res.status === 0 && res.stdout) {
      const val = res.stdout.trim();
      if (val) return val;
    }
  } catch { /* fallback to local encrypted store */ }
  return null;
}

function osStoreWriteDarwin(provider, secret) {
  // security(1)'s interactive command stream accepts hexadecimal password data.
  // Feed it via an anonymous stdin pipe; never put the secret (or its encoding)
  // in process arguments, the shell, or terminal output. Verify readback below.
  try {
    const data = Buffer.from(secret, 'utf8');
    const input = Buffer.from(`add-generic-password -a agentsam:${provider} -s agentsam -X ${data.toString('hex')}${provider === 'vault-master-key-v2' ? '' : ' -U'}\n`);
    try {
      const res = spawnSync('/usr/bin/security', ['-i'], {
        input, stdio: ['pipe', 'ignore', 'ignore'], timeout: 12_000,
      });
      return res.status === 0 && osStoreReadDarwin(provider) === secret;
    } finally { data.fill(0); input.fill(0); }
  } catch { return false; }
}

function osStoreDeleteDarwin(provider) {
  try {
    const res = spawnSync('/usr/bin/security', ['delete-generic-password', '-a', `agentsam:${provider}`, '-s', 'agentsam'], {
      stdio: 'ignore',
    });
    return res.status === 0;
  } catch { return false; }
}

function osStoreReadWin32(provider, options = {}) {
  const file = path.join(localVaultDirectory(options), `${provider}.dpapi`);
  if (!fs.existsSync(file)) return null;
  try {
    const script = `
$bytes = [System.IO.File]::ReadAllBytes('${file.replace(/'/g, "''")}');
$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);
[System.Text.Encoding]::UTF8.GetString($dec);
`;
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 12_000,
    });
    if (res.status === 0 && res.stdout) {
      const val = res.stdout.trim();
      if (val) return val;
    }
  } catch { /* fallback */ }
  return null;
}

function osStoreWriteWin32(provider, secret, options = {}) {
  ensureVaultDirectory(options);
  const file = path.join(localVaultDirectory(options), `${provider}.dpapi`);
  if (provider === 'vault-master-key-v2' && fs.existsSync(file)) return false;
  const script = `
$ErrorActionPreference = 'Stop';
$bytes = [System.Convert]::FromBase64String([Console]::In.ReadToEnd());
$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);
[Console]::Out.Write([System.Convert]::ToBase64String($enc));
`;
  try {
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: Buffer.from(secret, 'utf8').toString('base64'), encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'], timeout: 12_000,
    });
    if (res.status !== 0 || !res.stdout?.trim()) return false;
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, Buffer.from(res.stdout.trim(), 'base64'), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, file);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    return osStoreReadWin32(provider, options) === secret;
  } catch { return false; }
}

function osStoreDeleteWin32(provider, options = {}) {
  const file = path.join(localVaultDirectory(options), `${provider}.dpapi`);
  if (fs.existsSync(file)) {
    try { fs.unlinkSync(file); return true; } catch { return false; }
  }
  return false;
}

function osStoreReadLinux(provider) {
  try {
    const res = spawnSync('secret-tool', ['lookup', 'service', 'agentsam', 'provider', provider], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 12_000,
    });
    if (res.status === 0 && res.stdout) {
      const val = res.stdout.trim();
      if (val) return val;
    }
  } catch { /* fallback */ }
  return null;
}

function osStoreWriteLinux(provider, secret) {
  try {
    const res = spawnSync('secret-tool', ['store', `--label=AgentSam ${provider}`, 'service', 'agentsam', 'provider', provider], {
      input: secret,
      encoding: 'utf8',
      stdio: ['pipe', 'ignore', 'ignore'], timeout: 12_000,
    });
    return res.status === 0 && osStoreReadLinux(provider) === secret;
  } catch { return false; }
}

function osStoreDeleteLinux(provider) {
  try {
    const res = spawnSync('secret-tool', ['clear', 'service', 'agentsam', 'provider', provider], {
      stdio: 'ignore',
    });
    return res.status === 0;
  } catch { return false; }
}

// --------------------------------------------------------------------------
// Encrypted Local File Store (AES-256-GCM)
// --------------------------------------------------------------------------

const ROOT_SLOT = 'vault-master-key-v2';

function assertSlot(provider) {
  const id = normalizeProviderId(provider);
  if (!/^[a-z0-9][a-z0-9:_-]{0,127}$/.test(id) || id === ROOT_SLOT || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('provider_slot_invalid');
  return id;
}

function osStoreEnabled(options) {
  // A custom state directory is not the current user's native credential
  // namespace. Tests and embedding hosts must supply their own protected key.
  return options.disableOsStore !== true && homeDirectory(options) === path.resolve(os.homedir());
}

function nativeRead(id, options) {
  if (!osStoreEnabled(options)) return null;
  if (process.platform === 'darwin') return osStoreReadDarwin(id);
  if (process.platform === 'win32') return osStoreReadWin32(id, options);
  if (process.platform === 'linux') return osStoreReadLinux(id);
  return null;
}

function nativeWrite(id, value, options) {
  if (!osStoreEnabled(options)) return false;
  if (process.platform === 'darwin') return osStoreWriteDarwin(id, value);
  if (process.platform === 'win32') return osStoreWriteWin32(id, value, options);
  if (process.platform === 'linux') return osStoreWriteLinux(id, value);
  return false;
}

function getVaultRoot(options, create = false) {
  // An embedding host may supply a 32-byte key obtained from its protected
  // custody adapter. It is never derived from environment or persisted here.
  if (options.localVaultKey !== undefined) {
    if (!Buffer.isBuffer(options.localVaultKey) || options.localVaultKey.length !== 32) {
      throw new Error('local_vault_protected_key_invalid');
    }
    return Buffer.from(options.localVaultKey);
  }
  const existing = nativeRead(ROOT_SLOT, options);
  if (existing) {
    if (!/^v2\.[a-f0-9]{64}$/.test(existing)) throw new Error('local_vault_protected_key_invalid');
    return Buffer.from(existing.slice(3), 'hex');
  }
  if (!create) throw new Error('local_vault_protected_key_unavailable');
  if (!osStoreEnabled(options)) throw new Error('local_vault_protected_key_unavailable');
  // Never replace an unreadable/missing root for a vault with existing v2 rows.
  // Creating a new root would irreversibly strand those credentials.
  if (Object.values(readEncryptedStore(options).secrets).some((row) => row.version === 2 && row.deleted !== true)) {
    throw new Error('local_vault_protected_key_unavailable');
  }
  const key = crypto.randomBytes(32);
  try {
    const encoded = `v2.${key.toString('hex')}`;
    if (!nativeWrite(ROOT_SLOT, encoded, options) || nativeRead(ROOT_SLOT, options) !== encoded) {
      throw new Error('local_vault_native_custody_unavailable');
    }
    return Buffer.from(key);
  } finally { key.fill(0); }
}

function readEncryptedStore(options = {}) {
  const encFile = localVaultPath(options);
  if (!fs.existsSync(encFile)) return { version: 2, secrets: {} };
  const parsed = JSON.parse(fs.readFileSync(encFile, 'utf8'));
  if (![1, 2].includes(parsed?.version) || !parsed.secrets || Array.isArray(parsed.secrets) || typeof parsed.secrets !== 'object') {
    throw new Error('local_vault_invalid');
  }
  return parsed;
}

// Lock changes to the existing vault, including native-root provisioning.
// An interrupted owner leaves an explicit recovery blocker, never a silent
// overwrite of another writer's credential or root key.
function withVaultLock(options, operation) {
  const dir = ensureVaultDirectory(options);
  const lock = path.join(dir, '.write.lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('local_vault_write_locked'); throw error; }
  try { return operation(); }
  finally {
    try { fs.closeSync(fd); } finally {
      // If cleanup is interrupted, subsequent writes fail closed on the lock.
      try { fs.unlinkSync(lock); } catch { /* no false failure after commit */ }
    }
  }
}

function writeEncryptedStore(store, options = {}, verify) {
  ensureVaultDirectory(options);
  const encFile = localVaultPath(options);
  const tempFile = `${encFile}.${crypto.randomUUID()}.tmp`;
  const json = JSON.stringify({ version: 2, updated_at: new Date().toISOString(), secrets: store.secrets }, null, 2);
  try {
    fs.writeFileSync(tempFile, json, { mode: 0o600, flag: 'wx' });
    if (process.platform !== 'win32') fs.chmodSync(tempFile, 0o600);
    // Authenticate the actual staged bytes before committing the rename.
    // A failed read or validation leaves the prior committed file untouched.
    if (verify) verify(JSON.parse(fs.readFileSync(tempFile, 'utf8')));
    fs.renameSync(tempFile, encFile);
  } finally { if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile); }
}

function decodeCredential(plaintext, source) {
  try {
    const parsed = JSON.parse(plaintext);
    if (parsed && typeof parsed === 'object' && typeof parsed.value === 'string' && parsed.value) {
      return { value: parsed.value, accountId: parsed.accountId || null, source };
    }
  } catch { /* legacy native items may contain a bare secret */ }
  return plaintext ? { value: plaintext, accountId: null, source } : null;
}

export function getSecureProviderKey(provider, options = {}) {
  const id = assertSlot(provider);
  const store = readEncryptedStore(options);
  const entry = Object.hasOwn(store.secrets, id) ? store.secrets[id] : null;
  // V2 records are authoritative. An unavailable key or failed authentication
  // is a hard error, never an excuse to return an older copy.
  if (entry?.version === 2) {
    if (entry.deleted === true) return null;
    const key = getVaultRoot(options);
    try {
      const plaintext = decryptAes256Gcm(entry, `provider:v2:${id}`, key);
      if (!plaintext) throw new Error('local_vault_decryption_failed');
      return decodeCredential(plaintext, 'local_vault');
    } catch { throw new Error('local_vault_decryption_failed'); }
    finally { key.fill(0); }
  }
  // For callers with an explicit ambient compatibility credential, check
  // only V2 before using that credential; do not open legacy native stores.
  if (options.modernOnly === true) return null;
  // Legacy native entries remain readable; new writes use only the V2 vault.
  const native = nativeRead(id, options);
  if (native) return decodeCredential(native, 'os_keychain');
  if (!entry) return null;
  if (entry.version !== undefined && entry.version !== 1) throw new Error('local_vault_entry_version_unsupported');
  const key = deriveLegacyKey(options);
  try {
    return decodeCredential(decryptAes256Gcm(entry, `provider:${id}`, key), 'legacy_local_vault');
  } catch { throw new Error('legacy_vault_decryption_failed'); }
  finally { key.fill(0); }
}

export function setSecureProviderKey(provider, credential, options = {}) {
  const id = assertSlot(provider);
  const value = String(typeof credential === 'object' && credential !== null
    ? credential.value || credential.secret || '' : credential || '').trim();
  const accountId = (typeof credential === 'object' && credential !== null ? credential.accountId : options.accountId) || null;
  if (!value) throw new Error('credential_value_required');
  const payload = JSON.stringify({ value, accountId });
  return withVaultLock(options, () => {
    const store = readEncryptedStore(options);
    const key = getVaultRoot(options, true);
    try {
      const aad = `provider:v2:${id}`;
      const encrypted = encryptAes256Gcm(payload, aad, key);
      if (decryptAes256Gcm(encrypted, aad, key) !== payload) throw new Error('local_vault_verification_failed');
      store.secrets[id] = { ...encrypted, version: 2, updated_at: new Date().toISOString() };
      writeEncryptedStore(store, options, (staged) => {
        if (decryptAes256Gcm(staged.secrets[id], aad, key) !== payload) throw new Error('local_vault_staged_readback_failed');
      });
      return {
        provider: id, stored: true, local_vault: true, os_keychain: options.localVaultKey === undefined,
        custody: options.localVaultKey === undefined ? 'native_protected_root' : 'host_provided_protected_root',
      };
    } finally { key.fill(0); }
  });
}

export function deleteSecureProviderKey(provider, options = {}) {
  const id = assertSlot(provider);
  return withVaultLock(options, () => {
    const store = readEncryptedStore(options);
    // Legacy native entries cannot be allowed to re-emerge after removal;
    // erase them before deleting the only V2 record, preserving it on failure.
    let nativeRemoved = false;
    if (nativeRead(id, options)) {
      if (process.platform === 'darwin') nativeRemoved = osStoreDeleteDarwin(id);
      else if (process.platform === 'win32') nativeRemoved = osStoreDeleteWin32(id, options);
      else if (process.platform === 'linux') nativeRemoved = osStoreDeleteLinux(id);
      if (!nativeRemoved) throw new Error('native_credential_removal_failed');
    }
    if (Object.hasOwn(store.secrets, id) && store.secrets[id].deleted !== true) {
      store.secrets[id] = { version: 2, deleted: true, updated_at: new Date().toISOString() };
      writeEncryptedStore(store, options);
      return true;
    }
    return nativeRemoved;
  });
}

export function listSecureConfiguredProviders(options = {}) {
  return Object.entries(readEncryptedStore(options).secrets).filter(([, row]) => row.deleted !== true).map(([id]) => id);
}

/**
 * Hydrates environment variables from the secure vault for any unconfigured providers.
 * Loads into `env` (defaults to process.env).
 */
const hydratedSources = new WeakMap();
export function hydratedCredentialSource(env, name, value) {
  const entry = hydratedSources.get(env)?.get(name);
  return entry?.digest === crypto.createHash('sha256').update(value).digest('hex') ? entry.source : null;
}

export function hydrateSecureCredentials(env = process.env, options = {}) {
  const hydrated = [];
  const sources = hydratedSources.get(env) || new Map();
  hydratedSources.set(env, sources);
  for (const [providerId, spec] of Object.entries(PROVIDER_CREDENTIALS)) {
    if (options.providers && !options.providers.includes(providerId)) continue;
    if (env[spec.env]) continue;
    try {
      const cred = getSecureProviderKey(providerId, options);
      if (cred?.value) {
        env[spec.env] = cred.value;
        sources.set(spec.env, { source: cred.source, digest: crypto.createHash('sha256').update(cred.value).digest('hex') });
        if (providerId === 'cloudflare' && cred.accountId) {
          if (!env.CLOUDFLARE_ACCOUNT_ID) env.CLOUDFLARE_ACCOUNT_ID = cred.accountId;
        }
        hydrated.push(providerId);
      }
    } catch {
      // best-effort
    }
  }
  return hydrated;
}
