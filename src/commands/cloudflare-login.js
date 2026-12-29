/**
 * agentsam_cf_browser_oauth — Cloudflare provider consent through Local Studio.
 *
 * AgentSam account authentication is control-plane access only. The provider
 * grant is issued by Cloudflare to the Local Studio OAuth client; AGENTSAM_API_KEY
 * is never used as a Cloudflare credential.
 */
import { resolveAccountAuthority } from '../lib/auth.js';
import { promptToOpenUrl } from '../lib/open-url.js';
import { createToolError } from '../errors/index.js';
import {
  LOCAL_STUDIO_APP_ID,
  resolveAuthorizedLocalStudioOrigin,
} from '../lib/app-authority.js';
function cloudflareLoginError(reason, message, {
  domain = 'auth',
  stage = 'authorize',
  providerCode = null,
  details = null,
} = {}) {
  return createToolError({
    tool: 'cloudflare-login',
    domain,
    reason,
    message,
    stage,
    provider: 'cloudflare',
    provider_code: providerCode == null ? null : String(providerCode),
    details,
  });
}

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function writeLine(write, value = '') {
  write(`${value}\n`);
}

function parseLoginArgs(argv = []) {
  const out = {
    packs: [],
    capabilities: [],
    json: false,
    listPacks: false,
    help: false,
    open: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--list-packs' || arg === '--list-plugins' || arg === 'packs' || arg === 'plugins') out.listPacks = true;
    else if (arg === '--no-open') out.open = false;
    else if (arg === '--plugin' || arg === '--plugins' || arg === '--pack' || arg === '--packs') {
      const raw = argv[++i] || '';
      out.packs.push(...raw.split(',').map((value) => value.trim()).filter(Boolean));
    } else if (arg.startsWith('--plugin=') || arg.startsWith('--plugins=') || arg.startsWith('--pack=')) {
      out.packs.push(...arg.slice(arg.indexOf('=') + 1).split(',').map((value) => value.trim()).filter(Boolean));
    } else if (arg === '--capability' || arg === '--capabilities') {
      const raw = argv[++i] || '';
      out.capabilities.push(...raw.split(',').map((value) => value.trim()).filter(Boolean));
    } else if (arg.startsWith('--capability=') || arg.startsWith('--capabilities=')) {
      out.capabilities.push(...arg.slice(arg.indexOf('=') + 1).split(',').map((value) => value.trim()).filter(Boolean));
    } else if (!arg.startsWith('-')) {
      out.packs.push(arg);
    } else {
      throw cloudflareLoginError('input_invalid', `unknown cloudflare login option: ${arg}`, { stage: 'validate', details: { argument: arg } });
    }
  }
  return out;
}

const LOGIN_HELP = `Agent Sam · Cloudflare plugin authorization (Local Studio)

Authorize one or more Cloudflare domain plugins through the AgentSam Local Studio
Cloudflare OAuth client. The eight permission families are real AgentSam plugin
identities; their OAuth permissions live in agentsam_plugins.config_json.

AgentSam control-plane authentication:
  AGENTSAM_API_KEY or a saved AgentSam account session
  Used only to authenticate to the Local Studio host and read its plugin catalog.
  It is not a Cloudflare API token and is never sent to Cloudflare.

Cloudflare provider authorization:
  Local Studio opens Cloudflare consent using its own Cloudflare OAuth client.
  The resulting provider grant is stored in the account's Cloudflare AgentSam plugin installation and encrypted plugin OAuth grant.
  No InnerAnimalMedia Cloudflare OAuth client or IAM/platform Cloudflare grant is used.

Plugin identities:
  cloudflare-developer-platform       Workers, Pages, D1, R2, KV, Queues and developer tooling
  cloudflare-ai-services              Workers AI, AI Gateway, AI Search, Agents Gateway and RAG
  cloudflare-zone-management          Zones, DNS, rules, SSL, redirects and cache
  cloudflare-app-security             WAF, DDoS, bot management and application protection
  cloudflare-zero-trust               Access, WARP, tunnels, identity and device posture
  cloudflare-network-observability    Network services, analytics, logs and telemetry
  cloudflare-media-messaging          Images, Stream, Calls and email services
  cloudflare-account-resources        Account settings, memberships and shared resources

Usage:
  agentsam cloudflare login --plugin cloudflare-developer-platform
  agentsam cloudflare login --plugin cloudflare-ai-services
  agentsam cloudflare login --plugin cloudflare-zone-management
  agentsam cloudflare login --plugin cloudflare-app-security
  agentsam cloudflare login --plugin cloudflare-zero-trust
  agentsam cloudflare login --plugin cloudflare-network-observability
  agentsam cloudflare login --plugin cloudflare-media-messaging
  agentsam cloudflare login --plugin cloudflare-account-resources
  agentsam cloudflare login --capability cloudflare.d1
  agentsam cloudflare login --list-plugins
  agentsam plugins connect @cloudflare-api-runtime --plugin cloudflare-developer-platform

--pack remains a compatibility alias for --plugin. The host resolves scopes;
the CLI never maintains or expands a second Cloudflare permission catalog.
`;

