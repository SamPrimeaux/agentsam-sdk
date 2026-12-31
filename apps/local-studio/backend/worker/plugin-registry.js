import { accountPolicyFor, evaluateAccountToolPolicy } from "./account-policy.js";
import {
  installPlugin,
  listPlugins,
  listPluginTools,
  updatePluginPreferences,
  recordPluginHealthCheck,
  recordToolCall,
  createPluginRuntime,
  resolvePluginDispatchTarget,
  executeVectorizeTool,
  executeHostedPrimeTechProcedure,
} from '@inneranimalmedia/agentsam-sdk/plugins';
import { callCloudflareMcpTool, createAgentSamMcpConnectors, executeAgentSamCloudflareProgram, searchCloudflareApi } from './cloudflare-code-mode.js';
import { executeCompletefulNative } from './completeful-native.js';
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';
import { runRemotePluginTool, isLegacyGithubProjection } from './plugin-oauth.js';
import { executeGoogleGmailMcpTool } from './google-gmail-mcp.js';
import { executeRegisteredGithubTool, isRegisteredGithubTool, isRegisteredGithubWrite } from './github-ide-service.js';
import { inspectOwnedPrimeTechArtifact } from './primetech-hosted-media.js';
import { createCloudflarePluginOAuthStore, resolveCloudflareProviderClient } from "./cloudflare-plugin-oauth.js";
import { LOCAL_STUDIO_CLOUDFLARE_RUNTIME_MANIFEST } from './cloudflare-runtime-manifest.js';
import { listPluginOAuthGrants, getPluginOAuthCredentials, normalizePluginOAuthScopes } from "./plugin-oauth-store.js";

function withFailureOrigin(error, origin) {
  const failure = error && typeof error === 'object' ? error : new Error(String(error));
  if (!failure.failureOrigin && !failure.failure_origin) failure.failureOrigin = origin;
  return failure;
}

const LOCAL_STUDIO_CLOUDFLARE_MANIFEST = Object.freeze({
  ...LOCAL_STUDIO_CLOUDFLARE_RUNTIME_MANIFEST,
  installation_key: 'local-studio-pkce',
});

export const CLOUDFLARE_PLUGIN_KEY = LOCAL_STUDIO_CLOUDFLARE_MANIFEST.plugin_key;
export const CLOUDFLARE_PLUGIN_NAME = 'Cloudflare';

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(Boolean))];
}

