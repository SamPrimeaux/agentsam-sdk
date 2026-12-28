import os from 'node:os';
import { projectCryptographicAuthority } from '../remote-control/cryptographic-authority.js';
import readline from 'node:readline/promises';
import { studioRequest } from '../remote-control/studio-client.js';
import { setProviderCredential, ensureAgentEnvLoader, resolveProviderCredential, removeProviderCredential } from '../lib/provider-credentials.js';
import { usageError, processError } from '../errors/index.js';

function writeLine(write, value = '') { write(`${value}\n`); }

function addScopes(out, value) {
  for (const scope of String(value || '').split(',')) {
    const normalized = scope.trim();
    if (normalized && !out.scopes.includes(normalized)) out.scopes.push(normalized);
  }
}

function parseArgs(argv = []) {
  const out = {
    command: 'help', name: '', id: '', store: null, storeExplicit: false, activate: false,
    active: false, json: false, host: '', kind: 'account', clientType: '',
    subjectType: 'account', subjectId: '', permissions: '', expires: 'never',
    scopes: [], positionals: [], authorityMode: null,
  };
  const [command = 'help', ...rest] = argv;
  out.command = command;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--name') out.name = String(rest[++i] || '').trim();
    else if (arg === '--id') out.id = String(rest[++i] || '').trim();
    else if (arg === '--authority') out.authorityMode = String(rest[++i] || '');
    else if (arg === '--host') out.host = String(rest[++i] || '').trim();
    else if (arg === '--store') { out.store = String(rest[++i] || 'keychain').trim().toLowerCase(); out.storeExplicit = true; }
    else if (arg === '--kind') out.kind = String(rest[++i] || '').trim().toLowerCase();
    else if (arg === '--client-type') out.clientType = String(rest[++i] || '').trim().toLowerCase();
    else if (arg === '--subject-type') out.subjectType = String(rest[++i] || '').trim().toLowerCase();
    else if (arg === '--subject-id') out.subjectId = String(rest[++i] || '').trim();
    else if (arg === '--permissions') out.permissions = String(rest[++i] || '').trim().toLowerCase();
    else if (arg === '--expires' || arg === '--expiration') out.expires = String(rest[++i] || 'never').trim().toLowerCase();
    else if (arg === '--scope' || arg === '--scopes') addScopes(out, rest[++i]);
    else if (arg.startsWith('--scope=')) addScopes(out, arg.slice('--scope='.length));
    else if (arg.startsWith('--scopes=')) addScopes(out, arg.slice('--scopes='.length));
    else if (arg === '--activate') out.activate = true;
    else if (arg === '--active') out.active = true;
    else if (arg === '--json') out.json = true;
    else if (String(arg).startsWith('-')) throw usageError(`unexpected api-key argument: ${arg}`, { command: 'agentsam api-key' });
    else out.positionals.push(arg);
  }
  if (!out.id && out.positionals[0]) out.id = out.positionals[0];
  if (!out.name) {
    try { out.name = os.hostname() || 'this machine'; }
    catch { out.name = 'this machine'; }
  }
  if (out.store === 'print') out.store = 'none';
  if (out.store !== null && !['keychain', 'vault', 'none'].includes(out.store)) throw usageError('api-key store must be keychain, vault, or none', { command: 'agentsam api-key' });
  if (out.activate && out.store === 'none') throw usageError('api-key --activate requires a local store', { command: 'agentsam api-key' });
  if (!['account', 'service'].includes(out.kind)) throw usageError('api-key kind must be account or service', { command: 'agentsam api-key' });
  if (out.clientType && !['cli', 'ci', 'agent', 'integration'].includes(out.clientType)) throw usageError('api-key client type must be cli, ci, agent, or integration', { command: 'agentsam api-key' });
  if (!['account', 'repo', 'instance', 'connection'].includes(out.subjectType)) throw usageError('api-key subject type must be account, repo, instance, or connection', { command: 'agentsam api-key' });
  if (out.permissions && !['all', 'read-only', 'custom'].includes(out.permissions)) throw usageError('api-key permissions must be all, read-only, or custom', { command: 'agentsam api-key' });
  if (out.expires && !['never', '30d', '90d', '1y'].includes(out.expires)) throw usageError('api-key expiration must be never, 30d, 90d, or 1y', { command: 'agentsam api-key' });
  if (out.authorityMode != null && !['account','api-key','session'].includes(out.authorityMode)) throw usageError('api-key --authority requires account, api-key or session', { command: 'agentsam api-key' });
  if (out.authorityMode && !['scopes','capabilities'].includes(out.command)) throw usageError('credential administration uses its interactive session; --authority is for scope inspection', { command: 'agentsam api-key' });
  if (out.kind === 'account' && (out.subjectType !== 'account' || out.subjectId)) throw usageError('account credentials must use the account subject', { command: 'agentsam api-key' });
  if (out.kind === 'service' && out.subjectType !== 'account' && !out.subjectId && out.command === 'create') throw usageError('resource-bound service credentials require --subject-id', { command: 'agentsam api-key' });
  if (out.kind === 'service' && ['all', 'custom'].includes(out.permissions) && out.scopes.length === 0) throw usageError('service credentials require explicit --scope values; wildcard/all scopes are not permitted', { command: 'agentsam api-key' });
  if (!out.storeExplicit && out.command === 'create') out.store = out.activate ? 'keychain' : out.kind === 'service' ? 'none' : 'keychain';
  if (!out.storeExplicit && out.command === 'rotate') out.store = null;
  return out;
}