/**
 * Build the OAuth start URL. Permission expansion and validation stay on the
 * Local Studio host; the CLI only forwards registered IDs.
 */
function expandPackAliases(ids, aliases = {}) {
  const out = new Set();
  const visiting = new Set();
  const visit = (raw) => {
    const id = String(raw || '').trim().toLowerCase();
    if (!id || visiting.has(id)) return;
    const targets = aliases[id];
    if (!Array.isArray(targets)) {
      out.add(id);
      return;
    }
    visiting.add(id);
    for (const target of targets) visit(target);
    visiting.delete(id);
  };
  for (const id of ids) visit(id);
  return [...out];
}

export function buildCloudflareBrowserOAuthStartUrl(options = {}) {
  const packs = (options.packs || []).map((p) => String(p).trim().toLowerCase()).filter(Boolean);
  const capabilities = (options.capabilities || []).map((c) => String(c).trim()).filter(Boolean);
  const defaultPacks = (options.defaultPacks || []).map((p) => String(p).trim().toLowerCase()).filter(Boolean);
  const defaultCapabilities = (options.defaultCapabilities || []).map((c) => String(c).trim()).filter(Boolean);
  const aliases = options.aliases || {};
  const effectivePacks = packs.length ? expandPackAliases(packs, aliases) : defaultPacks;
  const effectiveCapabilities = capabilities.length ? capabilities : (packs.length ? [] : defaultCapabilities);
  const packCatalog = Array.isArray(options.packCatalog) ? options.packCatalog : [];
  const byId = new Map(packCatalog.map((pack) => [pack.pack_id || pack.id, pack]));
  const hostOrigin = resolveAuthorizedLocalStudioOrigin({
    ...options,
    role: options.hostRole || 'production',
  });
  const startPath = options.startPath || '/api/connections/cloudflare/start';
  const start = new URL(startPath, hostOrigin + '/');
  if (packs.length) start.searchParams.set('packs', packs.join(','));
  if (capabilities.length) start.searchParams.set('capabilities', capabilities.join(','));
  if (options.returnTo) start.searchParams.set('return_to', options.returnTo);

  return {
    kind: 'agentsam_cf_browser_oauth',
    app_id: LOCAL_STUDIO_APP_ID,
    host_origin: hostOrigin,
    authorize_url: start.toString(),
    permissions_url: new URL('/api/connections/cloudflare/permissions', hostOrigin + '/').toString(),
    path_kind: 'app_host_connections',
    capabilities: effectiveCapabilities,
    scope_count: null,
    scopes: [],
    plugin_keys: effectivePacks,
    requested_plugin_keys: packs,
    plugins: effectivePacks.map((id) => {
      const plugin = byId.get(id);
      return plugin
        ? {
            plugin_key: plugin.plugin_key || plugin.pluginKey || id,
            plugin_id: plugin.plugin_id || plugin.pluginId || null,
            label: plugin.label || id,
            description: plugin.description || '',
            capabilities: plugin.capabilities || [],
          }
        : { plugin_key: id, plugin_id: null, label: id, description: '', capabilities: [] };
    }),
    // Backward-compatible aliases for callers that still use the old "pack" vocabulary.
    packs: effectivePacks,
    requested_packs: packs,
    packs_detail: effectivePacks.map((id) => {
      const plugin = byId.get(id);
      return plugin
        ? {
            id,
            plugin_key: plugin.plugin_key || plugin.pluginKey || id,
            plugin_id: plugin.plugin_id || plugin.pluginId || null,
            label: plugin.label || id,
            description: plugin.description || '',
            capabilities: plugin.capabilities || [],
          }
        : { id, plugin_key: id, plugin_id: null, label: id, description: '', capabilities: [] };
    }),
    note: 'Cloudflare scopes are resolved by Local Studio from each owning agentsam_plugins.config_json.oauth_permissions record.',
  };
}