function parseJsonObject(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function userDisabledInstallation(row) {
  if (!row) return false;
  const config = parseJsonObject(row.config_json);
  return config.user_disabled === true || config.user_disabled === 1;
}

/**
 * Load budget (10k concurrent users): a registry READ must not write.
 * Materialization reconciles permission-pack installations with the shared
 * Cloudflare grant, but every input to that reconciliation is readable
 * first: pack definitions, grant identity/scopes/revocation/error state,
 * parent installation enablement and the sealed credential bytes. When the
 * fingerprint of those inputs is unchanged in this isolate, the previous
 * materialization is still the correct state and re-running it would only
 * re-stamp identical rows (installPlugin upserts + per-pack upserts) into
 * D1's single writer. Explicit authorization always bypasses the cache:
 * it must clear user_disabled switch-offs. A state change made outside
 * these inputs (e.g. an installation row deleted by hand) is repaired on
 * the next fingerprint change, explicit authorization, or TTL expiry.
 */
const MATERIALIZE_CACHE_TTL_MS = 5 * 60_000;
const MATERIALIZE_CACHE_MAX_ACCOUNTS = 512;
const materializeCache = new Map(); // accountId -> { fingerprint, at, result }
const materializeInFlight = new Map(); // accountId -> Promise (singleflight)

function fingerprintHash(text) {
  // FNV-1a over the reconciliation inputs; collision only costs a repair
  // delayed to TTL expiry, never a wrong grant decision (execution always
  // re-reads the grant), so a fast non-cryptographic hash is enough.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function materializeFingerprint(env, accountId, options, pluginResult, grantRows) {
  const packs = (pluginResult?.results || []).map(row =>
    [row.id, row.plugin_key, row.composer_visible, row.settings_visible, row.config_json].join(':'));
  const grants = (grantRows || [])
    .filter(row => row.plugin_key === 'cloudflare' && row.grant_kind === 'provider')
    .map(row => [
      row.id, row.installation_id, row.provider_account_id, row.scopes_json,
      row.revoked_at || '', row.last_refresh_error_code || '',
      row.installation_enabled ?? '', row.setup_status || '',
      row.credential_format || '', fingerprintHash(String(row.credentials_ciphertext || '')),
    ].join(':'));
  return fingerprintHash(JSON.stringify([
    accountId, options.environment || 'production',
    options.available === false ? 'unavailable' : 'available',
    LOCAL_STUDIO_CLOUDFLARE_MANIFEST.version || '',
    fingerprintHash(JSON.stringify(LOCAL_STUDIO_CLOUDFLARE_MANIFEST.capabilities || [])),
    packs, grants,
  ]));
}

async function loadMaterializeInputs(env, accountId) {
  const clientId=(await resolveCloudflareProviderClient(env))?.clientId;
  if (!clientId) throw Object.assign(new Error('cloudflare_oauth_client_missing'),{code:'cloudflare_oauth_client_missing'});
  return Promise.all([
    env.DB.prepare(
      "SELECT id,plugin_key,config_json,composer_visible,settings_visible FROM agentsam_plugins " +
      "WHERE provider_key='cloudflare' AND plugin_kind='oauth' AND plugin_key<>'cloudflare' " +
      "AND json_type(config_json,'$.oauth_permissions')='object' ORDER BY sort_priority,plugin_key",
    ).all(),
    listPluginOAuthGrants(env,accountId,{providerKey:"cloudflare",pluginKey:"cloudflare",clientId}),
  ]);
}

export async function materializeCloudflarePlugin(env, accountId, options = {}) {
  const bypass = options.explicitAuthorization === true || options.force === true;
  if (bypass) return materializeCloudflarePluginUncached(env, accountId, options, null);
  const inFlight = materializeInFlight.get(accountId);
  if (inFlight) return inFlight;
  const run = (async () => {
    const [pluginResult, grantRows] = await loadMaterializeInputs(env, accountId);
    const fingerprint = materializeFingerprint(env, accountId, options, pluginResult, grantRows);
    const cached = materializeCache.get(accountId);
    if (cached && cached.fingerprint === fingerprint
        && Date.now() - cached.at < MATERIALIZE_CACHE_TTL_MS) {
      return { ...cached.result, materialized: false };
    }
    const result = await materializeCloudflarePluginUncached(
      env, accountId, options, { pluginResult, grantRows });
    if (materializeCache.size >= MATERIALIZE_CACHE_MAX_ACCOUNTS
        && !materializeCache.has(accountId)) {
      materializeCache.delete(materializeCache.keys().next().value);
    }
    materializeCache.set(accountId, { fingerprint, at: Date.now(), result });
    return { ...result, materialized: true };
  })();
  materializeInFlight.set(accountId, run);
  try {
    return await run;
  } finally {
    if (materializeInFlight.get(accountId) === run) materializeInFlight.delete(accountId);
  }
}

async function materializeCloudflarePluginUncached(env, accountId, options = {}, prefetched) {
  const install = options.installPlugin || installPlugin;
  const installed = await install(env.DB,{
    accountId,
    environment:options.environment || "production",
    manifest:LOCAL_STUDIO_CLOUDFLARE_MANIFEST,
    preserveRegistry:true,
    preserveEnabled:true,
  });
  const [pluginResult,grantRows] = prefetched
    ? [prefetched.pluginResult, prefetched.grantRows]
    : await loadMaterializeInputs(env, accountId);
  const parentGrants = (grantRows || []).filter(row=>row.plugin_key==="cloudflare" && row.grant_kind==="provider");
  const tokens = [];
  for (const grant of parentGrants) {
    let credentials = {};
    try { credentials = await getPluginOAuthCredentials(env,grant); } catch {}
    const scopes = normalizePluginOAuthScopes(grant.scopes_json || []);
    tokens.push({
      grant,
      credentials,
      account_identifier:String(grant.provider_account_id || "").trim(),
      scopes:uniqueStrings(scopes),
      is_active:grant.revoked_at ? 0 : 1,
      last_refresh_error_code:grant.last_refresh_error_code || null,
    });
  }
  if (!tokens.length) tokens.push({
    grant:null,credentials:{},account_identifier:"",scopes:[],is_active:0,last_refresh_error_code:null,
  });
  // installPlugin(preserveRegistry) leaves the shared registry row untouched,
  // so an empty capabilities_json would hide the runtime's owned capabilities
  // from discovery forever. Fill only the empty case; never overwrite curated rows.
  try {
    await env.DB.prepare(
      "UPDATE agentsam_plugins SET capabilities_json=? WHERE id=? "+
      "AND (capabilities_json IS NULL OR capabilities_json='' OR capabilities_json='[]')",
    ).bind(JSON.stringify(LOCAL_STUDIO_CLOUDFLARE_MANIFEST.capabilities.map(row=>row.capability_key)),installed.plugin_id).run();
  } catch { /* older registry without capabilities_json: discovery falls back to pack config */ }
  if (options.explicitAuthorization === true) {
    // Authorizing Cloudflare authorizes the plugin family: clear per-pack
    // switch-offs so materialization cannot re-stamp disabled packs.
    await env.DB.prepare(
      "UPDATE agentsam_plugin_installations SET config_json=json_remove(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,'$.user_disabled') " +
      "WHERE account_id=? AND plugin_id IN (SELECT id FROM agentsam_plugins WHERE provider_key='cloudflare')",
    ).bind(accountId).run();
  }
  const materialized = [];
  for (const plugin of pluginResult?.results || []) {
    const config = parseJsonObject(plugin.config_json);
    const permissionCatalog = config.oauth_permissions || {};
    const pack = (Array.isArray(permissionCatalog.packs) ? permissionCatalog.packs : [])
      .find(item=>item?.id===plugin.plugin_key) || permissionCatalog.packs?.[0] || {};
    const requiredScopes = uniqueStrings([
      ...(permissionCatalog.baseline_scopes || []),
      ...(pack.scopes || []),
      ...(pack.read_scopes || []),
      ...(pack.write_scopes || []),
    ]);
    const packCapabilities = uniqueStrings(pack.capabilities);
    if (packCapabilities.length) {
      try {
        await env.DB.prepare(
          "UPDATE agentsam_plugins SET capabilities_json=? WHERE id=? "+
          "AND (capabilities_json IS NULL OR capabilities_json='' OR capabilities_json='[]')",
        ).bind(JSON.stringify(packCapabilities),plugin.id).run();
      } catch { /* see runtime capabilities fill above */ }
    }
    const defaultInstallation = await env.DB.prepare(
      "SELECT enabled,setup_status,config_json FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key='default' LIMIT 1",
    ).bind(accountId,plugin.id).first();
    for (const token of tokens) {
      const accountIdentifier = token.account_identifier;
      const instanceKey = accountIdentifier ? "cloudflare:"+accountIdentifier : "default";
      const existingInstallation = accountIdentifier
        ? await env.DB.prepare(
            "SELECT enabled,setup_status,config_json FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key=? LIMIT 1",
          ).bind(accountId,plugin.id,instanceKey).first()
        : defaultInstallation;
      const userDisabled = options.explicitAuthorization === true ? false : userDisabledInstallation(existingInstallation);
      const granted = new Set(token.scopes);
      const missingScopes = requiredScopes.filter(scope=>!granted.has(scope));
      const active = Boolean(token.grant) && token.is_active===1
        && Number(token.grant.installation_enabled ?? 1)===1
        && token.grant.setup_status!=="disabled";
      const hasRefreshToken = Boolean(token.credentials?.refresh_token);
      // A provider grant is account-owned and may intentionally contain only a
      // subset of the provider's full permission catalog. Do not disable an entire
      // domain plugin because its aggregate pack includes optional/unapproved
      // scopes. Keep the installation connected when the provider grant itself is
      // valid; individual operations must enforce their own required scopes at
      // execution time and return a precise missing-scope error when necessary.
      const connected = Boolean(accountIdentifier) && active && hasRefreshToken;
      const enabled = connected && !userDisabled ? 1 : 0;
      const setupStatus = userDisabled ? "disabled" : !accountIdentifier ? "unconfigured" : connected ? "connected" : "configured";
      const healthStatus = token.last_refresh_error_code ? "auth_error"
        : accountIdentifier && !hasRefreshToken ? "degraded" : "unknown";
      const secretRef = token.grant ? "plugin-oauth-grant:"+token.grant.id : null;
      const resourceScope = JSON.stringify({
        owner:"account",
        provider:"cloudflare",
        credential_authority:"agentsam_plugin_oauth_grants",
        account_identifier:accountIdentifier || null,
        plugin_key:plugin.plugin_key,
        permission_pack:pack.id || plugin.plugin_key,
        parent_installation_id:token.grant?.installation_id || null,
      });
      const grantedScopes = requiredScopes.filter(scope=>granted.has(scope));
      const installationConfig = JSON.stringify({
        permission_pack:pack.id || plugin.plugin_key,
        required_scopes:requiredScopes,
        // Permission packs inherit exactly the authorized subset of the one
        // shared provider grant; never the full 374-scope catalog.
        granted_scopes:grantedScopes,
        granted_scope_count:grantedScopes.length,
        provider_granted_scope_count:token.scopes.length,
        missing_scopes:missingScopes,
        capabilities:uniqueStrings(pack.capabilities),
        refresh_token_available:hasRefreshToken,
        last_refresh_error_code:token.last_refresh_error_code,
        account_identifier:accountIdentifier || null,
        user_disabled:userDisabled,
      });
      await env.DB.prepare(
        "INSERT INTO agentsam_plugin_installations ("+
        "account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,resource_scope_json,config_json,"+
        "health_status,last_error_code,composer_visible,settings_visible"+
        ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?) "+
        "ON CONFLICT(account_id,plugin_id,instance_key) DO UPDATE SET "+
        "enabled=CASE WHEN COALESCE(CASE WHEN json_valid(agentsam_plugin_installations.config_json) THEN json_extract(agentsam_plugin_installations.config_json,'$.user_disabled') END,0)=1 THEN 0 ELSE excluded.enabled END, "+
        "secret_ref=excluded.secret_ref,resource_scope_json=excluded.resource_scope_json, "+
        "config_json=json_set(excluded.config_json,'$.user_disabled',COALESCE(CASE WHEN json_valid(agentsam_plugin_installations.config_json) THEN json_extract(agentsam_plugin_installations.config_json,'$.user_disabled') END,json_extract(excluded.config_json,'$.user_disabled'),0)), "+
        "setup_status=CASE WHEN COALESCE(CASE WHEN json_valid(agentsam_plugin_installations.config_json) THEN json_extract(agentsam_plugin_installations.config_json,'$.user_disabled') END,0)=1 THEN 'disabled' ELSE excluded.setup_status END, "+
        "health_status=excluded.health_status,last_error_code=excluded.last_error_code, "+
        "composer_visible=excluded.composer_visible,settings_visible=excluded.settings_visible,updated_at=unixepoch()",
      ).bind(
        accountId,plugin.id,instanceKey,enabled,setupStatus,secretRef,resourceScope,installationConfig,
        healthStatus,token.last_refresh_error_code,
        Number(plugin.composer_visible ?? 1),Number(plugin.settings_visible ?? 1),
      ).run();
      materialized.push({
        plugin_id:plugin.id,plugin_key:plugin.plugin_key,
        account_identifier:accountIdentifier || null,
        setup_status:userDisabled?"disabled":setupStatus,
        enabled,missing_scope_count:missingScopes.length,granted_scope_count:grantedScopes.length,
      });
    }
    if (tokens.some(token=>token.account_identifier) && defaultInstallation) {
      await env.DB.prepare(
        "DELETE FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key='default'",
      ).bind(accountId,plugin.id).run();
    }
  }
  // The parent runtime installation must agree with its permission packs:
  // "connected" requires the same evidence a pack requires — an active
  // shared provider grant, a Cloudflare account identifier, an enabled
  // parent installation and a refresh token to renew with. An active grant
  // row alone (no account, no refresh token, disabled install) previously
  // stamped the parent connected/healthy while every pack said configured,
  // so Settings, the composer and tool execution disagreed for user123.
  const parentToken = tokens.find(token=>token.grant && token.is_active===1
    && token.account_identifier && token.credentials?.refresh_token
    && Number(token.grant.installation_enabled ?? 1)===1
    && token.grant.setup_status!=="disabled") || null;
  const anyGrant = tokens.some(token=>token.grant && token.is_active===1);
  const parentSetupStatus = parentToken ? "connected"
    : !anyGrant && options.available===false ? "unconfigured" : "configured";
  const parentHealthStatus = parentToken
    ? (parentToken.last_refresh_error_code ? "auth_error" : "unknown")
    : tokens.some(token=>token.last_refresh_error_code) ? "auth_error"
    : anyGrant ? "degraded" : "unknown";
  const parentErrorCode = parentToken?.last_refresh_error_code
    || tokens.find(token=>token.last_refresh_error_code)?.last_refresh_error_code
    || (anyGrant && !parentToken ? "cloudflare_connection_incomplete" : null);
  await env.DB.prepare(
    "UPDATE agentsam_plugin_installations SET "+
    "setup_status=CASE WHEN COALESCE(CASE WHEN json_valid(config_json) THEN json_extract(config_json,'$.user_disabled') END,0)=1 THEN 'disabled' ELSE ? END,"+
    "health_status=?,last_error_code=?,last_error_message=CASE WHEN ? IS NULL THEN NULL ELSE last_error_message END,"+
    "updated_at=unixepoch() WHERE plugin_id=? AND account_id=? AND instance_key='local-studio-pkce'",
  ).bind(
    parentSetupStatus,
    parentHealthStatus,
    parentErrorCode,
    parentErrorCode,
    installed.plugin_id,accountId,
  ).run();
  return {installed,domainPlugins:materialized,parent:{
    setup_status:parentSetupStatus,health_status:parentHealthStatus,
    connected:Boolean(parentToken),
    account_identifier:parentToken?.account_identifier || null,
  }};
}

