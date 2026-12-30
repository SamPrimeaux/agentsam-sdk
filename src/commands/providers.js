import {
  cancel,
  confirm,
  intro,
  isCancel,
  multiselect,
  outro,
  password,
  select,
  spinner,
  text,
} from '@clack/prompts';
import { studioRequest } from '../remote-control/studio-client.js';
import {
  PROVIDER_CREDENTIALS,
  describeProviderCredential,
  exportProviderEnvProfile,
  listProviderCredentialStatus,
  normalizeProviderId,
  providerCredentialSpec,
  removeProviderCredential,
  resolveProviderCredential,
  setProviderCredential,
} from '../lib/provider-credentials.js';
import { discoverProviderModels } from '../models/discovery.js';

const PROVIDER_ORDER = Object.freeze([
  'openai',
  'meta',
  'anthropic',
  'gemini',
  'cursor',
  'xai',
  'cloudflare',
  'agentsam',
]);

function clean(value) { return value == null ? '' : String(value).trim(); }
function writeLine(write, value = '') { write(`${value}\n`); }
function safeError(error, secret) {
  const message = String(error?.message || error || 'unknown');
  return secret ? message.replaceAll(secret, '[redacted]') : message;
}

export function providerChoices(options = {}) {
  const statuses = new Map(listProviderCredentialStatus(options).map((row) => [row.slot || row.provider, row]));
  return PROVIDER_ORDER.map((provider) => {
    const spec = providerCredentialSpec(provider);
    const status = statuses.get(provider);
    return {
      value: provider,
      label: spec?.label || provider,
      hint: status?.configured
        ? `configured · ${status.source || 'runtime'}`
        : status?.error ? `blocked · ${status.error}` : spec?.env || '',
    };
  });
}

async function verifyAgentSam(credential, options = {}) {
  if (!credential?.configured || !credential?.value) {
    return { attempted: false, ok: false, error: credential?.error || 'credential unavailable', models: [] };
  }
  try {
    const loader = options.iamContextLoader || ((token) => studioRequest('/api/sdk/context', { env: options.env, home: options.home, hostOrigin: options.hostOrigin, fetchImpl: options.fetchImpl, authorityMode: 'api-key', authorityLoader: async () => ({ value: token, kind: 'agentsam_api_key', source: 'explicit' }) }));
    const context = await loader(credential.value);
    if (context?.authenticated === false || context?.ok === false || (!options.iamContextLoader && context?.authenticated !== true)) throw new Error('account_context_unverified');
    return {
      attempted: true,
      ok: true,
      error: null,
      models: [],
      identity: {
        user_id: context?.user_id || null,
        account_id: context?.account_id || null,
        email: context?.email || context?.user?.email || null,
      },
    };
  } catch (error) {
    return { attempted: true, ok: false, error: safeError(error, credential.value), models: [] };
  }
}

export async function verifyProviderCredential(provider, options = {}) {
  const id = normalizeProviderId(provider);
  const credential = resolveProviderCredential(id, options);
  if (id === 'agentsam') return verifyAgentSam(credential, options);
  if (id === 'agentsam:service') return { attempted: false, ok: false, error: 'service_credentials_require_a_scoped_resource_probe', models: [] };
  if (!credential.configured) {
    return { attempted: false, ok: false, error: credential.error || 'credential unavailable', models: [] };
  }
  const result = await discoverProviderModels(id, credential, { fetchImpl: options.fetchImpl || fetch });
  return { ...result, error: result.error ? safeError(result.error, credential.value) : null };
}

export async function collectProviderStatus(options = {}) {
  const rows = listProviderCredentialStatus(options);
  if (options.verify !== true) {
    return rows.map((row) => ({ ...row, verification: null }));
  }
  const verified = await Promise.all(rows.map(async (row) => {
    if (!row.configured) return { ...row, verification: null };
    const verification = await verifyProviderCredential(row.slot || row.provider, options);
    return {
      ...row,
      verification: {
        attempted: verification.attempted === true,
        ok: verification.ok === true,
        error: verification.error || null,
        model_count: Array.isArray(verification.models) ? verification.models.length : 0,
      },
    };
  }));
  return verified;
}