function requestStudio(path, method, body, parsed, options = {}) {
  const request = options.studioRequestImpl || studioRequest;
  return request(path, {
    method,
    ...(body !== undefined ? { body } : {}),
    env: options.env || process.env,
    home: options.home,
    fetchImpl: options.fetchImpl,
    authorityLoader: options.authorityLoader,
    authorityMode: parsed.authorityMode || 'session',
    hostOrigin: parsed.host || options.hostOrigin || '',
    root: options.root,
    signal: options.signal,
  });
}

function storeSecretLocally(secret, options = {}) {
  const store = String(options.store || 'keychain').toLowerCase();
  if (store === 'none') return { storage: 'none', source_command: null, os_keychain: false, local_vault: false };
  const provider = String(options.provider || 'agentsam');
  const result = setProviderCredential(provider, secret, {
    ...options,
    disableOsStore: store === 'vault' || options.disableOsStore === true,
    exportProfile: false,
    writeEnvProfile: false,
  });
  ensureAgentEnvLoader(options);
  return {
    storage: result.storage || 'local_vault',
    provider: result.provider,
    source_command: 'source ~/.agentsam/load-agent-env.sh',
    os_keychain: result.os_keychain === true,
    local_vault: result.local_vault === true,
  };
}

function storageLabel(storage, platform = process.platform) {
  if (storage === 'os_keychain') {
    if (platform === 'darwin') return 'macOS Keychain + encrypted local vault';
    if (platform === 'win32') return 'Windows Credential Manager + encrypted local vault';
    return 'OS credential store + encrypted local vault';
  }
  if (storage === 'local_vault') return 'encrypted local vault';
  return 'not stored';
}

async function askYesNo(question, options) {
  if (options.confirmImpl) return options.confirmImpl(question);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(`  ${question} [y/N] `)).trim()); }
  finally { rl.close(); }
}

function renderCreate(result) {
  const credential = result.credential || {};
  const isService = credential.kind === 'service';
  const lines = [
    '',
    `  ✓ AgentSam ${isService ? 'service' : 'account'} credential created`,
    '',
    `  Name        ${credential.name || ''}`,
    `  Prefix      ${credential.prefix || ''}`,
    `  Owner       ${credential.account_id || 'current account'}`,
    `  Subject     ${credential.subject_type || 'account'}${credential.subject_id ? ` · ${credential.subject_id}` : ''}`,
    `  Client      ${credential.client_type || (isService ? 'integration' : 'cli')}`,
    `  Authority   ${credential.authority_type || (isService ? 'service' : 'delegated')}`,
    `  Scopes      ${Array.isArray(credential.scopes) && credential.scopes.includes('*') ? 'All account capabilities' : (credential.scopes || []).join(', ') || 'None'}`,
    `  Storage     ${result.storage_label || 'not stored'}`,
    `  Environment ${credential.env || (isService ? 'AGENTSAM_BRIDGE_KEY' : 'AGENTSAM_API_KEY')}`,
    `  Status      active`,
    '',
  ];
  if (result.activated) {
    lines.push(`  ✓ ${credential.env || (isService ? 'AGENTSAM_BRIDGE_KEY' : 'AGENTSAM_API_KEY')} is stored for AgentSam commands`);
    lines.push('');
    lines.push('  source ~/.agentsam/load-agent-env.sh');
    if (!isService) lines.push('  agentsam whoami');
    lines.push('');
  } else if (result.secret_once) {
    lines.push('  Copy this key now. It cannot be displayed again.');
    lines.push(`  ${result.secret_once}`);
    lines.push('');
  }
  return lines.join('\n');
}