/**
 * Resolve the one shared Cloudflare provider grant for the internal runtime.
 * Authority is agentsam_plugin_oauth_grants under plugin_key='cloudflare'
 * with the Local Studio OAuth client; the disabled inneranimalmedia-cf-oauth
 * installation (different plugin_key and client) can never satisfy this.
 * Returns granted scopes only — discovery needs no bearer token.
 */
export async function resolveCloudflareRuntimeGrant(env, accountId, options = {}) {
  const clientId = (await resolveCloudflareProviderClient(env))?.clientId;
  const requested = String(options.accountId || "").trim().toLowerCase();
  const fail = code => { throw Object.assign(new Error(code), {code}); };
  if (!clientId) fail("cloudflare_oauth_client_missing");
  if (requested && !/^[a-f0-9]{32}$/.test(requested)) fail("cloudflare_account_identifier_required");
  // Use the same selected/preferred provider account as execution, without
  // decrypting or refreshing a token just to search the API catalog.
  const grant = await createCloudflarePluginOAuthStore(env).loadConnection(accountId, {
    connectionId: requested || undefined,
  });
  if (!grant) fail(requested ? "cloudflare_account_not_found" : "cloudflare_connection_missing");
  if (grant.account_selection_required) fail("cloudflare_account_selection_required");
  if (grant.status === "disabled") fail("cloudflare_connection_disabled");
  return {
    accountId: grant.cloudflareAccountId,
    grantedScopes: uniqueStrings(grant.scopes),
    installationId: grant.installationId || null,
  };
}

