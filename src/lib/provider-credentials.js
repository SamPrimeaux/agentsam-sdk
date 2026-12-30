import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLATFORM_ACCOUNT_ISSUER } from '../../packages/identity/src/contracts/auth-config.js';
import {
  getSecureProviderKey,
  setSecureProviderKey,
  deleteSecureProviderKey,
  hydrateSecureCredentials,
  hydratedCredentialSource,
} from '../security/local-vault.js';

export { hydrateSecureCredentials };

export const PROVIDER_CREDENTIALS = Object.freeze({
  openai: Object.freeze({ label: 'OpenAI', env: 'OPENAI_API_KEY', files: ['openai.env'], modelProvider: 'openai' }),
  meta: Object.freeze({ label: 'Meta Model API (Muse)', env: 'MODEL_API_KEY', envAliases: ['MUSE_API_KEY'], files: ['meta.env', 'muse.env'], legacyIds: ['muse'], modelProvider: 'meta' }),
  anthropic: Object.freeze({ label: 'Anthropic', env: 'ANTHROPIC_API_KEY', files: ['anthropic.env'], modelProvider: 'anthropic' }),
  gemini: Object.freeze({ label: 'Gemini', env: 'GEMINI_API_KEY', files: ['gemini.env'], modelProvider: 'gemini' }),
  cursor: Object.freeze({ label: 'Cursor', env: 'CURSOR_API_KEY', files: ['cursor.env'], modelProvider: 'cursor' }),
  xai: Object.freeze({ label: 'xAI', env: 'XAI_API_KEY', files: ['xai.env', 'grok.env'], modelProvider: 'xai' }),
  cloudflare: Object.freeze({
    label: 'Cloudflare',
    env: 'CLOUDFLARE_API_TOKEN',
    files: ['cloudflare.env'],
    modelProvider: 'cloudflare',
    accountEnv: ['CLOUDFLARE_ACCOUNT_ID'],
  }),
  agentsam: Object.freeze({
    providerId: 'agentsam',
    kind: 'account',
    label: 'AgentSam account',
    env: 'AGENTSAM_API_KEY',
    files: ['agentsam.env', 'inneranimalmedia.env'],
    legacyIds: ['inneranimalmedia'],
    tokenPrefix: 'aak_',
    platformCredential: true,
  }),
  // One provider (agentsam), two credential kinds. The slot id is only the local
  // storage key; reports always name the provider `agentsam` plus its kind.
  'agentsam:service': Object.freeze({
    providerId: 'agentsam',
    kind: 'service',
    label: 'AgentSam service key',
    env: 'AGENTSAM_BRIDGE_KEY',
    files: ['agentsam-service.env'],
    tokenPrefix: 'brk_',
    platformCredential: true,
  }),
});

const PROVIDER_ALIASES = Object.freeze({
  muse: 'meta',
  grok: 'xai',
  iam: 'agentsam',
  inneranimal: 'agentsam',
  inneranimalmedia: 'agentsam',
  'agentsam-api': 'agentsam',
  'agentsam:account': 'agentsam',
});

/** `agentsam` + a brk_ credential is the service kind; everything else is the account kind. */
function slotForCredential(provider, credential) {
  const id = normalizeProviderId(provider);
  if (id === 'agentsam' && clean(credential).startsWith('brk_')) return 'agentsam:service';
  return id;
}

function clean(value) { return value == null ? '' : String(value).trim(); }

export function normalizeProviderId(provider) {
  const id = clean(provider).toLowerCase();
  return PROVIDER_ALIASES[id] || id;
}

function normalizeCloudflareAccountId(value) {
  const id = clean(value);
  if (!id) return '';
  if (!/^[a-f0-9]{32}$/i.test(id)) throw new Error('invalid_cloudflare_account_id');
  return id;
}

function validateCredentialValue(spec, value) {
  const secret = clean(value);
  if (!secret) throw new Error('credential_required');
  if (/[\r\n\0]/.test(secret)) throw new Error('credential_must_be_single_line');
  if (spec.tokenPrefix && !secret.startsWith(spec.tokenPrefix)) {
    throw new Error(`credential_prefix_required:${spec.tokenPrefix}`);
  }
  return secret;
}

function homeDirectory(options = {}) {
  return path.resolve(clean(options.home) || clean(options.env?.HOME) || clean(options.env?.USERPROFILE) || os.homedir());
}