export function renderProviderStatus(rows = []) {
  const lines = ['', '  Agent Sam · providers', ''];
  for (const row of rows) {
    const state = row.configured ? `configured · ${row.source || 'source unknown'}` : row.error ? `blocked (${row.error})` : 'not configured';
    let verification = '';
    if (row.verification) {
      verification = row.verification.ok
        ? ` · verified${row.verification.model_count ? ` · ${row.verification.model_count} models` : ''}`
        : row.verification.attempted ? ` · verify failed: ${row.verification.error || 'unknown'}` : ` · unverified: ${row.verification.error || 'probe not attempted'}`;
    }
    lines.push(`  ${String(row.label || row.provider).padEnd(18)} ${state}${verification}`);
  }
  lines.push('');
  lines.push('  Machine-local credentials; the account Vault uses a separate authenticated settings surface.');
  lines.push('  Storage sources are shown above; configured does not mean verified.');
  lines.push('  New local vault writes require a protected cryptographic root; legacy and environment sources are not proof of secure custody.');
  lines.push('  Optional export for non-AgentSam shells: agentsam providers export <provider>');
  lines.push('');
  return lines.join('\n');
}

export async function validateAndSaveProviderCredential(provider, secret, options = {}) {
  const id = normalizeProviderId(provider);
  const spec = providerCredentialSpec(id);
  if (!spec) throw new Error(`unsupported_provider:${id}`);
  const cleanSecret = clean(secret);
  if (!cleanSecret) return { attempted: false, ok: false, error: 'Credential is required', models: [] };
  if (spec.tokenPrefix && !cleanSecret.startsWith(spec.tokenPrefix)) {
    return { attempted: false, ok: false, error: `Expected ${spec.tokenPrefix}…`, models: [] };
  }

  const accountId = clean(options.accountId || (id === 'cloudflare' ? (options.env || process.env).CLOUDFLARE_ACCOUNT_ID : ''));
  if (id === 'cloudflare' && !/^[a-f0-9]{32}$/i.test(accountId)) {
    return { attempted: false, ok: false, error: 'Valid 32-character Cloudflare account ID is required', models: [] };
  }

  const tempCredential = {
    provider: id,
    configured: true,
    value: cleanSecret,
    account_id: accountId || null,
  };

  let verification;
  if (id === 'agentsam') {
    verification = await verifyAgentSam(tempCredential, options);
  } else {
    verification = await discoverProviderModels(id, tempCredential, { fetchImpl: options.fetchImpl || fetch });
  }

  if (!verification.ok) {
    return {
      attempted: true,
      ok: false,
      error: safeError(verification.error || 'Provider verification failed', cleanSecret),
      models: [],
      saved: false,
    };
  }

  // Verify, then atomically replace. Never remove the previous credential
  // while prompting or verifying. On custody failure leave the old row intact.
  let storage;
  try {
    storage = setProviderCredential(id, cleanSecret, {
      ...options, accountId, writeEnvProfile: options.writeEnvProfile === true,
    });
  } catch (error) {
    return { attempted: true, ok: false, error: safeError(error, cleanSecret), models: [], saved: false, verification_ok: true };
  }

  return {
    attempted: true,
    ok: true,
    error: null,
    models: verification.models || [],
    model_count: verification.models?.length || 0,
    identity: verification.identity || null,
    saved: true, storage: storage.storage, custody: storage.custody, exported: Boolean(storage.file), export_error: storage.export_error,
  };
}