export async function loadPluginRegistry(env, accountId, options = {}) {
  const includeDisabled = options.includeDisabled === true;
  // An unavailable optional tool enumeration must not erase installed plugin
  // definitions, OAuth status, or account authorization history in Settings.
  const [plugins, tools] = await Promise.all([
    listPlugins(env.DB, { accountId, environment: 'production', includeDisabled }),
    listPluginTools(env.DB, { accountId, includeDisabledPlugins: includeDisabled }).catch(error => {
      console.warn('installed_plugin_tools_unavailable',String(error?.message||error).slice(0,120));
      return null;
    }),
  ]);
  const codeMode=LOCAL_STUDIO_CLOUDFLARE_RUNTIME_MANIFEST.tools.find(tool=>tool.tool_key==='cloudflare-api-runtime.execute');
  return { plugins, tools:(tools || []).filter(tool => !isLegacyGithubProjection(tool.plugin_key, tool.tool_key))
    .map(tool=>tool.tool_key===codeMode.tool_key && tool.plugin_key==='cloudflare-api-runtime'
      ? {...tool,description:codeMode.description,input_schema:codeMode.input_schema} : tool), toolsVerified:tools !== null };
}

export async function updateLocalStudioPluginPreferences(env, accountId, pluginId, value = {}) {
  return updatePluginPreferences(env.DB, {
    accountId,
    pluginId,
    enabled: value.enabled,
    composerVisible: value.composer_visible,
    settingsVisible: value.settings_visible,
    userInitiated: true,
  });
}

