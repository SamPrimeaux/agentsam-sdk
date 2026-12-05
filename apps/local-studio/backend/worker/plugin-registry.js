import { accountPolicyFor, evaluateAccountToolPolicy, getAccountToolGrants } from "./account-policy.js";
import {
  installPlugin,
  listPlugins,
  listPluginTools,
  updatePluginPreferences,
  recordPluginHealthCheck,
  createPluginRuntime,
  executeVectorizeTool,
  executeHostedPrimeTechProcedure,
} from '@inneranimalmedia/agentsam-sdk/plugins';
import { callCloudflareMcpTool, executeAgentSamCloudflareProgram, searchCloudflareApi } from './cloudflare-code-mode.js';
import { executeCompletefulNative } from './completeful-native.js';
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';
import { runRemotePluginTool } from './plugin-oauth.js';
import { inspectOwnedPrimeTechArtifact } from './primetech-hosted-media.js';
import { LOCAL_STUDIO_CLOUDFLARE_RUNTIME_MANIFEST } from './cloudflare-runtime-manifest.js';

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
  return config.user_disabled === true || config.user_disabled === 1
    ? true
    : config.user_disabled === false || config.user_disabled === 0
      ? false
      : row.setup_status === 'disabled';
}

export async function materializeCloudflarePlugin(env, accountId, options = {}) {
  const install = options.installPlugin || installPlugin;
  const installed = await install(env.DB, {
    accountId,
    environment: options.environment || 'production',
    manifest: LOCAL_STUDIO_CLOUDFLARE_MANIFEST,
    preserveRegistry: true,
    preserveEnabled: true,
  });

  // Domain plugins own scope packs. Their credentials remain one account-owned
  // Local Studio token per Cloudflare account, never an InnerAnimalMedia grant.
  const oauthClientId = String(options.oauthClientId || env.CLOUDFLARE_OAUTH_CLIENT_ID || '').trim();
  const [pluginResult, tokenResult] = await Promise.all([
    env.DB.prepare(
      "SELECT id,plugin_key,config_json,composer_visible,settings_visible FROM agentsam_plugins " +
      "WHERE provider_key='cloudflare' AND plugin_kind='oauth' AND plugin_key<>'cloudflare' " +
      "AND json_type(config_json,'$.oauth_permissions')='object' ORDER BY sort_priority,plugin_key",
    ).all(),
    oauthClientId
      ? env.DB.prepare(
          "SELECT account_identifier,scopes,is_active,revoked_at,last_refresh_error_code,refresh_token_encrypted FROM user_oauth_tokens " +
          "WHERE account_id=? AND LOWER(provider)='cloudflare' AND oauth_owner='local-studio' " +
          "AND oauth_client_id IN (?, 'legacy-local-studio') " +
          "AND length(account_identifier)=32 AND lower(account_identifier) NOT GLOB '*[^0-9a-f]*' " +
          "ORDER BY updated_at DESC",
        ).bind(accountId, oauthClientId).all()
      : Promise.resolve({ results: [] }),
  ]);
  const plugins = pluginResult?.results || [];
  const tokens = tokenResult?.results?.length
    ? tokenResult.results
    : [{ account_identifier: null, scopes: '', is_active: 0, revoked_at: null, last_refresh_error_code: null, refresh_token_encrypted: null }];
  const materialized = [];

  for (const plugin of plugins) {
    const config = parseJsonObject(plugin.config_json);
    const permissionCatalog = config.oauth_permissions || {};
    const pack = (Array.isArray(permissionCatalog.packs) ? permissionCatalog.packs : [])
      .find(item => item?.id === plugin.plugin_key) || permissionCatalog.packs?.[0] || {};
    const requiredScopes = uniqueStrings([
      ...(permissionCatalog.baseline_scopes || []),
      ...(pack.scopes || []),
      ...(pack.read_scopes || []),
      ...(pack.write_scopes || []),
    ]);
    const defaultInstallation = await env.DB.prepare(
      "SELECT enabled,setup_status,config_json FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key='default' LIMIT 1",
    ).bind(accountId, plugin.id).first();
    const globallyDisabled = userDisabledInstallation(defaultInstallation);

    for (const token of tokens) {
      const accountIdentifier = String(token.account_identifier || '').trim();
      const instanceKey = accountIdentifier ? 'cloudflare:' + accountIdentifier : 'default';
      const existingInstallation = accountIdentifier
        ? await env.DB.prepare(
            "SELECT enabled,setup_status,config_json FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key=? LIMIT 1",
          ).bind(accountId, plugin.id, instanceKey).first()
        : defaultInstallation;
      const userDisabled = globallyDisabled || userDisabledInstallation(existingInstallation);
      const grantedScopes = uniqueStrings(String(token.scopes || '').split(/\s+/));
      const granted = new Set(grantedScopes);
      const missingScopes = requiredScopes.filter(scope => !granted.has(scope));
      const active = Boolean(token.is_active) && !token.revoked_at;
      const connected = Boolean(accountIdentifier) && active && missingScopes.length === 0;
      const enabled = connected && !userDisabled ? 1 : 0;
      const setupStatus = userDisabled ? 'disabled' : !accountIdentifier ? 'unconfigured' : connected ? 'connected' : 'configured';
      const hasRefreshToken = Boolean(token.refresh_token_encrypted);
      const healthStatus = accountIdentifier && !active ? 'auth_error'
        : accountIdentifier && missingScopes.length ? 'degraded'
        : accountIdentifier && !hasRefreshToken ? 'degraded' : 'unknown';
      const secretRef = accountIdentifier ? 'oauth:cloudflare:' + accountIdentifier : null;
      const resourceScope = JSON.stringify({
        owner: 'account',
        provider: 'cloudflare',
        oauth_connection_table: 'user_oauth_tokens',
        account_identifier: accountIdentifier || null,
        plugin_key: plugin.plugin_key,
        permission_pack: pack.id || plugin.plugin_key,
      });
      const installationConfig = JSON.stringify({
        permission_pack: pack.id || plugin.plugin_key,
        required_scopes: requiredScopes,
        granted_scope_count: grantedScopes.length,
        missing_scopes: missingScopes,
        refresh_token_available: hasRefreshToken,
        last_refresh_error_code: token.last_refresh_error_code || null,
        account_identifier: accountIdentifier || null,
        user_disabled: userDisabled,
      });
      const result = await env.DB.prepare(
        "INSERT INTO agentsam_plugin_installations (" +
        "account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,resource_scope_json,config_json," +
        "health_status,last_error_code,composer_visible,settings_visible" +
        ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?) " +
        "ON CONFLICT(account_id,plugin_id,instance_key) DO UPDATE SET " +
        "enabled=CASE WHEN COALESCE(CASE WHEN json_valid(agentsam_plugin_installations.config_json) THEN json_extract(agentsam_plugin_installations.config_json,'$.user_disabled') END,CASE WHEN agentsam_plugin_installations.setup_status='disabled' THEN 1 ELSE 0 END)=1 THEN 0 ELSE excluded.enabled END, " +
        "secret_ref=excluded.secret_ref,resource_scope_json=excluded.resource_scope_json, " +
        "config_json=json_set(excluded.config_json,'$.user_disabled',COALESCE(CASE WHEN json_valid(agentsam_plugin_installations.config_json) THEN json_extract(agentsam_plugin_installations.config_json,'$.user_disabled') END,json_extract(excluded.config_json,'$.user_disabled'),CASE WHEN agentsam_plugin_installations.setup_status='disabled' THEN 1 ELSE 0 END)), " +
        "setup_status=CASE WHEN COALESCE(CASE WHEN json_valid(agentsam_plugin_installations.config_json) THEN json_extract(agentsam_plugin_installations.config_json,'$.user_disabled') END,CASE WHEN agentsam_plugin_installations.setup_status='disabled' THEN 1 ELSE 0 END)=1 THEN 'disabled' ELSE excluded.setup_status END, " +
        "health_status=excluded.health_status,last_error_code=excluded.last_error_code, " +
        "composer_visible=excluded.composer_visible,settings_visible=excluded.settings_visible,updated_at=unixepoch()",
      ).bind(
        accountId, plugin.id, instanceKey, enabled, setupStatus, secretRef, resourceScope, installationConfig,
        healthStatus, active ? null : token.last_refresh_error_code || null,
        Number(plugin.composer_visible ?? 1), Number(plugin.settings_visible ?? 1),
      ).run();
      materialized.push({
        plugin_id: plugin.id,
        plugin_key: plugin.plugin_key,
        account_identifier: accountIdentifier || null,
        setup_status: userDisabled ? 'disabled' : setupStatus,
        enabled,
        missing_scope_count: missingScopes.length,
        result,
      });
    }

    if (tokens.some(token => /^[a-f0-9]{32}$/i.test(String(token.account_identifier || '').trim())) && defaultInstallation) {
      await env.DB.prepare(
        "DELETE FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key='default'",
      ).bind(accountId, plugin.id).run();
    }
  }

  // Registry materialization is not a health check. Actual tool executions
  // record their own results in recordToolHealth below.
  await env.DB.prepare(
    "UPDATE agentsam_plugin_installations SET setup_status=?, " +
    "health_status=CASE WHEN ? THEN health_status ELSE 'unknown' END, " +
    "last_error_code=CASE WHEN ? THEN last_error_code ELSE NULL END, " +
    "last_error_message=CASE WHEN ? THEN last_error_message ELSE NULL END, updated_at=unixepoch() " +
    "WHERE plugin_id=? AND account_id=? AND instance_key='local-studio-pkce'",
  ).bind(
    options.connected ? 'connected' : options.available === false ? 'unconfigured' : 'configured',
    options.connected ? 1 : 0,
    options.connected ? 1 : 0,
    options.connected ? 1 : 0,
    installed.plugin_id,
    accountId,
  ).run();
  return { installed, domainPlugins: materialized };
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
  return { plugins, tools:tools || [], toolsVerified:tools !== null };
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

