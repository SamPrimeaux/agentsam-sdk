/**
 * Evidence-only CLI capability projection. A credential, declaration, grant,
 * binding, successful read and executable operation are distinct facts.
 * No provisioning, automatic login, writes or provider substitution.
 */
import fs from 'node:fs';
import { tryResolveGitContext } from '../../packages/agentsam-repository/src/git-context.js';
import { collectModelsStatus } from '../commands/models.js';
import { collectHostedCloudflare } from '../providers/account-provider-evidence.js';
import { resolveProviderCredential, listProviderCredentialStatus } from './provider-credentials.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { resolveAccountAuthority } from './auth.js';
import { buildReauthFailure } from '../remote-control/reauth.js';
import {
  describeAccountSession, resolveAccountApiKey, resolveBrowserSessionCredential,
  readAccountSession, saveAccountSession,
} from './account-session.js';
import { collectLocalTerminalContext, mergeTerminalContexts } from './terminal-local.js';
import { resolveCurrentAppContext, resolvePlatformAccountIssuer } from './app-authority.js';
import { projectTerminalCapability } from './terminal-scopes.js';

const unknown = (reason) => ({ state: 'unverified', available: null, reason });
const observed = (state, fields = {}) => ({ state, available: null, ...fields });

function localStoreEvidence(row) {
  // Store discovery can suggest SQLite even when no database exists.
  // Only an existing readable file with the SQLite signature is evidence here.
  if (row.driver !== 'sqlite' || !row.path) return { ...row, state: 'declared', verified: false };
  let fd;
  try {
    if (!fs.statSync(row.path).isFile()) return null;
    fd = fs.openSync(row.path, 'r');
    const signature = Buffer.alloc(16);
    const bytes = fs.readSync(fd, signature, 0, 16, 0);
    if (bytes !== 16 || signature.toString('ascii') !== 'SQLite format 3\0') {
      return { ...row, state: 'unverified', verified: false, reason: 'sqlite_header_not_confirmed' };
    }
    return { ...row, state: 'readable_file', verified: true, evidence: 'sqlite_header_read', mode: 'file_read_only' };
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

async function probeCloudflare(options) {
  const credential = resolveProviderCredential('cloudflare', options);
  if (!credential.configured || !credential.value) return { state: 'not_configured', probes: {} };
  if (!credential.account_id) return { state: 'unverified', reason: 'provider_account_unresolved', probes: {} };
  if (options.discoverRemote === false) return { state: 'skipped', reason: 'remote_discovery_disabled', probes: {} };
  try {
    const { CloudflareApiClient } = await import('../../packages/connectors/cfoa/src/index.js');
    const { probeCloudflareCore } = await import('../commands/cloudflare.js');
    const client = new CloudflareApiClient({
      apiToken: credential.value, accountId: credential.account_id,
      fetchImpl: options.providerFetchImpl || globalThis.fetch,
    });
    return { state: 'probed', account_id: credential.account_id, source: credential.source,
      probes: await probeCloudflareCore(client) };
  } catch { return { state: 'unverified', reason: 'cloudflare_probe_unavailable', probes: {} }; }
}

async function discoverStores(cwd, env) {
  const { discoverProjectStores } = await import('../knowledge/store-discovery.js');
  return discoverProjectStores(cwd, env);
}

async function localRuntime(env) {
  const { probeAgentsamd } = await import('../commands/runtime.js');
  const result = await probeAgentsamd({ env });
  return { adapter: 'agentsamd', state: result.ok ? 'health_responded' : 'unavailable', verified: result.ok === true,
    implementation: result.body?.implementation || null, version: result.body?.version || null };
}

/** Resolve observations; never translate a successful read into write permission. */
export async function projectWhoamiCapabilities(options = {}) {
  const env = options.env || process.env;
  const cwd = options.cwd || process.cwd();
  const discoverRemote = options.discoverRemote !== false;
  const tokenPermissions = Array.isArray(options.tokenPermissions) ? options.tokenPermissions : [];
  const context = options.accountContext || {};
  const git = tryResolveGitContext({ cwd });
  const [stores, modelsStatus, cf, runtime, machines, machineCf] = await Promise.all([
    (options.storeLoader || discoverStores)(cwd, env).catch(() => ({ candidates: [], warnings: ['store_discovery_failed'] })),
    (options.modelStatusLoader || collectModelsStatus)({
      env, home: options.home, discoverRemote: discoverRemote && options.local === true, includeLocal: discoverRemote && options.local === true,
      includeAccount: discoverRemote && context.authenticated === true,
      accountAuthority: options.accountAuthority, accountFetchImpl: options.accountFetchImpl,
      providerFetchImpl: options.providerFetchImpl, fetchImpl: options.localFetchImpl,
    }).catch(() => null),
    (options.cloudflareProbe || collectHostedCloudflare)({ env, home: options.home, disableOsStore: options.disableOsStore, discoverRemote, providerFetchImpl: options.providerFetchImpl, accountAuthority:options.accountAuthority, accountFetchImpl:options.accountFetchImpl, root:options.root }).catch(() => ({ state: 'unverified', probes: {} })),
    discoverRemote ? (options.runtimeProbe || localRuntime)(env).catch(() => unknown('runtime_probe_failed')) : Promise.resolve(unknown('runtime_probe_skipped')),
    discoverRemote && typeof options.machineLoader === 'function'
      ? options.machineLoader().then(data => ({ state: data?.ok === true ? 'verified' : 'unverified',
        // Only public account-owned resource metadata. Never emit arbitrary response bodies.
        instances: (Array.isArray(data?.machines) ? data.machines : []).map(row => ({
          id: row.instanceId || row.id || null, name: row.name || null, provider: row.provider || null,
          substrate: row.substrate || null, status: row.status || null,
          connections: (row.connections || []).map(conn => ({
            id: conn.connectionId || null, adapter: conn.runtimeAdapter || null,
            transport: conn.transport || null, active: conn.isActive === true,
            health: conn.health || 'unknown', health_checked_at: conn.healthCheckedAt || null,
          })),
        })) })).catch(error => ({ state: error?.status === 403 ? 'needs_authorization' : 'unverified', instances: [] }))
      : Promise.resolve({ state: 'unverified', instances: [] }),
    options.local === true && discoverRemote
      ? probeCloudflare({env,home:options.home,disableOsStore:options.disableOsStore,discoverRemote,providerFetchImpl:options.providerFetchImpl}).catch(()=>({state:'unverified'}))
      : Promise.resolve(null),
  ]);
  const candidates = (stores.candidates || []).map(localStoreEvidence).filter(Boolean);
  const dbDrivers = candidates.filter(row => ['sqlite','d1','postgres','postgres-hyperdrive'].includes(row.driver));
  const vectorDrivers = candidates.filter(row => row.driver === 'vectorize');
  const probes = cf.probes || {};
  const d1 = probes['cloudflare.d1'], vectorize = probes['cloudflare.vectorize'];
  const d1Read = d1?.verified === true && d1.operation === 'read';
  const vectorRead = vectorize?.verified === true && vectorize.operation === 'read';
  const availableModels = modelsStatus?.availableModels || [];
  const accountModels = modelsStatus?.accountInventory?.ok === true
    ? modelsStatus.accountInventory.availableModels || [] : [];
  const byProvider = {};
  for (const row of availableModels) byProvider[row.provider || 'unknown'] = (byProvider[row.provider || 'unknown'] || 0) + 1;
  const terminalGrant = projectTerminalCapability(tokenPermissions);
  const catalog = context.capability_catalog;
  const memoryScopes = tokenPermissions.filter(scope => scope === '*' || scope === 'memory.*' || scope.startsWith('memory.'));
  return {
    repository: git ? observed('local_git_observed', { available: true, verified: true, root: git.root, repository: git.repoFullName || null, evidence: 'git_context' }) : unknown('git_context_not_found'),
    database: observed(d1Read ? 'account_list_verified' : dbDrivers.length ? 'resources_discovered' : 'unverified', {
      drivers: dbDrivers, probes: d1 ? { d1 } : {}, warnings: stores.warnings || [],
      note: 'File/config discovery and account listing do not prove database query or mutation authority.',
    }),
    vectors: observed(vectorRead ? 'account_list_verified' : vectorDrivers.length ? 'resources_discovered' : 'unverified', {
      drivers: vectorDrivers, probes: vectorize ? { vectorize } : {},
      note: 'Index listing does not prove semantic retrieval or mutation authority.',
    }),
    models: observed(availableModels.length || accountModels.length ? 'inventory_verified' : discoverRemote ? 'unverified' : 'skipped', {
      configuredProviders: (modelsStatus?.providers || []).filter(row => row.configured).map(row => row.id), discovered_model_counts: byProvider, discovered_total: availableModels.length,
      account_model_count: accountModels.length, local_model_count: modelsStatus?.local?.online ? modelsStatus.local.models?.length || 0 : 0,
      providers: Object.entries(modelsStatus?.discovery || {}).map(([provider, result]) => ({
        provider, state: result.ok ? 'inventory_verified' : result.attempted ? 'probe_failed' : 'skipped',
        count: result.returnedModelCount || 0,
      })),
      next: 'agentsam models', note: 'Account inventory is primary; local inventory is explicitly selected. Neither proves model invocation.',
    }),
    terminal: observed(runtime.verified ? 'local_health_responded' : machines.state === 'verified' ? 'account_inventory_verified' : 'unverified', {
      scopes: terminalGrant.scopes, lanes: terminalGrant.lanes, credential_grant: terminalGrant.available,
      local_runtime: runtime, account_machines: machines,
      local_host: options.localTerminal?.local || null,
      note: 'Lane flags describe credential grants; health and ownership are independent of execution readiness.',
      next: 'agentsam runtime doctor',
    }),
    memory: observed(memoryScopes.length ? 'credential_grant' : 'unverified', {
      scopes: memoryScopes, next: 'agentsam memory doctor',
      note: 'The configured memory service still needs an operation-level diagnostic.',
    }),
    deploy: unknown('deployment_operation_not_probed'),
    account: observed(catalog?.state === 'verified' ? 'scope_catalog_verified' : context.account_id ? 'identity_confirmed' : 'unverified', {
      tokenPermissions, capability_catalog: catalog || null, provider_inventory: context.provider_inventory || null,
    }),
    cloudflare: observed(cf.state, { ...cf, available: null, next: 'agentsam cloudflare status', ...(machineCf?{machine_local:machineCf}:{}) }),
    tools: context.tool_catalog || { state: 'unverified', tools: [], note: 'Resolve tool handlers and authority through the runtime, not this summary.' },
    edit: {
      providers: 'agentsam providers', models: 'agentsam models',
      cloudflare_packs: 'agentsam cloudflare login --list-packs',
      capabilities: 'agentsam capabilities --account', runtime: 'agentsam runtime doctor',
      health_check: 'agentsam doctor',
      create_new_api_key: 'agentsam api-key create --store keychain --activate',
      create_new_service_key: 'agentsam api-key bridge --scope health.diagnostics.read --store keychain --activate',
    },
  };
}

function epochToIso(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n > 1e12 ? n : n * 1000;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function safeTerminalContext(value = {}) {
  return {
    available: value?.available === true,
    instances: (value?.instances || []).map((row) => {
      const lastSeen = row?.last_seen_at ?? null;
      const id = row?.id || row?.instance_id || null;
      const compute = row?.compute_provider || row?.provider || null;
      return {
        id,
        instance_id: id,
        name: row?.name || null,
        kind: row?.kind || null,
        provider: compute,
        compute_provider: compute,
        status: row?.status || null,
        hostname: row?.hostname || null,
        platform: row?.platform || null,
        arch: row?.arch || null,
        hw_model: row?.hw_model || null,
        active_connection_count: Number(row?.active_connection_count || 0),
        default_connection_id: row?.default_connection_id || null,
        last_seen_at: lastSeen,
        last_seen_at_iso: row?.last_seen_at_iso || epochToIso(lastSeen),
      };
    }),
    connections: (value?.connections || []).map((row) => {
      const lastSeen = row?.last_seen_at ?? null;
      const id = row?.id || row?.connection_id || null;
      const compute = row?.compute_provider || row?.provider || null;
      return {
        id,
        connection_id: id,
        instance_id: row?.instance_id || null,
        name: row?.name || null,
        kind: row?.kind || null,
        provider: compute,
        compute_provider: compute,
        transport: row?.transport || null,
        transport_provider: row?.transport_provider || null,
        endpoint_url: row?.endpoint_url || null,
        route_hostname: row?.route_hostname || null,
        public_url: row?.public_url || row?.endpoint_url || null,
        is_active: row?.is_active === true,
        is_default: row?.is_default === true,
        health_status: row?.health_status || 'unknown',
        last_seen_at: lastSeen,
        last_seen_at_iso: row?.last_seen_at_iso || epochToIso(lastSeen),
      };
    }),
  };
}

function attachOwnerAccountId(credentials = [], ownerAccountId) {
  const owner = ownerAccountId == null ? '' : String(ownerAccountId).trim();
  if (!owner) return credentials;
  return (credentials || []).map((row) => {
    const next = {
      ...row,
      owner_account_id: owner,
    };
    if (row.provider === 'cloudflare' && row.account_id && row.account_id !== owner) {
      next.cloudflare_account_id = row.account_id;
    }
    // Platform + all providers: account_id means AgentSam au_* for this user
    next.account_id = owner;
    return next;
  });
}

function normalizeAuthKind(kind) {
  const raw = String(kind || '').trim();
  if (raw === 'api_key') return 'agentsam_api_key';
  if (raw === 'browser_oauth' || raw === 'oauth_session') return 'agentsam_browser_oauth';
  if (raw === 'local_studio_native_session' || raw === 'native_session') return 'agentsam_local_studio_session';
  return raw || null;
}

function authLabelFor(kind, authType) {
  const k = normalizeAuthKind(kind) || normalizeAuthKind(authType);
  if (k === 'agentsam_api_key') return 'AgentSam API Key';
  if (k === 'agentsam_browser_oauth') return 'AgentSam Browser OAuth';
  if (k === 'agentsam_local_studio_session') return 'AgentSam Local Studio Session';
  if (k === 'agentsam_cf_browser_oauth') return 'Cloudflare Browser OAuth';
  return k || String(authType || 'unknown');
}

function patchBrowserSessionEmail(email, options = {}) {
  const cleanEmail = email == null ? '' : String(email).trim();
  if (!cleanEmail) return;
  try {
    const session = readAccountSession(options);
    if (!session?.access_token && !session?.session_id) return;
    if (session.email === cleanEmail) return;
    saveAccountSession({ ...session, email: cleanEmail }, options);
  } catch {
    /* best effort — do not fail whoami */
  }
}

export async function collectWhoami(options = {}) {
  const env = options.env || process.env;
  const apiKey = resolveAccountApiKey({ env, explicit: options.token || '', home: options.home, disableOsStore: options.disableOsStore, localVaultKey: options.localVaultKey });
  let browserSession = describeAccountSession({ env, home: options.home });
  const authorityLoader = options.authorityLoader || resolveAccountAuthority;
  const active = options.offline === true
    ? { value: '', kind: null, source: null, error: 'offline' }
    : await authorityLoader({
    env,
    explicit: options.token || '',
    credentialRole: options.credentialRole,
    home: options.home,
    disableOsStore: options.disableOsStore, localVaultKey: options.localVaultKey,
    nowMs: options.nowMs,
    skewMs: options.skewMs,
    refreshImpl: options.refreshImpl,
    forceRefresh: options.forceRefresh,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  });
  const credentials = listProviderCredentialStatus({ env, home: options.home, disableOsStore: options.disableOsStore, localVaultKey: options.localVaultKey });
  const localTerminal = options.localTerminal
    || await collectLocalTerminalContext({ env, home: options.home });
  const platformIssuer = resolvePlatformAccountIssuer(env);
  const appContext = resolveCurrentAppContext({
    root: options.root,
    cwd: options.cwd || process.cwd(),
  });

  const activeKind = normalizeAuthKind(active.kind);
  // Project capabilities after we know tokenPermissions (below) when possible.
  let capabilities = options.capabilities || null;
  const base = {
    schema_version: 4,
    ok: false,
    command_id: 'whoami',
    risk: 'read',
    exit_code: 1,
    format: 'json',
    loggedIn: false,
    authenticated: false,
    authType: null,
    authLabel: null,
    authority: 'agentsam',
    namespaces: {
      platform_issuer: platformIssuer,
      app_id: appContext.app_id,
      host_origin: appContext.host_origin,
      app_context_source: appContext.source,
      note: 'PLATFORM issuer ≠ APP HOST — do not alias',
    },
    identity: null,
    account: null,
    credential: null,
    tokenPermissions: [],
    capabilities,
    active_auth: {
      configured: Boolean(active.value || active.error),
      kind: activeKind,
      source: active.source || null,
      valid: null,
      error: active.error || null,
    },
    api_key: {
      configured: Boolean(apiKey.value || apiKey.error),
      kind: 'agentsam_api_key',
      source: apiKey.source || null,
      valid: apiKey.error === 'invalid_api_key_prefix' ? false : null,
      error: apiKey.error || null,
    },
    browser_session: {
      ...browserSession,
      kind: browserSession.kind || (browserSession.configured ? 'agentsam_browser_oauth' : null),
    },
    cf_browser_oauth: {
      kind: 'agentsam_cf_browser_oauth',
      configured: false,
      source: null,
      next: 'agentsam cloudflare login --pack agentsam',
    },
    provider_credentials: credentials,
    // Local ExecOS profiles stay visible even when remote context fails.
    terminal: safeTerminalContext(localTerminal),
  };

  if (!active.value) {
    if (!capabilities) {
      capabilities = await projectWhoamiCapabilities({
        env,
        home: options.home,
        cwd: options.cwd,
        discoverRemote: options.offline !== true && options.discoverRemote !== false,
        tokenPermissions: [],
        localTerminal,
        disableOsStore: options.disableOsStore,
        storeLoader: options.storeLoader, modelStatusLoader: options.modelStatusLoader,
        cloudflareProbe: options.cloudflareProbe, runtimeProbe: options.runtimeProbe,
      });
      base.capabilities = capabilities;
    }
    if (/IAM_OAUTH_ISSUER/i.test(String(active.error || ''))) {
      base.active_auth.next =
        'source ~/.agentsam/load-agent-env.sh   # loads AGENTSAM_API_KEY + IAM_OAUTH_ISSUER';
    } else if (!apiKey.value) {
      base.active_auth.next =
        'agentsam api-key create --store keychain --activate && eval "$(agentsam env shell --profile default)"';
    }
    return base;
  }

  try {
    // Account context is owned by Local Studio, the AgentSam app host.
    // The platform issuer remains the shared identity authority; it is not
    // the API host for Local Studio's SDK context endpoint.
    const loader = options.contextLoader || (() => studioRequest('/api/sdk/context?include=capabilities', {
      env,
      home: options.home,
      authorityMode: 'account',
      authorityLoader: async () => active,
      hostOrigin: active.session?.host_origin || '',
      root: options.root,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    }));
    const context = await loader(active.value);
    if (context?.authenticated === false || context?.ok === false || (!options.contextLoader && context?.authenticated !== true)) throw new Error('account_context_unverified');
    const authType = String(context?.auth_type || '').trim()
      || (activeKind === 'agentsam_api_key' ? 'api_key'
        : activeKind === 'agentsam_local_studio_session' ? 'local_studio_session'
          : 'browser_oauth');
    const tokenPermissions = Array.isArray(context?.tokenPermissions)
      ? context.tokenPermissions
      : Array.isArray(context?.credential?.scopes)
        ? context.credential.scopes
        : [];
    if (!capabilities) {
      capabilities = await projectWhoamiCapabilities({
        env,
        home: options.home,
        cwd: options.cwd,
        discoverRemote: options.offline !== true && options.discoverRemote !== false,
        tokenPermissions,
        accountContext: context,
        accountAuthority: active,
        local: options.local === true,
        root: options.root,
        machineLoader: context?.authenticated === true ? () => studioRequest('/api/machines', {
          env, home: options.home, authorityMode: 'account', authorityLoader: async () => active,
          hostOrigin: active.session?.host_origin || '', root: options.root,
          fetchImpl: options.fetchImpl, signal: options.signal,
        }) : null,
        localTerminal,
        accountFetchImpl: options.fetchImpl,
        providerFetchImpl: options.providerFetchImpl,
        localFetchImpl: options.localFetchImpl,
        modelStatusLoader: options.modelStatusLoader,
        cloudflareProbe: options.cloudflareProbe,
        disableOsStore: options.disableOsStore,
        storeLoader: options.storeLoader,
        runtimeProbe: options.runtimeProbe,
      });
    } else if (capabilities.terminal == null) {
      const { projectTerminalCapability } = await import('../lib/terminal-scopes.js');
      capabilities = { ...capabilities, terminal: projectTerminalCapability(tokenPermissions) };
    }
    const ownerAccountId = context?.account_id || context?.account?.id || context?.owner_account_id || null;
    if (!ownerAccountId) throw new Error('canonical_account_identity_missing');
    // Account email (accounts row) and user email (auth_users principal)
    // are distinct facts; never substitute one for the other.
    const accountEmail = context?.account?.email || null;
    const email = context?.user?.email || context?.email || active.session?.email || null;

    if (email && activeKind !== 'agentsam_api_key') {
      patchBrowserSessionEmail(email, { env, home: options.home });
      browserSession = describeAccountSession({ env, home: options.home });
    }

    const cfConnected = context?.cloudflare?.ok === true
      || context?.cloudflare?.status === 'connected'
      || Boolean(context?.cloudflare?.connection);

    return {
      ...base,
      ok: true,
      exit_code: 0,
      loggedIn: true,
      authenticated: true,
      authType,
      authLabel: authLabelFor(activeKind, authType),
      identity: {
        user_id: context?.user_id || null,
        account_id: ownerAccountId,
        owner_account_id: ownerAccountId,
        email,
      },
      account: {
        id: ownerAccountId,
        display_name: context?.account?.display_name || null,
        email: accountEmail,
        user_id: context?.account?.user_id || context?.user_id || null,
      },
      user: context?.user ? {
        id: context.user.id || context?.user_id || null,
        email: context.user.email || null,
        display_name: context.user.display_name || null,
      } : null,
      credential: context?.credential
        ? {
            id: context.credential.id || null,
            name: context.credential.name || null,
            prefix: context.credential.prefix || null,
            environment: context.credential.environment || null,
            status: context.credential.status || 'active',
            created_at: context.credential.created_at || null,
            expires_at: context.credential.expires_at || null,
            last_used_at: context.credential.last_used_at || null,
          }
        : activeKind === 'agentsam_api_key'
          ? { id: null, name: null, prefix: null, status: 'active' }
          : null,
      // Session identity aligns to auth_sessions: the server-confirmed row id
      // from /api/sdk/context when present, else the locally stored auth
      // session id (the same id presented as the session bearer). API-key
      // authority has no auth session: null, never invented.
      session: (context?.session_id || active.session?.session_id)
        ? {
            id: context?.session_id || active.session.session_id,
            source: 'auth_sessions',
            type: context?.session?.type || null,
            expires_at: context?.session?.expires_at ?? active.session?.expires_at ?? null,
            verified: Boolean(context?.session_id),
          }
        : null,
      tokenPermissions,
      capabilities,
      active_auth: { ...base.active_auth, kind: activeKind, valid: true, error: null },
      api_key: activeKind === 'agentsam_api_key'
        ? { ...base.api_key, valid: true, error: null }
        : base.api_key,
      browser_session: browserSession,
      cf_browser_oauth: {
        kind: 'agentsam_cf_browser_oauth',
        configured: cfConnected,
        source: cfConnected ? 'agentsam_plugin_oauth_grants' : null,
        next: cfConnected
          ? 'agentsam cloudflare permissions --json'
          : 'agentsam cloudflare login --pack agentsam',
      },
      provider_credentials: attachOwnerAccountId(credentials, ownerAccountId),
      cloudflare_connected: cfConnected,
      byok: context?.byok && typeof context.byok === 'object'
        ? Object.fromEntries(Object.entries(context.byok).map(([key, value]) => [key, { configured: value?.configured === true }]))
        : {},
      terminal: safeTerminalContext(mergeTerminalContexts(context?.terminal, localTerminal)),
    };
  } catch (error) {
    // Credentials are separate authorities, never substitutes. A rejected
    // AGENTSAM_API_KEY is reported as rejected; it is not silently replaced by
    // the stored interactive login, which may carry broader authority than the
    // (possibly scoped, agent- or CI-provisioned) key the caller chose to present.
    // Select the other role explicitly: `agentsam whoami --authority session`.
    // Only a rejection (401/403) is a credential verdict; transport failures never are.
    const rejected = error?.status === 401 || error?.status === 403;
    if (rejected && activeKind === 'agentsam_browser_oauth' && browserSession.refreshable
      && !options.forceRefresh && !options._refreshed) {
      const refreshed = await collectWhoami({ ...options, forceRefresh: true, _refreshed: true });
      if (refreshed.authenticated) return { ...refreshed, session_refreshed: true };
    }
    if (error?.transport) {
      const detail = error.message || 'network_unreachable';
      return {
        ...base,
        active_auth: {
          ...base.active_auth,
          valid: null,
          error: detail,
          reachability: 'unreachable',
          next: 'Check your network connection; credentials were not rejected. Retry: agentsam whoami',
        },
        terminal: safeTerminalContext(localTerminal),
      };
    }
    const rawMessage = error?.message || String(error);
    const reauth = (error?.status === 401 || error?.status === 403)
      ? buildReauthFailure({ rejected: [{ kind: activeKind, source: active.source, status: error.status }], env, hostOrigin: active.session?.host_origin || appContext.host_origin || '' })
      : null;
    const message = error?.status
      ? `${rawMessage} (HTTP ${error.status} from ${error.endpoint || 'server'})`
      : rawMessage;
    return {
      ...base,
      reauth,
      active_auth: {
        ...base.active_auth,
        valid: rejected ? false : null,
        error: message,
        next: reauth && activeKind === 'agentsam_api_key'
          ? 'AGENTSAM_API_KEY was rejected. Your saved login is a separate credential and is not substituted. Replace or unset the key; check the login with: agentsam whoami --authority session'
          : reauth ? `Sign in again: ${reauth.login_url || 'agentsam login'}` : /IAM_OAUTH_ISSUER/i.test(message)
          ? 'source ~/.agentsam/load-agent-env.sh'
          : 'agentsam login  # or agentsam whoami --json for detail',
      },
      api_key: activeKind === 'agentsam_api_key' ? { ...base.api_key, valid: rejected ? false : null, error: message } : base.api_key,
      terminal: safeTerminalContext(localTerminal),
    };
  }
}