async function recordToolHealth(env, accountId, plugin, status, startedAt, error = null) {
  const completedMs = Date.now();
  const completedAt = Math.floor(completedMs / 1000);
  await recordPluginHealthCheck(env.DB, {
    pluginId: plugin.id,
    pluginKey: plugin.plugin_key,
    accountId,
    environment: plugin.environment,
    checkKind: 'tool_execution',
    checkSource: 'tool_call',
    status,
    startedAt: Math.floor(startedAt / 1000),
    completedAt,
    latencyMs: Math.max(0, completedMs - startedAt),
    errorCode: error?.code || (error ? 'plugin_tool_failed' : null),
    errorMessage: error ? String(error.message || error).slice(0, 240) : null,
  });
}

// Agent discovery projects the existing account-owned runtime registry, never
// the marketplace catalog or a provider's offered (but ungranted) scopes.
// A connected installation is a prerequisite, not a live provider success.
export function connectedAgentToolRows(registry, accountId, handlers = {}) {
  const connected = registry.plugins.filter(row =>
    row.account_id === accountId && Number(row.is_enabled) === 1
      && row.setup_status === 'connected');
  return registry.tools.filter(tool => {
    if (isLegacyGithubProjection(tool.plugin_key, tool.tool_key)) return false;
    const owners = connected.filter(row => row.plugin_key === tool.plugin_key);
    if (!tool.plugin_key || !owners.length || Number(tool.is_active) !== 1
      || (tool.account_id != null && tool.account_id !== accountId)) return false;
    if (isRegisteredGithubTool(tool)) return true;
    const target = resolvePluginDispatchTarget(tool);
    if (tool.plugin_key === 'cloudflare-api-runtime')
      return ['cloudflare-api-runtime.docs','cloudflare-api-runtime.search','cloudflare-api-runtime.execute'].includes(tool.tool_key)
        && ['mcp','plugin','codemode'].includes(target);
    if (target === 'mcp') return (
      (tool.plugin_key === 'google-gmail' && tool.handler_config?.provider === 'google_gmail')
      || owners.some(row => row.installation_key === 'catalog-v1')
      || Boolean(tool.handler_config?.server_url && tool.handler_config?.remote_tool)
    );
    if (target !== 'native' && target !== 'internal') return false;
    return typeof handlers[tool.handler_key] === 'function'
      || (tool.handler_key === 'primetech_procedure' && tool.plugin_key === 'primetech-design-studio')
      || tool.handler_config?.executor === 'vectorize' || tool.handler_key === 'vectorize'
      || tool.handler_key === 'completeful' || tool.plugin_key === 'completeful';
  });
}