function parseEnvValue(source, variable) {
  for (const rawLine of String(source || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || match[1] !== variable) continue;
    let value = match[2].trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\([\\$`"])/g, '$1');
    else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return value;
  }
  return '';
}

function secureFile(filename) {
  const stat = fs.statSync(filename);
  if (!stat.isFile()) return { ok: false, error: 'not_a_file' };
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) return { ok: false, error: 'permissions_too_open' };
  return { ok: true, mode: stat.mode & 0o777 };
}

function firstEnvValue(source, names = []) {
  for (const name of names) {
    const value = clean(parseEnvValue(source, name));
    if (value) return value;
  }
  return '';
}

function firstRuntimeValue(env, names = []) {
  for (const name of names) {
    const value = clean(env?.[name]);
    if (value) return value;
  }
  return '';
}

function resolveProviderAccountId(spec, options = {}, env = options.env || process.env) {
  const names = spec?.accountEnv || [];
  if (!names.length) return '';
  const runtimeValue = firstRuntimeValue(env, names);
  if (runtimeValue) return runtimeValue;

  for (const secureId of [spec.provider, ...(spec.legacyIds || [])]) {
    try {
      const secure = getSecureProviderKey(secureId, { ...options, env });
      const accountId = clean(secure?.accountId);
      if (accountId) return accountId;
    } catch {
      /* Account identity is optional metadata; continue to the protected profile. */
    }
  }

  const dir = agentEnvDirectory({ ...options, env });
  for (const basename of spec.files || []) {
    const filename = path.join(dir, basename);
    if (!fs.existsSync(filename)) continue;
    try {
      if (!secureFile(filename).ok) continue;
      const accountId = firstEnvValue(fs.readFileSync(filename, 'utf8'), names);
      if (accountId) return accountId;
    } catch {
      /* A missing or unreadable profile cannot supply account identity. */
    }
  }
  return '';
}

function atomicWrite(filename, source, mode = 0o600) {
  const dir = path.dirname(filename);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
  const temp = `${filename}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, source, { mode });
  if (process.platform !== 'win32') fs.chmodSync(temp, mode);
  fs.renameSync(temp, filename);
  if (process.platform !== 'win32') fs.chmodSync(filename, mode);
}

function envLiteral(value) {
  const text = String(value ?? '');
  if (/['"\r\n\0]/.test(text)) throw new Error('credential_contains_unsupported_profile_character');
  return `"${text.replace(/[\\$`]/g, (ch) => `\\${ch}`)}"`;
}

export function agentEnvDirectory(options = {}) {
  return path.join(homeDirectory(options), '.agentsam', 'env.d');
}

export function agentEnvLoaderPath(options = {}) {
  return path.join(homeDirectory(options), '.agentsam', 'load-agent-env.sh');
}

export function ensureAgentEnvLoader(options = {}) {
  const filename = agentEnvLoaderPath(options);
  const source = `# AgentSam environment loader. Source this file; do not execute it.
# Credentials resolve from the OS keychain / local vault via \`agentsam env shell\`.
# Do not put plaintext secrets in this file.
if command -v agentsam >/dev/null 2>&1; then
  eval "$(agentsam env shell --profile default "$@")"
elif command -v agentsam-env >/dev/null 2>&1; then
  eval "$(agentsam-env shell --profile default "$@")"
else
  echo "agentsam CLI not found on PATH; cannot load AgentSam credentials" >&2
  return 1 2>/dev/null || exit 1
fi
`;
  atomicWrite(filename, source, 0o700);
  return filename;
}

function profileSource(provider, credential = '', options = {}) {
  const spec = providerCredentialSpec(provider);
  if (!spec) throw new Error(`unsupported_provider:${normalizeProviderId(provider)}`);
  const lines = [`# AgentSam ${spec.label} provider profile`];
  if (spec.provider === 'cloudflare') {
    lines.push('# CLOUDFLARE_ACCOUNT_ID is your Cloudflare account identifier; it is not a secret.');
    lines.push(`export CLOUDFLARE_ACCOUNT_ID=${envLiteral(normalizeCloudflareAccountId(options.accountId))}`);
  }
  lines.push(`export ${spec.env}=${envLiteral(credential)}`);
  return `${lines.join('\n')}\n`;
}

export function providerCredentialSpec(provider) {
  const id = normalizeProviderId(provider);
  const spec = PROVIDER_CREDENTIALS[id];
  return spec ? Object.freeze({ provider: id, ...spec }) : null;
}

export function ensureProviderEnvProfile(provider, options = {}) {
  const spec = providerCredentialSpec(provider);
  if (!spec) throw new Error(`unsupported_provider:${normalizeProviderId(provider)}`);
  const dir = agentEnvDirectory(options);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
  const filename = path.join(dir, spec.files[0]);
  let created = false;
  if (!fs.existsSync(filename)) {
    atomicWrite(filename, profileSource(spec.provider, '', options), 0o600);
    created = true;
  } else {
    const safety = secureFile(filename);
    if (!safety.ok) throw new Error(safety.error);
    if (process.platform !== 'win32') fs.chmodSync(filename, 0o600);
    if (spec.provider === 'cloudflare' && clean(options.accountId)) {
      const source = fs.readFileSync(filename, 'utf8');
      const current = firstEnvValue(source, spec.accountEnv || []);
      if (!current) {
        const accountId = normalizeCloudflareAccountId(options.accountId);
        const line = `export CLOUDFLARE_ACCOUNT_ID=${envLiteral(accountId)}`;
        const next = /^(?:export\s+)?CLOUDFLARE_ACCOUNT_ID=.*$/m.test(source)
          ? source.replace(/^(?:export\s+)?CLOUDFLARE_ACCOUNT_ID=.*$/m, line)
          : `${line}\n${source}`;
        atomicWrite(filename, next, 0o600);
      }
    }
  }
  const loader = ensureAgentEnvLoader(options);
  return Object.freeze({
    provider: spec.provider,
    file: filename,
    loader,
    created,
    source_command: `source ~/.agentsam/load-agent-env.sh ${spec.provider}`,
  });
}

export function setProviderCredential(provider, credential, options = {}) {
  const spec = providerCredentialSpec(slotForCredential(provider, credential));
  if (!spec) throw new Error(`unsupported_provider:${normalizeProviderId(provider)}`);
  const value = validateCredentialValue(spec, credential);
  const storage = setSecureProviderKey(spec.provider, { value, accountId: options.accountId }, options);
  let file = null;
  let loader = null;
  let sourceCommand = null;
  let exportError = null;
  if (options.exportProfile === true || options.writeEnvProfile === true) {
    try {
      const filename = path.join(agentEnvDirectory(options), spec.files[0]);
      atomicWrite(filename, profileSource(spec.provider, value, options), 0o600);
      file = filename;
      loader = ensureAgentEnvLoader(options);
      sourceCommand = `source ~/.agentsam/load-agent-env.sh ${spec.provider}`;
    } catch {
      // Explicit compatibility export is not the protected commit. Report its
      // failure independently instead of claiming that saving failed.
      exportError = 'plaintext_profile_export_failed';
    }
  }
  return Object.freeze({
    provider: spec.providerId || spec.provider,
    kind: spec.kind || null,
    slot: spec.provider,
    file,
    loader,
    source_command: sourceCommand,
    storage: 'local_vault',
    custody: storage.custody,
    export_error: exportError,
    os_keychain: storage?.os_keychain === true,
    local_vault: storage?.local_vault === true,
  });
}

/**
 * Exports a configured provider credential from the secure vault to a plaintext .env file.
 * This is an explicit opt-in action for operators who need to source credentials into external shells.
 * The standard AgentSam setup flows (interactive picker, models --setup, providers add)
 * intentionally do NOT invoke this, keeping the credential strictly inside the encrypted vault.
 */
export function exportProviderEnvProfile(provider, options = {}) {
  const spec = providerCredentialSpec(provider);
  if (!spec) throw new Error(`unsupported_provider:${normalizeProviderId(provider)}`);
  const resolved = resolveProviderCredential(spec.provider, options);
  if (!resolved.configured || !resolved.value) {
    throw new Error(`provider_not_configured:${spec.provider}`);
  }
  const filename = path.join(agentEnvDirectory(options), spec.files[0]);
  atomicWrite(filename, profileSource(spec.provider, resolved.value, { ...options, accountId: resolved.account_id }), 0o600);
  const loader = ensureAgentEnvLoader(options);
  return Object.freeze({
    provider: spec.provider,
    file: filename,
    loader,
    source_command: `source ~/.agentsam/load-agent-env.sh ${spec.provider}`,
  });
}

export function removeProviderCredential(provider, options = {}) {
  const spec = providerCredentialSpec(provider);
  if (!spec) throw new Error(`unsupported_provider:${normalizeProviderId(provider)}`);
  let removed = deleteSecureProviderKey(spec.provider, options);
  for (const legacyId of spec.legacyIds || []) {
    removed = deleteSecureProviderKey(legacyId, options) || removed;
  }
  const dir = agentEnvDirectory(options);
  for (const basename of spec.files) {
    const filename = path.join(dir, basename);
    if (!fs.existsSync(filename)) continue;
    const safety = secureFile(filename);
    if (!safety.ok) throw new Error(safety.error);
    fs.rmSync(filename, { force: true });
    removed = true;
  }
  return Object.freeze({ provider: spec.provider, removed });
}

export function resolveProviderCredential(provider, options = {}) {
  const spec = providerCredentialSpec(provider);
  if (!spec) return Object.freeze({ provider: normalizeProviderId(provider), configured: false, source: null, error: 'unsupported_provider', value: '' });
  const env = options.env || process.env;
  const accountIdFromEnv = firstRuntimeValue(env, spec.accountEnv || []);
  const envNames = [spec.env, ...(spec.envAliases || [])];
  const runtimeName = envNames.find((name) => clean(env?.[name]));
  const fromEnv = runtimeName ? clean(env[runtimeName]) : '';
  // AgentSam-issued credentials are explicit delegated authorities, unlike
  // machine-local BYOK provider preferences. Never substitute a possibly
  // broader persisted account/service key for a caller's chosen credential.
  if (spec.platformCredential && fromEnv) {
    const prefixError = spec.tokenPrefix && !fromEnv.startsWith(spec.tokenPrefix) ? 'credential_prefix_required:' + spec.tokenPrefix : null;
    return Object.freeze({ provider: spec.provider, configured: !prefixError, source: hydratedCredentialSource(env, runtimeName, fromEnv) || 'environment',
      env: runtimeName, file: null, error: prefixError, value: prefixError ? '' : fromEnv, account_id: null });
  }
  let secure = null;
  for (const secureId of [spec.provider, ...(spec.legacyIds || [])]) {
    try {
      secure = getSecureProviderKey(secureId, { ...options, modernOnly: Boolean(fromEnv) });
    } catch {
      return Object.freeze({ provider: spec.provider, configured: false, source: 'local_vault', env: spec.env, file: null, error: 'secure_credential_unavailable', value: '', account_id: null });
    }
    if (secure?.value) break;
  }
  const secureResult = () => {
    const val = clean(secure.value);
    const prefixError = spec.tokenPrefix && !val.startsWith(spec.tokenPrefix) ? 'credential_prefix_required:' + spec.tokenPrefix : null;
    return Object.freeze({
      provider: spec.provider, configured: !prefixError, source: secure.source || 'local_vault',
      env: spec.env, file: null, error: prefixError, value: prefixError ? '' : val,
      account_id: clean(secure.accountId) || null,
    });
  };
  // A committed protected credential is authoritative; an old exported shell
  // cannot silently shadow a newly verified rotation.
  if (secure?.value && secure.source !== 'legacy_local_vault') return secureResult();
  if (fromEnv) {
    const prefixError = spec.tokenPrefix && !fromEnv.startsWith(spec.tokenPrefix) ? 'credential_prefix_required:' + spec.tokenPrefix : null;
    return Object.freeze({
      provider: spec.provider, configured: !prefixError,
      source: hydratedCredentialSource(env, runtimeName, fromEnv) || 'environment',
      env: runtimeName || spec.env, file: null, error: prefixError,
      value: prefixError ? '' : fromEnv,
      account_id: accountIdFromEnv || resolveProviderAccountId(spec, options, env) || null,
    });
  }
  if (secure?.value) return secureResult();
  const accountIdFromSources = accountIdFromEnv;
  const dir = agentEnvDirectory({ ...options, env });
  let missingProfile = null;
  for (const basename of spec.files) {
    const filename = path.join(dir, basename);
    if (!fs.existsSync(filename)) continue;
    try {
      const safety = secureFile(filename);
      if (!safety.ok) {
        return Object.freeze({ provider: spec.provider, configured: false, source: 'agentsam_env_file', env: spec.env, file: filename, error: safety.error, value: '' });
      }
      const source = fs.readFileSync(filename, 'utf8');
      const envName = envNames.find((name) => clean(parseEnvValue(source, name))) || spec.env;
      const value = firstEnvValue(source, envNames);
      const accountId = accountIdFromSources || firstEnvValue(source, spec.accountEnv || []);
      const prefixError = spec.tokenPrefix && value && !value.startsWith(spec.tokenPrefix) ? 'credential_prefix_required:' + spec.tokenPrefix : null;
      if (value && !prefixError) {
        return Object.freeze({ provider: spec.provider, configured: true, source: 'agentsam_env_file', env: envName, file: filename, error: null, value, account_id: accountId || null });
      }
      if (prefixError) {
        return Object.freeze({ provider: spec.provider, configured: false, source: 'agentsam_env_file', env: envName, file: filename, error: prefixError, value: '' });
      }
      missingProfile = filename;
    } catch (error) {
      return Object.freeze({ provider: spec.provider, configured: false, source: 'agentsam_env_file', env: spec.env, file: filename, error: error?.message || String(error), value: '' });
    }
  }
  return Object.freeze({
    provider: spec.provider,
    configured: false,
    source: missingProfile ? 'agentsam_env_file' : null,
    env: spec.env,
    file: missingProfile,
    error: missingProfile ? 'credential_variable_missing' : null,
    value: '',
    account_id: accountIdFromSources || null,
  });
}

export function describeProviderCredential(provider, options = {}) {
  const resolved = resolveProviderCredential(provider, options);
  const spec = providerCredentialSpec(provider);
  return Object.freeze({
    provider: spec?.providerId || resolved.provider,
    kind: spec?.kind || null,
    slot: resolved.provider,
    label: spec?.label || resolved.provider,
    configured: resolved.configured,
    source: resolved.source,
    env: resolved.env || null,
    file: resolved.file || null,
    error: resolved.error || null,
    account_id: resolved.account_id || null,
  });
}

export function listProviderCredentialStatus(options = {}) {
  return Object.freeze(Object.keys(PROVIDER_CREDENTIALS).map((provider) => describeProviderCredential(provider, options)));
}

/**
 * Emit shell `export` lines for configured credentials from vault/keychain/env.
 * Bootstrap-safe: does not require AGENTSAM_API_KEY already present to resolve it.
 * Prefer vault/OS store over ambient env when `preferVault` is true (default for shell).
 */
export function renderEnvShellExports(options = {}) {
  const profile = clean(options.profile || 'default').toLowerCase();
  const wanted = Array.isArray(options.providers) && options.providers.length
    ? options.providers.map(normalizeProviderId).filter(Boolean)
    : profile === 'default'
      ? Object.keys(PROVIDER_CREDENTIALS)
      : profile.split(/[,\s]+/).map(normalizeProviderId).filter(Boolean);

  const lines = ['# AgentSam env shell — evaluated by: eval "$(agentsam env shell)"'];
  const emitted = [];

  for (const provider of wanted) {
    const spec = providerCredentialSpec(provider);
    if (!spec) continue;

    let resolved;
    if (options.preferVault !== false) {
      // Skip ambient process.env so a stale empty shell does not block keychain.
      const vaultOnly = { ...options, env: { ...(options.env || {}), [spec.env]: undefined } };
      if (spec.accountEnv) {
        for (const name of spec.accountEnv) vaultOnly.env[name] = undefined;
      }
      resolved = resolveProviderCredential(spec.provider, vaultOnly);
      if (!resolved.configured) {
        resolved = resolveProviderCredential(spec.provider, options);
      }
    } else {
      resolved = resolveProviderCredential(spec.provider, options);
    }

    if (!resolved.configured || !resolved.value) continue;
    lines.push(`export ${spec.env}=${envLiteral(resolved.value)}`);
    if (spec.provider === 'cloudflare' && resolved.account_id) {
      lines.push(`export CLOUDFLARE_ACCOUNT_ID=${envLiteral(resolved.account_id)}`);
    }
    emitted.push(spec.provider);
  }

  if (!emitted.length) {
    lines.push('# No AgentSam credentials configured. Run: agentsam api-key create --store keychain --activate');
  }

  // PLATFORM namespace — always emit so whoami/core client work after `source load-agent-env.sh`.
  // Not an APP host alias; Local Studio hosts live in agentsam.app.json hosts[].
  const issuer = clean(options.env?.IAM_OAUTH_ISSUER || process.env.IAM_OAUTH_ISSUER)
    || PLATFORM_ACCOUNT_ISSUER;
  lines.push(`export IAM_OAUTH_ISSUER=${envLiteral(issuer)}`);

  return Object.freeze({
    profile,
    providers: emitted,
    script: `${lines.join('\n')}\n`,
  });
}