export async function promptAndConfigureProvider(provider, options = {}) {
  const id = normalizeProviderId(provider);
  const spec = providerCredentialSpec(id);
  if (!spec) throw new Error(`unsupported_provider:${id}`);
  if (!options.passwordImpl && !(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error('protected_credential_input_requires_tty');
  }
  const promptPassword = options.passwordImpl || password;
  const promptText = options.textImpl || text;
  const secret = await promptPassword({
    message: `${spec.label} · ${spec.env}`,
    mask: '•',
    validate(value) {
      const trimmed = clean(value);
      if (!trimmed) return 'Credential is required';
      if (spec.tokenPrefix && !trimmed.startsWith(spec.tokenPrefix)) return `Expected ${spec.tokenPrefix}…`;
    },
  });
  if (isCancel(secret)) return null;

  let accountId = '';
  if (id === 'cloudflare') {
    const answer = await promptText({
      message: 'Cloudflare account ID',
      placeholder: '32-character account ID',
      validate(value) {
        const val = clean(value);
        if (!val) return 'Cloudflare account ID is required';
        if (!/^[a-f0-9]{32}$/i.test(val)) return 'Expected a 32-character hexadecimal account ID';
      },
    });
    if (isCancel(answer)) return null;
    accountId = clean(answer);
  }

  const spin = options.spinnerImpl ? options.spinnerImpl() : spinner();
  spin.start(`Verifying ${spec.label} API credential`);

  const result = await validateAndSaveProviderCredential(id, String(secret), {
    ...options,
    accountId,
    writeEnvProfile: options.writeEnvProfile === true,
  });

  if (!result.ok) {
    spin.stop(`${result.verification_ok ? 'Storage failed' : 'Verification failed'}: ${result.error || 'invalid key'} · Key was NOT saved; existing credential preserved`, 1);
    return { ...result, saved: false };
  }

  const count = result.models?.length || 0;
  const suffix = count ? ` · ${count} models visible` : '';
  spin.stop(`Verified${suffix} · saved to protected local vault${result.export_error ? ' · plaintext export failed' : ''}`);

  return { ...result, saved: true };
}

async function runInteractiveProviders(options = {}) {
  const promptSelect = options.selectImpl || select;

  intro('Agent Sam provider setup');
  let saved = 0;
  let failed = 0;
  let cancelled = 0;

  while (true) {
    const choices = [
      ...providerChoices(options),
      { value: '__done__', label: 'Done / Return to shell', hint: 'finish provider setup' },
    ];

    const choice = await promptSelect({
      message: 'Select your preferred provider to continue',
      options: choices,
    });

    if (isCancel(choice) || choice === '__done__') {
      break;
    }

    const result = await promptAndConfigureProvider(choice, options);
    if (result?.saved) saved += 1;
    else if (result === null) {
      cancelled += 1;
      writeLine(options.write || ((line) => process.stdout.write(line)), '  Credential entry cancelled; existing configuration unchanged.');
    } else failed += 1;
  }

  outro(saved ? `Provider setup: ${saved} saved, ${failed} failed, ${cancelled} cancelled` : 'Provider setup ended — no credential changes made');
  return collectProviderStatus(options);
}

function parseArgs(argv = []) {
  const out = {
    command: 'interactive',
    provider: '',
    json: false,
    verify: false,
    yes: false,
    fromEnv: '',
    fromStdin: false,
    accountId: '',
    exportProfile: false,
  };
  const args = [...argv];
  if (args[0] && !args[0].startsWith('-')) out.command = args.shift();
  if (['add', 'set', 'remove', 'verify', 'status', 'export', 'roll'].includes(out.command) && args[0] && !args[0].startsWith('-')) {
    out.provider = normalizeProviderId(args.shift());
  }
  while (args.length) {
    const arg = args.shift();
    if (arg === '--json') out.json = true;
    else if (arg === '--verify') out.verify = true;
    else if (arg === '--yes' || arg === '-y') out.yes = true;
    else if (arg === '--from-env') out.fromEnv = clean(args.shift());
    else if (arg === '--from-stdin') out.fromStdin = true;
    else if (arg === '--account-id') out.accountId = clean(args.shift());
    else if (arg === '--no-export') out.exportProfile = false;
    else if (arg === '--export') out.exportProfile = true;
    else if (arg === '--help' || arg === '-h') out.command = 'help';
    else throw new Error(`unknown providers option: ${arg}`);
  }
  return out;
}

export async function runProviders(argv = [], options = {}) {
  const write = options.write || ((value) => process.stdout.write(value));
  const parsed = parseArgs(argv);

  if (parsed.command === 'help') {
    write([
      'agentsam providers',
      'agentsam providers status [provider] [--verify] [--json]',
      'agentsam providers add <provider> [--from-env NAME|--from-stdin] [--account-id ID] [--export]',
      'agentsam providers roll <provider> [--from-env NAME|--from-stdin]   verify and replace; --export is optional plaintext export',
      'agentsam providers export <provider>',
      'agentsam providers verify [provider] [--json]',
      'agentsam providers remove <provider> [--yes]',
      '',
      `Providers: ${PROVIDER_ORDER.join(', ')}`,
      '',
      'Boot load: source ~/.agentsam/load-agent-env.sh <provider…>',
      '           agentsam env boot-line',
      '',
    ].join('\n'));
    return;
  }

  if (parsed.command === 'interactive') {
    if (options.interactive === false || !(options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
      const rows = await collectProviderStatus({ ...options, verify: false });
      write(renderProviderStatus(rows));
      return rows;
    }
    const rows = await runInteractiveProviders(options);
    write(renderProviderStatus(rows));
    return rows;
  }

  if (parsed.provider && !providerCredentialSpec(parsed.provider)) throw new Error(`unsupported_provider:${parsed.provider}`);

  if (parsed.command === 'status') {
    let rows = await collectProviderStatus({ ...options, verify: parsed.verify });
    if (parsed.provider) rows = rows.filter((row) => (row.slot || row.provider) === parsed.provider);
    if (parsed.json) writeLine(write, JSON.stringify(rows, null, 2));
    else write(renderProviderStatus(rows));
    return rows;
  }

  if (parsed.command === 'verify') {
    const providers = parsed.provider
      ? [parsed.provider]
      : Object.keys(PROVIDER_CREDENTIALS).filter((provider) => describeProviderCredential(provider, options).configured);
    const results = [];
    for (const provider of providers) {
      const result = await verifyProviderCredential(provider, options);
      results.push({
        provider,
        ok: result.ok === true,
        error: result.error || null,
        model_count: Array.isArray(result.models) ? result.models.length : 0,
      });
    }
    if (parsed.json) writeLine(write, JSON.stringify(results, null, 2));
    else {
      writeLine(write, '');
      for (const row of results) {
        writeLine(write, `  ${row.provider.padEnd(18)} ${row.ok ? `verified${row.model_count ? ` · ${row.model_count} models` : ''}` : `failed · ${row.error}`}`);
      }
      writeLine(write, '');
    }
    return results;
  }

  if (parsed.command === 'add' || parsed.command === 'set' || parsed.command === 'roll') {
    if (!parsed.provider) throw new Error('providers add requires a provider');
    let secretValue = '';
    if (parsed.fromStdin) {
      const chunks = [];
      for await (const chunk of options.stdin || process.stdin) chunks.push(chunk);
      secretValue = Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c)))).toString('utf8').trim();
      if (!secretValue) throw new Error('stdin credential missing');
    } else if (parsed.fromEnv) {
      secretValue = clean((options.env || process.env)[parsed.fromEnv]);
      if (!secretValue) throw new Error(`environment credential missing: ${parsed.fromEnv}`);
    }
    if (secretValue) {
      const verified = await validateAndSaveProviderCredential(parsed.provider, secretValue, {
        ...options,
        accountId: parsed.accountId || options.accountId,
        writeEnvProfile: parsed.exportProfile,
      });
      if (!verified.ok) {
        throw new Error(`Provider verification failed: ${verified.error}. Credential was not saved.`);
      }
      writeLine(write, `  ${parsed.provider} verified · saved${verified.exported ? ' · env.d exported' : verified.export_error ? ' · plaintext export failed' : ''}`);
      if (verified.exported) {
        writeLine(write, `  source ~/.agentsam/load-agent-env.sh ${parsed.provider}`);
      }
      return verified;
    }
    if (options.interactive === false || !(options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
      throw new Error('providers add requires an interactive terminal, --from-env NAME, or --from-stdin');
    }
    const result = await promptAndConfigureProvider(parsed.provider, {
      ...options,
      writeEnvProfile: parsed.exportProfile,
    });
    if (!result) { writeLine(write, '  Credential entry cancelled; existing configuration unchanged.'); return null; }
    writeLine(write, result.ok ? `  ${parsed.provider} verified` : `  ${parsed.provider} verification failed: ${result.error}`);
    if (result.ok && result.exported) {
      writeLine(write, `  source ~/.agentsam/load-agent-env.sh ${parsed.provider}`);
    }
    return result;
  }

  if (parsed.command === 'export') {
    if (!parsed.provider) throw new Error('providers export requires a provider');
    const result = exportProviderEnvProfile(parsed.provider, options);
    writeLine(write, '');
    writeLine(write, `  Exported ${parsed.provider} profile: ${result.file} (mode 0600)`);
    writeLine(write, `  Load into external shell: ${result.source_command}`);
    writeLine(write, '');
    return result;
  }

  if (parsed.command === 'remove') {
    if (!parsed.provider) throw new Error('providers remove requires a provider');
    let approved = parsed.yes;
    if (!approved) {
      if (options.interactive === false || !(options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
        throw new Error('providers remove requires --yes in non-interactive mode');
      }
      const answer = await (options.confirmImpl || confirm)({ message: `Remove ${providerCredentialSpec(parsed.provider)?.label} credential profile from this machine?` });
      approved = !isCancel(answer) && answer === true;
    }
    if (!approved) return { provider: parsed.provider, removed: false };
    const result = removeProviderCredential(parsed.provider, options);
    writeLine(write, result.removed ? `  removed ${parsed.provider}` : `  ${parsed.provider} was not configured`);
    return result;
  }

  throw new Error(`unknown providers command: ${parsed.command}`);
}