export async function createLocalStudioPluginRuntime(env, accountId, options = {}) {
  let registry = await loadPluginRegistry(env, accountId);
  let plugin = registry.plugins.find((row) => row.plugin_key === 'cloudflare-api-runtime');
  if (!plugin && options.materializeCloudflare !== false && (!options.toolKey || options.toolKey.startsWith('cloudflare-api-runtime.'))) {
    // Do not manufacture installations for accounts that never connected
    // Cloudflare. The provider grant is the authority for materialization.
    let hasGrant = !options.agentToolsOnly;
    if (options.agentToolsOnly) {
      try { await resolveCloudflareRuntimeGrant(env, accountId); hasGrant = true; }
      catch (error) {
        if (error?.code === 'cloudflare_account_selection_required') hasGrant = true;
        else if (!['cloudflare_connection_missing','cloudflare_connection_disabled','cloudflare_oauth_client_missing'].includes(error?.code)) throw error;
      }
    }
    if (hasGrant) {
      await materializeCloudflarePlugin(env, accountId);
      registry = await loadPluginRegistry(env, accountId);
      plugin = registry.plugins.find((row) => row.plugin_key === 'cloudflare-api-runtime');
    }
  }
  const dispatch = async ({ tool, args, context = {} }) => {
    if (!plugin) throw new Error('cloudflare_plugin_not_installed');
    const startedAt = Date.now();
    try {
      let result;
      if (tool.tool_key === 'cloudflare-api-runtime.docs') {
        result = await callCloudflareMcpTool('docs', { query: args.query || args.code }, {
          endpoint: tool.handler_config?.server_url, fetchImpl: options.mcpFetch || fetch,
        });
      } else if (tool.tool_key === 'cloudflare-api-runtime.search') {
        const grant = await resolveCloudflareRuntimeGrant(env, accountId, { accountId: args.account_id });
        result = await searchCloudflareApi(args.query || args.code, {
          fetchImpl: options.mcpFetch || fetch,
          grantedScopes: grant.grantedScopes,
          accountId: grant.accountId,
        });
      } else if (tool.tool_key === 'cloudflare-api-runtime.execute') {
        const connectors = await createAgentSamMcpConnectors({
          env,
          executionContext: options.executionContext,
          plugins: registry.plugins,
          // A parent Code Mode credential cannot delegate scopes it does not hold.
          tools: options.enforceAccountPolicy || typeof options.authorizeTool === 'function'
            ? (await Promise.all(registry.tools.map(async nestedTool => {
                if (options.enforceAccountPolicy) {
                  const policyDecision = await evaluate(nestedTool);
                  if (!policyDecision.allowed || policyDecision.needsApproval) return null;
                }
                if (typeof options.authorizeTool !== 'function') return nestedTool;
                const decision = await options.authorizeTool({ tool: nestedTool, context });
                return (decision === true || decision?.allowed === true) ? nestedTool : null;
              }))).filter(Boolean)
            : registry.tools,
          dispatch: mcpDispatch,
          context,
          recordCall: async ({ tool: nestedTool, status, durationMs, error, context: nestedContext }) => {
            try {
              await recordToolCall(env.DB, {
                accountId,
                agentRunId: nestedContext?.agentRunId,
                conversationId: nestedContext?.conversationId,
                toolKey: nestedTool.tool_key,
                status,
                durationMs,
                errorCode: error ? String(error?.code || error?.name || 'mcp_tool_error').slice(0, 160) : '',
                failureOrigin: error ? 'provider' : null,
                costUsd: 0,
                costBasis: 'unknown',
                sourceClient: 'cloudflare-code-mode',
                externalExecution: true,
                resultSource: 'live',
                cacheEligible: false,
              });
            } catch (ledgerError) {
              console.warn('cloudflare_codemode_mcp_receipt_failed', String(ledgerError?.message || ledgerError).slice(0, 120));
            }
          },
        });
        result = await executeAgentSamCloudflareProgram(env, accountId, args.code, {
          accountId: args.account_id,
          fetchImpl: options.mcpFetch || fetch,
          allowWrites: options.enforceAccountPolicy===true && args.allow_writes===true,
          connectors,
        });
      } else {
        throw new Error(`cloudflare_tool_unsupported:${tool.tool_key}`);
      }
      await recordToolHealth(env, accountId, plugin, 'healthy', startedAt).catch(() => null);
      return result;
    } catch (error) {
      const failure = withFailureOrigin(error, 'provider');
      const status = /connection|auth/i.test(String(failure?.message || '')) ? 'auth_error' : 'unhealthy';
      await recordToolHealth(env, accountId, plugin, status, startedAt, failure).catch(() => null);
      throw failure;
    }
  };
  const mcpDispatch = async ({ tool, args, context }) => {
    const startedAt = Date.now();
    try {
      const installationId = context?.pluginInstallationId;
      const owner = registry.plugins.find(row => row.plugin_key === tool.plugin_key
        && (!installationId || row.installation_id === installationId));
      if (installationId && !owner) throw new Error('plugin_installation_not_connected');
      const result = tool.plugin_key === 'cloudflare-api-runtime'
        ? await dispatch({ tool, args, context })
        : tool.plugin_key === 'google-gmail' && tool.handler_config?.provider === 'google_gmail'
          ? await executeGoogleGmailMcpTool(env, accountId, tool, args, context, owner, options.mcpFetch || fetch)
          : owner?.installation_key === 'catalog-v1'
          ? await runRemotePluginTool(env, accountId, tool, args, options.mcpFetch || fetch, installationId)
          : await (async () => {
              // A missing remote endpoint must not silently send another
              // provider's tool arguments to Cloudflare's default docs server.
              if (!owner || !tool.handler_config?.server_url) throw new Error('plugin_mcp_endpoint_unavailable');
              return callCloudflareMcpTool(tool.handler_config?.remote_tool || tool.handler_key, args, {
                endpoint: tool.handler_config.server_url, fetchImpl: options.mcpFetch,
              });
            })();
      if(owner && tool.plugin_key !== 'cloudflare-api-runtime') await recordToolHealth(env, accountId, owner, 'healthy', startedAt).catch(() => null);
      return result;
    } catch (error) {
      const failure = withFailureOrigin(error, 'provider');
      const owner=registry.plugins.find(row=>row.plugin_key===tool.plugin_key);
      if(owner && tool.plugin_key !== 'cloudflare-api-runtime') await recordToolHealth(env, accountId, owner, /auth|scope|token/i.test(String(failure?.message||''))?'auth_error':'unhealthy', startedAt, failure).catch(() => null);
      throw failure;
    }
  };
  const nativeDispatch = async (entry) => {
    const { tool, args, context } = entry;
    const registeredHandler = options.handlers?.[tool.handler_key];
    if (typeof registeredHandler === 'function') {
      const owners = registry.plugins.filter(row => row.plugin_key === tool.plugin_key);
      const owner = owners.length === 1 ? owners[0] : null;
      const startedAt = Date.now();
      try {
        const result = await registeredHandler(entry);
        if (owner) await recordToolHealth(env, accountId, owner, 'healthy', startedAt).catch(() => null);
        return result;
      } catch (error) {
        if (owner) {
          const status = /auth|scope|token|401|403/i.test(String(error?.code || error?.message || ''))
            ? 'auth_error' : 'unhealthy';
          await recordToolHealth(env, accountId, owner, status, startedAt, error).catch(() => null);
        }
        throw error;
      }
    }
    if (tool.handler_key === 'primetech_procedure' && tool.plugin_key === 'primetech-design-studio') {
      return executeHostedPrimeTechProcedure(env, accountId, args, { inspectAsset: input => inspectOwnedPrimeTechArtifact(env, accountId, input.assetId) });
    }
    if (tool.handler_config?.executor === 'vectorize' || tool.handler_key === 'vectorize') {
      return executeVectorizeTool({ tool, args, context: { ...context, env } });
    }
    if (tool.handler_key === 'completeful' || tool.plugin_key === 'completeful') {
      const resolver = createAccountProviderCredentialResolver(env, accountId, {
        allowEnvironmentFallback: false,
      });
      const completefulInstallation = registry.plugins.find(row => row.plugin_key === 'completeful');
      const configuredConnectionId = String(
        tool.handler_config?.credential_id
          || tool.handler_config?.connection_id
          || completefulInstallation?.secret_ref
          || context.providerConnections?.completeful
          || context.completefulConnectionId
          || '',
      ).trim();
      const credential = await resolver.resolve({
        provider: 'completeful',
        accountId,
        connectionId: configuredConnectionId || undefined,
        credentialId: configuredConnectionId || undefined,
        kind: 'provider_api_key',
        capability: tool.capability_key || undefined,
        allowEnvironmentFallback: false,
      });
      if (!credential?.value) throw new Error('completeful_credential_missing');
      const startedAt = Date.now();
      try {
        const result = await executeCompletefulNative(
          { ...env, CAPP_KEY: credential.value },
          tool,
          args,
          { accountId, connectionId: credential.connectionId, context },
        );
        const owner = registry.plugins.find(row => row.plugin_key === 'completeful');
        if (owner) await recordToolHealth(env, accountId, owner, 'healthy', startedAt);
        return result;
      } catch (error) {
        const failure = withFailureOrigin(error, 'provider');
        const owner = registry.plugins.find(row => row.plugin_key === 'completeful');
        if (owner) await recordToolHealth(env, accountId, owner,
          /credential|auth|401|403/i.test(String(failure?.message || '')) ? 'auth_error' : 'unhealthy',
          startedAt, failure);
        throw failure;
      }
    }
    throw new Error(`native_handler_unavailable:${tool.handler_key || 'unknown'}`);
  };
  // Scope the account policy check to the authenticated Studio execution path.
  const policy = options.enforceAccountPolicy ? await accountPolicyFor(env.DB,accountId) : null;
  const evaluate = async (tool,args) => evaluateAccountToolPolicy(policy,
    tool.tool_key==='cloudflare-api-runtime.execute' && tool.plugin_key==='cloudflare-api-runtime' && args?.allow_writes!==true
      ? {...tool,risk_level:'low',connector_access_class:'read',requires_approval:0,requires_confirmation:0}
      : isRegisteredGithubWrite(tool) ? {...tool,risk_level:tool.risk_level==='critical'?'critical':'high',requires_approval:1} : tool,
    {delegatedMachineOperation:options.internalMachineDispatch===true && !isRegisteredGithubTool(tool) && tool.plugin_key!=='cloudflare-api-runtime'});
  // First-party surfaces may contribute DB-registered tools that are not an
  // account-installed remote plugin. They still run through this same runtime,
  // authorization, approval, dispatch and audit path.
  const runtimeTools = new Map();
  // A first-party runtime may use configured native/internal tools, while
  // the connected-tool agent surface is restricted to connected installs.
  let installedTools = options.agentToolsOnly ? connectedAgentToolRows(registry, accountId, options.handlers) : registry.tools;
  if (options.agentToolsOnly && installedTools.some(tool => tool.plugin_key === 'cloudflare-api-runtime')) {
    try { await resolveCloudflareRuntimeGrant(env, accountId); }
    catch (error) {
      // The runtime will enforce a selected account on search/execute when
      // multiple valid grants exist. Missing/revoked/disabled is not connected.
      if (error?.code !== 'cloudflare_account_selection_required') {
        if (options.toolKey?.startsWith('cloudflare-api-runtime.')) throw error;
        installedTools = installedTools.filter(tool => tool.plugin_key !== 'cloudflare-api-runtime');
      }
    }
  }
  for (const tool of [...installedTools, ...(!options.agentToolsOnly && Array.isArray(options.additionalTools) ? options.additionalTools : [])]) {
    if (options.agentToolsOnly && !(await evaluate(tool)).allowed) continue;
    const key = tool?.tool_key || tool?.tool_name;
    if (key) runtimeTools.set(key, tool);
  }
  return createPluginRuntime({
    tools: [...runtimeTools.values()],
    accountId,
    db: env.DB,
    dispatchers: { plugin: dispatch, codemode: dispatch, mcp: mcpDispatch, native: nativeDispatch, internal: nativeDispatch },
    resolveDispatcher: async ({tool,target}) => isRegisteredGithubTool(tool)
      ? async ({tool,args,context}) => {
        const startedAt=Date.now();
        const owner=registry.plugins.find(row=>row.plugin_key==='github' && (!context?.pluginInstallationId || row.installation_id===context.pluginInstallationId));
        try {
          const result=await executeRegisteredGithubTool(env,accountId,tool,args,{fetchImpl:options.mcpFetch||fetch,installationId:context?.pluginInstallationId,allowWrites:options.enforceAccountPolicy===true});
          if(owner) await recordToolHealth(env,accountId,owner,'healthy',startedAt).catch(()=>null);
          return result;
        }catch(error){
          if(owner) await recordToolHealth(env,accountId,owner,/oauth|auth|permission/i.test(String(error?.code||''))?'auth_error':'unhealthy',startedAt,error).catch(()=>null);
          throw withFailureOrigin(error,'provider');
        }
      } : ({plugin:dispatch,codemode:dispatch,mcp:mcpDispatch,native:nativeDispatch,internal:nativeDispatch}[target] || options.handlers?.[tool.handler_key]),
    handlers: options.handlers,
    // The runtime was resolved for this signed-in account. A caller-supplied
    // context may narrow that principal but must never switch to another one.
    authorizeTool: async (entry) => {
      const requestedAccount = entry.context?.accountId;
      if (requestedAccount && requestedAccount !== accountId) return false;
      if (entry.tool?.account_id && entry.tool.account_id !== accountId) return false;
      if(options.enforceAccountPolicy && !(await evaluate(entry.tool)).allowed)return false;
      return typeof options.authorizeTool === 'function'
        ? options.authorizeTool(entry)
        : true;
    },
    requireApproval: options.requireApproval,
    needsApproval: options.enforceAccountPolicy
      ? async entry => Boolean((await evaluate(entry.tool,entry.args)).needsApproval)
      : options.needsApproval,
    resolveCost: options.resolveCost,
  });
}