function renderScopes(rows = []) {
  const lines = ['', '  AgentSam · live scope catalog (not all granted)', ''];
  for (const row of rows) {
    const mutation = row.is_mutating ? 'write' : 'read';
    lines.push(`  ${String(row.capability_key || '').padEnd(38)} ${String(row.domain || '').padEnd(20)} ${mutation}`);
  }
  lines.push('');
  lines.push('  Create a restricted key with: agentsam api-key create --scope <capability>');
  lines.push('');
  return lines.join('\n');
}

export async function runApiKey(argv = [], options = {}) {
  const write = options.write || ((text) => process.stdout.write(text));
  const bridge = argv[0] === 'bridge';
  const parsed = parseArgs(bridge ? ['create', ...argv.slice(1), '--kind', 'service'] : argv);
  if (bridge && argv.includes('--kind')) throw usageError('api-key bridge always mints a service credential', { command: 'agentsam api-key' });
  if (bridge && !parsed.scopes.length) throw usageError('api-key bridge requires explicit --scope values', { command: 'agentsam api-key' });

  if (parsed.command === 'help' || parsed.command === '--help' || parsed.command === '-h') {
    writeLine(write, 'agentsam api-key create [--name <label>] [--kind account|service] [--client-type cli|ci|agent|integration]');
    writeLine(write, '  [--scope <capability>]... [--permissions all|read-only|custom] [--expires never|30d|90d|1y]');
    writeLine(write, '  [--subject-type account|repo|instance|connection] [--subject-id <resource_id>]');
    writeLine(write, '  [--store keychain|vault|none] [--activate] [--host <studio-origin>]');
    writeLine(write, '  Account credentials default to keychain; service credentials default to one-time display to avoid replacing the existing bridge slot.');
    writeLine(write, 'agentsam api-key scopes [--authority api-key|session|account] [--json]  # credential + live catalog');
    writeLine(write, 'agentsam api-key bridge --scope <capability> [--scope <capability>] --store keychain --activate');
    writeLine(write, '  Bridge credentials are scoped service credentials; they never replace AGENTSAM_API_KEY.');
    writeLine(write, '  Mint, rotate and revoke use the interactive administration session.');
    writeLine(write, '  Scope inspection includes ASRust authority and KMS readiness; KMS requires exact scopes, not wildcard grants.');
    writeLine(write, 'agentsam api-key list [--json]');
    writeLine(write, 'agentsam api-key rotate [--id <credential_id>|--active] [--store keychain]');
    writeLine(write, 'agentsam api-key revoke --id <credential_id>');
    return;
  }

  if (parsed.command === 'scopes' || parsed.command === 'capabilities') {
    const response = await requestStudio('/api/sdk/context?include=capabilities&probe=asrust', 'GET', undefined, { ...parsed, authorityMode: parsed.authorityMode || 'account' }, options);
    if (!response?.account_id || response.authenticated !== true) {
      throw processError('account_context_unverified', { command: 'agentsam api-key' });
    }
    if (parsed.authorityMode === 'api-key' && response.auth_type !== 'api_key') throw processError('account_credential_authority_unverified', { command: 'agentsam api-key' });
    const catalog = response.capability_catalog;
    const scopes = response.tokenPermissions || response.token_permissions || [];
    const result = { ok: catalog?.state === 'verified', account_id: response.account_id,
      auth_type: response.auth_type, tokenPermissions: scopes,
      catalog_state: catalog?.state || 'unavailable',
      capabilities: catalog?.capabilities || [],
      cryptographic_authority: projectCryptographicAuthority(response),
      note: 'Credential scopes are not resource grants, handler readiness, or execution approval.' };
    if (parsed.json) writeLine(write, JSON.stringify(result, null, 2));
    else {
      writeLine(write, '  Current credential scopes: ' + (scopes.join(', ') || '(none)'));
      const crypto = result.cryptographic_authority;
      writeLine(write, '  Credential authority: ' + crypto.source);
      writeLine(write, '  ASRust binding: ' + crypto.binding_state + ' · KMS: ' + crypto.kms_state + ' · operations unverified');
      writeLine(write, '  Exact KMS scopes: ' + (crypto.explicit_kms_scopes.join(', ') || '(none)'));
      if (!result.ok) writeLine(write, '  Live scope catalog unavailable. Update the selected AgentSam host; credential identity was verified.');
      else write(renderScopes(result.capabilities));
    }
    return result;
  }

  if (parsed.command === 'create') {
    // A person at a terminal gets asked before a second service key is minted or
    // the stored one replaced. Scripts, --json and explicit --store are unchanged.
    const ask = parsed.kind === 'service' && !parsed.storeExplicit && !parsed.activate && !parsed.json
      && (options.confirmImpl ? true : Boolean(process.stdin.isTTY && process.stdout.isTTY));
    let loaded = false;
    if (ask) {
      const current = resolveProviderCredential('agentsam:service', { ...options, home: options.home, env: options.env || process.env });
      loaded = Boolean(current?.configured && current.value);
      if (loaded && !(await askYesNo(`A service key is already set up here (${current.value.slice(0, 10)}…). Create another one?`, options))) {
        writeLine(write, '  Nothing created. Your current key is unchanged.');
        return { ok: true, cancelled: true };
      }
    }
    const permissions = parsed.permissions || (parsed.scopes.length ? 'custom' : parsed.kind === 'service' ? 'read-only' : 'all');
    const response = await requestStudio('/api/vault/credentials', 'POST', {
      kind: parsed.kind,
      name: parsed.name,
      client_type: parsed.clientType || (parsed.kind === 'service' ? 'integration' : 'cli'),
      subject_type: parsed.subjectType,
      ...(parsed.subjectId ? { subject_id: parsed.subjectId } : {}),
      ...(parsed.scopes.length ? { scopes: parsed.scopes } : {}),
      permissions,
      expiration: parsed.expires,
    }, parsed, options);
    const secret = response?.secret_once;
    if (!secret) throw processError('host_did_not_return_secret_once', { command: 'agentsam api-key' });

    let store = parsed.store || 'keychain';
    if (ask && await askYesNo(loaded ? 'Replace the key stored on this machine with the new one?' : 'Store the new key on this machine?', options)) store = 'keychain';
    const storage = storeSecretLocally(secret, { ...options, store });
    const activated = storage.storage !== 'none';
    const result = {
      ok: true,
      credential: response.credential,
      ...(activated ? {} : { secret_once: secret }),
      storage: storage.storage,
      storage_label: storageLabel(storage.storage, options.platform || process.platform),
      activated,
    };
    if (parsed.json) writeLine(write, JSON.stringify(result, null, 2));
    else write(renderCreate(result));
    return result;
  }

  if (parsed.command === 'list') {
    const response = await requestStudio('/api/vault/credentials', 'GET', undefined, parsed, options);
    const rows = response?.credentials || [];
    if (parsed.json) writeLine(write, JSON.stringify({ ok: true, credentials: rows }, null, 2));
    else {
      writeLine(write, '');
      writeLine(write, '  AgentSam credentials');
      if (!rows.length) writeLine(write, '  (none)');
      for (const row of rows) {
        const subject = `${row.subject_type || 'account'}:${row.subject_id || row.account_id || ''}`;
        const scopes = Array.isArray(row.scopes) && row.scopes.includes('*') ? 'all scopes' : `${(row.scopes || []).length} scopes`;
        writeLine(write, `  ${(row.name || row.id || '').padEnd(24)} ${(row.prefix || '').padEnd(14)} ${(row.status || 'unknown').padEnd(9)} ${subject} · ${row.client_type || ''} · ${scopes}`);
      }
      writeLine(write, '');
    }
    return { ok: true, credentials: rows };
  }

  if (parsed.command === 'rotate') {
    const listed = await requestStudio('/api/vault/credentials', 'GET', undefined, parsed, options);
    const rows = listed?.credentials || [];
    let target = parsed.id ? rows.find((row) => row.id === parsed.id) : null;
    if (parsed.active) {
      const env = options.env || process.env;
      const accountKey = resolveProviderCredential('agentsam', { ...options, home: options.home, env });
      const bridgeKey = resolveProviderCredential('agentsam:service', { ...options, home: options.home, env });
      const matches = rows.filter((row) => {
        if (row.status !== 'active') return false;
        const isService = row.kind === 'service' || row.authority_type === 'service' || String(row.prefix || '').startsWith('brk_');
        const local = isService ? bridgeKey : accountKey;
        const prefix = String(row.prefix || '').replace(/…+$/, '');
        return local?.configured && local.value && prefix && local.value.startsWith(prefix);
      });
      if (matches.length !== 1) throw usageError(matches.length ? 'active_local_credential_is_ambiguous; use --id' : 'no_active_local_credential_found; use --id', { command: 'agentsam api-key' });
      target = matches[0];
    }
    if (!target?.id) {
      if (parsed.id) throw processError('credential_not_found_for_current_account', { command: 'agentsam api-key' });
      throw usageError('api-key rotate requires --id <credential_id> or --active', { command: 'agentsam api-key' });
    }
    const isService = target.kind === 'service' || target.authority_type === 'service' || String(target.prefix || '').startsWith('brk_');
    const store = parsed.store || (isService ? 'none' : 'keychain');
    const response = await requestStudio(`/api/vault/credentials/${encodeURIComponent(target.id)}/rotate`, 'POST', {}, parsed, options);
    const secret = response?.secret_once;
    if (!secret) throw processError('host_did_not_return_secret_once', { command: 'agentsam api-key' });
    const storage = storeSecretLocally(secret, { ...options, store });
    const result = {
      ok: true,
      credential: response.credential,
      storage: storage.storage,
      storage_label: storageLabel(storage.storage, options.platform || process.platform),
      activated: storage.storage !== 'none',
      ...(storage.storage === 'none' ? { secret_once: secret } : {}),
    };
    if (parsed.json) writeLine(write, JSON.stringify(result, null, 2));
    else write(renderCreate(result));
    return result;
  }

  if (parsed.command === 'revoke') {
    if (!parsed.id) throw usageError('api-key revoke requires --id <credential_id>', { command: 'agentsam api-key' });
    const listed = await requestStudio('/api/vault/credentials', 'GET', undefined, parsed, options);
    const target = (listed?.credentials || []).find((row) => row.id === parsed.id);
    if (!target) throw processError('credential_not_found_for_current_account', { command: 'agentsam api-key' });
    const response = await requestStudio(`/api/vault/credentials/${encodeURIComponent(parsed.id)}`, 'DELETE', undefined, parsed, options);
    let localCredentialCleared = false;
    if (response?.ok) {
      const isService = target.kind === 'service' || target.authority_type === 'service' || String(target.prefix || '').startsWith('brk_');
      const provider = isService ? 'agentsam:service' : 'agentsam';
      const local = resolveProviderCredential(provider, { ...options, home: options.home, env: options.env || process.env });
      const prefix = String(target.prefix || '').replace(/…+$/, '');
      if (local?.configured && local.value && prefix && local.value.startsWith(prefix)) {
        removeProviderCredential(provider, { ...options, home: options.home, env: options.env || process.env });
        localCredentialCleared = true;
      }
    }
    const result = { ...response, local_credential_cleared: localCredentialCleared };
    if (parsed.json) writeLine(write, JSON.stringify(result, null, 2));
    else {
      writeLine(write, '');
      writeLine(write, response?.ok ? '  ✓ credential revoked' : '  revoke failed');
      if (localCredentialCleared) writeLine(write, '  ✓ matching local keychain/vault entry cleared');
      writeLine(write, '');
    }
    return result;
  }

  throw usageError(`unknown api-key command: ${parsed.command}`, { command: 'agentsam api-key' });
}