async function fetchCloudflarePermissionCatalog(hostOrigin, accessToken, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw cloudflareLoginError('transport_not_configured', 'Cloudflare permission catalog fetch is unavailable.', { domain: 'transport', stage: 'connect', details: { legacy_code: 'cloudflare_permission_catalog_fetch_unavailable' } });
  const response = await fetchImpl(new URL('/api/connections/cloudflare/permissions', hostOrigin + '/'), {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: {
      authorization: 'Bearer ' + accessToken,
      accept: 'application/json',
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok !== true) {
    const reason = response.status === 401
      ? 'auth_missing'
      : response.status === 403
        ? 'provider_scope_insufficient'
        : response.status === 429
          ? 'provider_rate_limited'
          : response.status >= 500
            ? 'provider_unavailable'
            : 'provider_request_invalid';
    const legacyCode = payload?.error || 'cloudflare_permission_catalog_unavailable';
    throw cloudflareLoginError(
      reason,
      payload?.error || ('Cloudflare permission catalog unavailable (HTTP ' + response.status + ').'),
      {
        domain: response.status === 401 || response.status === 403 ? 'auth' : 'provider',
        stage: 'load',
        providerCode: legacyCode,
        details: { legacy_code: legacyCode, http_status: response.status },
      },
    );
  }
  return payload;
}

export async function runCloudflareBrowserOAuthLogin(argv = [], options = {}) {
  const args = parseLoginArgs(argv);
  const write = options.write || ((text) => process.stdout.write(text));
  const env = options.env || process.env;

  if (args.help) {
    write(LOGIN_HELP);
    return { ok: true, help: true };
  }

  const authority = await (options.authorityLoader || resolveAccountAuthority)({
    env,
    home: options.home,
    fetchImpl: options.fetchImpl,
    refreshImpl: options.refreshImpl,
  });
  if (!authority.value) {
    throw cloudflareLoginError(
      'auth_missing',
      authority.error || 'Sign in first: agentsam login (or export AGENTSAM_API_KEY)',
      { stage: 'authorize', details: { legacy_code: 'account_auth_required', authority_error: authority.error || null } },
    );
  }

  let hostOrigin;
  try {
    hostOrigin = resolveAuthorizedLocalStudioOrigin({
      ...options, env,
      role: options.hostRole || 'production',
      sessionOrigin: authority.session?.host_origin,
    });
  } catch (error) {
    throw cloudflareLoginError(error.status === 403 ? 'auth_missing' : 'input_invalid', error.message, {
      stage: 'validate', details: { legacy_code: error.code || 'app_host_origin_invalid' },
    });
  }
  const catalog = await fetchCloudflarePermissionCatalog(
    hostOrigin,
    authority.value,
    options.fetchImpl || globalThis.fetch,
  );

  if (args.listPacks) {
    const payload = {
      schema: 'agentsam.cloudflare.permission_plugins.v2',
      kind: 'agentsam_cf_browser_oauth',
      provider: catalog.provider,
      default_packs: catalog.default_packs || [],
      default_capabilities: catalog.default_capabilities || [],
      full_catalog_opt_in: catalog.full_catalog_opt_in === true,
      aliases: catalog.aliases || {},
      plugins: catalog.registered_packs || [],
      plugin_keys: (catalog.registered_packs || []).map((plugin) => plugin.plugin_key || plugin.pack_id),
      packs: catalog.registered_packs || [],
      available_capabilities: catalog.available_capabilities || [],
      available_permissions: catalog.available_permissions || [],
      granted_scopes: catalog.granted_scopes || [],
      connection_id: catalog.connection_id || null,
      account_selection_required: catalog.account_selection_required === true,
      permissions_url: new URL('/api/connections/cloudflare/permissions', hostOrigin + '/').toString(),
    };
    write(args.json ? JSON.stringify(payload, null, 2) + '\n' : LOGIN_HELP + '\nRegistered plugin identities are loaded from the Local Studio agentsam_plugins catalog.\n');
    return payload;
  }

  const knownPacks = new Set((catalog.registered_packs || []).map((pack) => String(pack.pack_id || '').toLowerCase()));
  const aliases = catalog.aliases && typeof catalog.aliases === 'object' ? catalog.aliases : {};
  const unknownPacks = args.packs.map((id) => id.toLowerCase()).filter((id) =>
    id !== 'all' || catalog.full_catalog_opt_in !== true
  ).filter((id) => !knownPacks.has(id) && !Array.isArray(aliases[id]));
  if (unknownPacks.length) {
    throw cloudflareLoginError(
      'input_invalid',
      'Unknown Cloudflare plugin: ' + unknownPacks.join(', '),
      { stage: 'validate', details: { legacy_code: 'cloudflare_plugin_unavailable', unknown_plugins: unknownPacks } },
    );
  }
  const knownCapabilities = new Set((catalog.available_capabilities || []).map((capability) => capability.id));
  const unknownCapabilities = args.capabilities.filter((id) => !knownCapabilities.has(id));
  const hasHostDefaults = (catalog.default_packs || []).length > 0 || (catalog.default_capabilities || []).length > 0;
  if (!args.listPacks && !args.packs.length && !args.capabilities.length && !hasHostDefaults) {
    throw cloudflareLoginError(
      'input_invalid',
      'Select a Cloudflare plugin or capability. Run agentsam cloudflare login --list-plugins to inspect available plugin identities.',
      { stage: 'validate', details: { legacy_code: 'cloudflare_plugin_selection_required' } },
    );
  }
  if (unknownCapabilities.length) {
    throw cloudflareLoginError(
      'input_invalid',
      'Unknown Cloudflare capability: ' + unknownCapabilities.join(', '),
      { stage: 'validate', details: { legacy_code: 'cloudflare_capability_unavailable', unknown_capabilities: unknownCapabilities } },
    );
  }

  const plan = buildCloudflareBrowserOAuthStartUrl({
    env,
    root: options.root,
    hostRole: options.hostRole,
    hostId: options.hostId,
    hostOrigin,
    packs: args.packs,
    capabilities: args.capabilities,
    defaultPacks: catalog.default_packs,
    defaultCapabilities: catalog.default_capabilities,
    aliases,
    packCatalog: catalog.registered_packs,
    returnTo: options.returnTo,
  });

  if (args.json && !args.open) {
    write(JSON.stringify(plan, null, 2) + '\n');
    return plan;
  }

  writeLine(write, '');
  writeLine(write, '  Agent Sam · Cloudflare browser OAuth');
  writeLine(write, '  kind           agentsam_cf_browser_oauth');
  writeLine(write, '  plugins        ' + (plan.plugin_keys.join(', ') || '(host default)'));
  writeLine(write, '  scopes         resolved by the Local Studio plugin registry');
  for (const pack of plan.packs_detail) {
    writeLine(write, '  · ' + String(pack.id).padEnd(12) + ' ' + (pack.description || pack.label || ''));
  }
  writeLine(write, '');

  if (args.open !== false) {
    const promptImpl = options.promptToOpenUrlImpl || promptToOpenUrl;
    await promptImpl(plan.authorize_url, {
      heading: 'Authorize Cloudflare for AgentSam at:',
      prompt: 'Press ENTER to open Cloudflare consent in your browser.',
      input: options.input,
      output: options.output || process.stdout,
      openImpl: options.openImpl,
    });
    writeLine(write, '  After approving scopes in the browser, return here.');
    writeLine(write, '  Next: agentsam cloudflare status --json');
    writeLine(write, '        agentsam whoami --json');
    writeLine(write, '');
  }

  if (args.json) write(JSON.stringify(plan, null, 2) + '\n');
  return { ok: true, ...plan };
}

export function isCloudflareLoginFamily(family) {
  return family === 'login' || family === 'authorize' || family === 'oauth' || family === 'packs' || family === 'plugins';
}