export async function createLocalStudioPluginRuntime(env, accountId, options = {}) {
  let registry = await loadPluginRegistry(env, accountId);
  let plugin = registry.plugins.find((row) => row.plugin_key === 'cloudflare-api-runtime');
  if (!plugin && options.materializeCloudflare !== false && (!options.toolKey || options.toolKey.startsWith('cloudflare-api-runtime.'))) {
    await materializeCloudflarePlugin(env, accountId, { connected: true });
    registry = await loadPluginRegistry(env, accountId);
    plugin = registry.plugins.find((row) => row.plugin_key === 'cloudflare-api-runtime');
  }
  const dispatch = async ({ tool, args }) => {
    if (!plugin) throw new Error('cloudflare_plugin_not_installed');
    const startedAt = Date.now();
    try {
      let result;
      if (tool.tool_key === 'cloudflare-api-runtime.docs' || tool.tool_key === 'cloudflare-api-runtime.search') {
        result = await searchCloudflareApi(args.query || args.code);
      } else if (tool.tool_key === 'cloudflare-api-runtime.execute') {
        result = await executeAgentSamCloudflareProgram(env, accountId, args.code);
      } else {
        throw new Error(`cloudflare_tool_unsupported:${tool.tool_key}`);
      }
      await recordToolHealth(env, accountId, plugin, 'healthy', startedAt);
      return result;
    } catch (error) {
      const failure = withFailureOrigin(error, 'provider');
      const status = /connection|auth/i.test(String(failure?.message || '')) ? 'auth_error' : 'unhealthy';
      await recordToolHealth(env, accountId, plugin, status, startedAt, failure);
      throw failure;
    }
  };
  const mcpDispatch = async ({ tool, args, context }) => {
    const startedAt = Date.now();
    try {
      const owner = registry.plugins.find(row => row.plugin_key === tool.plugin_key);
      const result = tool.plugin_key === 'cloudflare-api-runtime'
        ? await dispatch({ tool, args, context })
        : owner?.installation_key === 'catalog-v1'
          ? await runRemotePluginTool(env, accountId, tool, args, options.mcpFetch || fetch)
          : await callCloudflareMcpTool(tool.handler_config?.remote_tool || tool.handler_key, args, {
              endpoint: tool.handler_config?.server_url,
            });
      if(owner && tool.plugin_key !== 'cloudflare-api-runtime') await recordToolHealth(env, accountId, owner, 'healthy', startedAt);
      return result;
    } catch (error) {
      const failure = withFailureOrigin(error, 'provider');
      const owner=registry.plugins.find(row=>row.plugin_key===tool.plugin_key);
      if(owner && tool.plugin_key !== 'cloudflare-api-runtime') await recordToolHealth(env, accountId, owner, /auth|scope|token/i.test(String(failure?.message||''))?'auth_error':'unhealthy', startedAt, failure);
      throw failure;
    }
  };
  const nativeDispatch = async (entry) => {
    const { tool, args, context } = entry;
    const registeredHandler = options.handlers?.[tool.handler_key];
    if (typeof registeredHandler === 'function') return registeredHandler(entry);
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
  const evaluate = async tool => evaluateAccountToolPolicy(policy,tool,await getAccountToolGrants(env.DB,accountId,tool.tool_key));
  // First-party surfaces may contribute DB-registered tools that are not an
  // account-installed remote plugin. They still run through this same runtime,
  // authorization, approval, dispatch and audit path.
  const runtimeTools = new Map();
  for (const tool of [...registry.tools, ...(Array.isArray(options.additionalTools) ? options.additionalTools : [])]) {
    const key = tool?.tool_key || tool?.tool_name;
    if (key) runtimeTools.set(key, tool);
  }
  return createPluginRuntime({
    tools: [...runtimeTools.values()],
    accountId,
    db: env.DB,
    dispatchers: { plugin: dispatch, codemode: dispatch, mcp: mcpDispatch, native: nativeDispatch, internal: nativeDispatch },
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
    needsApproval: (options.enforceAccountPolicy || typeof options.needsApproval === 'function')
      ? async entry => Boolean(
          (options.enforceAccountPolicy && (await evaluate(entry.tool)).needsApproval) ||
          (typeof options.needsApproval === 'function' && await options.needsApproval(entry))
        )
      : undefined,
    resolveCost: options.resolveCost,
  });
}
