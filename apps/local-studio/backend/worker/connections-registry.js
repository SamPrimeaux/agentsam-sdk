import {
  cloudflareConnectionSafeStatus,
  loadCloudflareConnectionRecord,
} from "@inneranimalmedia/agentsam-connector-cloudflare";
import { CLOUDFLARE_PLUGIN_KEY, CLOUDFLARE_PLUGIN_NAME, loadPluginRegistry, materializeCloudflarePlugin } from "./plugin-registry.js";
import { listAccountSideStages } from "./plugin-side-stages.js";
import { listPluginOAuthGrants } from "./plugin-oauth-store.js";
import { createPluginOAuthPermissionRegistry } from "./cloudflare-plugin-permission-registry.js";
import { listMachines } from "./machine-pairing.js";
import { createLoadGuard } from "./load-guard.js";

// One registry fanout per account at a time per isolate, bounded across
// accounts; excess load sheds as retryable 503 instead of piling onto D1.
const registryLoadGuard = createLoadGuard({ maxConcurrent: 32, maxQueue: 128, queueWaitMs: 3_000 });

export const BYOK_PROVIDER_DEFINITIONS = Object.freeze([
  { provider: "openai", service: "openai", label: "OpenAI" },
  { provider: "anthropic", service: "anthropic", label: "Anthropic" },
  { provider: "gemini", service: "gemini", label: "Google Gemini" },
  { provider: "xai", service: "xai", label: "xAI" },
  { provider: "cursor", service: "cursor", label: "Cursor" },
]);

function parseMetadata(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function canonicalByokProvider(serviceName) {
  const service = String(serviceName || "").trim().toLowerCase();
  return service === "grok" ? "xai" : service;
}


function safeStringArray(value) {
  return Array.isArray(value)
    ? value.map((item) => String(item || "").trim()).filter(Boolean)
    : [];
}

function safeCloudflarePermissionPack(plugin) {
  if (plugin?.provider_key !== "cloudflare") return null;
  const packs = Array.isArray(plugin.config?.oauth_permissions?.packs)
    ? plugin.config.oauth_permissions.packs : [];
  const pack = packs.find((item) => item && item.id === plugin.plugin_key);
  if (!pack) return null;
  const install = plugin.install_config && typeof plugin.install_config === "object"
    ? plugin.install_config : {};
  return {
    id: String(pack.id || plugin.plugin_key),
    label: typeof pack.label === "string" ? pack.label : plugin.display_name,
    description: typeof pack.description === "string" ? pack.description : "",
    granted_scopes: safeStringArray(install.granted_scopes),
    granted_scope_count: Array.isArray(install.granted_scopes)
      ? install.granted_scopes.length
      : Math.max(0, Number(install.granted_scope_count || 0)),
    required_scope_count: Array.isArray(install.required_scopes) ? install.required_scopes.length : 0,
    missing_scopes: safeStringArray(install.missing_scopes),
    refresh_token_available: install.refresh_token_available === true,
    capabilities: safeStringArray(pack.capabilities),
  };
}
function isCloudflarePermissionDefinition(plugin) {
  return plugin?.provider_key === "cloudflare" &&
    plugin?.plugin_kind === "oauth" &&
    plugin?.plugin_key !== CLOUDFLARE_PLUGIN_KEY &&
    Boolean(plugin?.config?.oauth_permissions && typeof plugin.config.oauth_permissions === "object");
}

// Whitelisted GitHub App installation snapshot: the permissions GitHub
// actually granted, beside AgentSam's descriptive capability lanes. Never
// pass raw resource_scope through (it carries repositories + sync internals).
export function safeGithubAppInstallations(plugin) {
  if (plugin?.provider_key !== "github") return null;
  const rows = Array.isArray(plugin.resource_scope?.github_app_installations)
    ? plugin.resource_scope.github_app_installations : [];
  if (!rows.length) return null;
  return rows.map((row) => {
    const permissions = {};
    for (const [name, level] of Object.entries(row?.permissions || {})) {
      if (["read", "write", "admin"].includes(String(level))) permissions[String(name)] = String(level);
    }
    return {
      account_login: typeof row?.account_login === "string" ? row.account_login : "",
      account_type: typeof row?.account_type === "string" ? row.account_type : "",
      repository_selection: typeof row?.repository_selection === "string" ? row.repository_selection : "unknown",
      repository_count: row?.repository_count == null ? null : Number(row.repository_count),
      status: typeof row?.status === "string" ? row.status : "unknown",
      permissions_status: typeof row?.permissions_status === "string" ? row.permissions_status : "observed",
      last_synced_at: Number(row?.last_synced_at) || null,
      permissions,
    };
  });
}

export function safePluginSettingsRecord(plugin, tools = []) {
  // Container engines own no tools of their own: the container.* operations are
  // registered once and shared by every engine.
  const sharesContainerTools = ['apple-container', 'agentsam-docker-engine'].includes(plugin.plugin_key);
  const pluginTools = tools.filter((tool) => tool.plugin_key === plugin.plugin_key
    || (sharesContainerTools && String(tool.tool_key || '').startsWith('agentsam.container.')));
  const disconnectUrl =
    typeof plugin.config?.disconnect_url === "string" &&
    plugin.config.disconnect_url.startsWith("/")
      ? plugin.config.disconnect_url
      : null;
  const profile = plugin.install_config?.profile && typeof plugin.install_config.profile === "object"
    ? plugin.install_config.profile : {};
  return {
    id: plugin.id,
    plugin_key: plugin.plugin_key,
    provider_key: plugin.provider_key,
    installation_key: plugin.installation_key,
    ui_destination: ["runtime","brand","campaign"].includes(plugin.config?.ui?.destination)
      ? plugin.config.ui.destination : "details",
    connection_ref: plugin.connection_ref || null,
    environment: plugin.environment,
    plugin_kind: plugin.plugin_kind,
    category: plugin.category,
    installed_at: Number(plugin.created_at) || null,
    version: typeof plugin.version === "string" ? plugin.version : null,
    endpoint_url: typeof plugin.endpoint_url === "string" ? plugin.endpoint_url : null,
    owned_by_account: plugin.metadata?.custom_mcp === true || plugin.metadata?.custom_mcp === 1,
    display_name: plugin.display_name,
    display_name_override: typeof profile.display_name === "string" ? profile.display_name : null,
    short_name: plugin.short_name || null,
    description: plugin.description || null,
    description_override: typeof profile.description === "string" ? profile.description : null,
    transport: plugin.transport,
    auth_type: plugin.auth_type,
    setup_url: plugin.oauth_connect_url || null,
    disconnect_url: disconnectUrl,
    icon_url: plugin.icon_url || null,
    icon_url_override: typeof profile.icon_url === "string" ? profile.icon_url : null,
    icon_dark_url: plugin.icon_dark_url || null,
    icon_dark_url_override: typeof profile.icon_dark_url === "string" ? profile.icon_dark_url : null,
    icon_alt: plugin.icon_alt || null,
    icon_alt_override: typeof profile.icon_alt === "string" ? profile.icon_alt : null,
    icon_fit: plugin.icon_fit === "cover" ? "cover" : "contain",
    composer_visible: plugin.composer_visible === 1 || plugin.composer_visible === true,
    settings_visible: plugin.settings_visible === 1 || plugin.settings_visible === true,
    is_enabled: plugin.is_enabled === 1 || plugin.is_enabled === true,
    setup_status: plugin.setup_status || "unconfigured",
    health_strategy: plugin.health_strategy || "none",
    health_status: plugin.health_status || "unknown",
    last_health_at: plugin.last_health_at || null,
    last_healthy_at: plugin.last_healthy_at || null,
    consecutive_failures: Number(plugin.consecutive_failures || 0),
    avg_latency_ms:
      plugin.avg_latency_ms == null ? null : Number(plugin.avg_latency_ms),
    error_rate_24h: Number(plugin.error_rate_24h || 0),
    last_error_code: plugin.last_error_code || null,
    last_error_message: plugin.last_error_message || null,
    // Domain permission packs declare capabilities in config_json.oauth_permissions
    // while capabilities_json may still be empty; surface the pack's, not [].
    capabilities: safeStringArray(plugin.capabilities).length
      ? safeStringArray(plugin.capabilities)
      : safeStringArray(safeCloudflarePermissionPack(plugin)?.capabilities),
    tool_lanes: safeStringArray(plugin.tool_lanes),
    tool_count: pluginTools.length,
    permission_pack: safeCloudflarePermissionPack(plugin),
    github_app_installations: safeGithubAppInstallations(plugin),
    mention_aliases: safeStringArray(plugin.mention_aliases),
  };
}

/** Composer visibility: connected/enabled installs always; catalog rows need the flag. */
export function isComposerPluginVisible(row) {
  if (!row || row.installation_key === 'side-stage-v1') return false;
  const truthy = (v) => v === 1 || v === true;
  return truthy(row.composer_visible) || row.metadata?.store?.listed === 1 ||
    truthy(row.is_enabled) || ['connected', 'configured'].includes(String(row.setup_status || ''));
}

/** Registry rows are the listMachines projection, one row per connection. */
export function machineRegistryItems(machines) {
  return machines.flatMap(machine => machine.connections.map(connection => ({
        id: machine.instanceId,
        name: machine.name,
        provider: machine.provider,
        substrate: connection.substrate || machine.substrate,
        provider_product: machine.providerProduct,
        hostname: machine.hostname,
        platform: machine.platform,
        arch: machine.arch,
        hw_model: machine.hwModel,
        identity_key: machine.identityKey,
        possible_duplicate_instance_ids: machine.possibleDuplicateInstanceIds,
        last_seen_at: machine.lastSeenAt,
        connection_id: connection.connectionId,
        connection_name: connection.name,
        runtime_name: connection.runtimeName,
        transport: connection.transport,
        runtime_adapter: connection.runtimeAdapter,
        endpoint_url: connection.endpointUrl,
        execution_lane: connection.executionLane,
        is_active: connection.isActive,
        is_default: connection.isDefault,
        priority: connection.priority,
        health_status: connection.health,
        health_checked_at: connection.healthCheckedAt,
        health_error: connection.healthError,
        active_credentials: connection.activeCredentials,
        expired_credentials: connection.expiredCredentials,
        status: connection.connectionStatus,
        device_status: machine.deviceStatus,
  })));
}

export function loadConnectionsRegistry(env, userId) {
  return registryLoadGuard.singleflight(String(userId), () => loadConnectionsRegistryUncached(env, userId));
}

async function loadConnectionsRegistryUncached(env, userId) {
  const [machineRegistry, cloudflareRow, secretsResult, oauthRecords, repositories] = await Promise.all([
    // One projection, owned by listMachines: every connection (paired-local
    // and inactive included), expiry-aware credentials, probe freshness and
    // the server status vocabulary. The registry must not re-derive health
    // from a second query with different rules.
    listMachines(env, userId).then(machines => ({ available: true, items: machineRegistryItems(machines) }),
      () => ({ available: false, items: [] })),

    loadCloudflareConnectionRecord(env, userId).catch(error=>{
      console.warn('cloudflare_connection_status_unavailable',String(error?.message||error).slice(0,120));
      return null;
    }),
    env.DB.prepare(
      `SELECT id, secret_name, service_name, description, metadata_json,
              last_used_at, usage_count, created_at, updated_at
       FROM user_secrets
       WHERE account_id = ? AND is_active = 1
       ORDER BY updated_at DESC
       LIMIT 100`,
    )
      .bind(userId)
      .all().catch(error=>{
        console.warn('connection_secrets_unavailable',String(error?.message||error).slice(0,120));
        return {results:[]};
      }),
    listPluginOAuthGrants(env,userId).then(rows=>{
      const counts = new Map();
      for (const row of rows || []) {
        const provider = String(row.provider_key || '').toLowerCase();
        if (!provider) continue;
        const set = counts.get(provider) || new Set();
        set.add(String(row.provider_account_id || row.installation_id));
        counts.set(provider,set);
      }
      return {available:true,rows:[...counts.entries()].map(([provider,accounts])=>({provider,active_count:accounts.size}))};
    }).catch(()=>({available:false,rows:[]})),
    env.DB.prepare(`SELECT id,provider,owner,name,repo_full_name,default_branch,is_active
      FROM code_repositories WHERE account_id=? AND is_active=1
      ORDER BY updated_at DESC LIMIT 75`).bind(userId).all().then(value=>({available:true,rows:value.results||[]}),
      ()=>({available:false,rows:[]})),
  ]);

  const cloudflare = cloudflareConnectionSafeStatus(
    env,
    cloudflareRow,
    userId,
  );
  const oauthConnected = cloudflare.status === "connected";
  const permissionCatalog = await createPluginOAuthPermissionRegistry(env)
    .getOAuthPermissionCatalog("cloudflare").catch(() => null);
  const grantedScopes = new Set(safeStringArray(cloudflare.connection?.scopes));
  const cloudflareCapabilities = (permissionCatalog?.capabilities || [])
    .map((capability) => {
      const scopes = safeStringArray(capability.scopes);
      if (!scopes.length) return null;
      return {
        id: String(capability.id || ""),
        label: String(capability.label || capability.id || ""),
        scopes,
        granted: scopes.every((scope) => grantedScopes.has(scope)),
        access_mode: scopes.every((scope) => /\.read$/i.test(scope)) ? "read_only" : "read_write",
      };
    })
    .filter((capability) => capability && capability.id);
  // Reconcile Cloudflare's account-owned plugin installation without probing
  // the provider. A registry read must never manufacture health evidence.
  await materializeCloudflarePlugin(env, userId, {
    connected: oauthConnected,
    available: cloudflare.configured,
  }).catch(error => {
    console.warn("cloudflare_plugin_materialization_unavailable",String(error?.message||error).slice(0,120));
  });
  const allSideStages = await listAccountSideStages(env.DB, userId, {includeDisabled:true})
    .catch(error=>{
      console.warn('side_stage_projection_unavailable',String(error?.message||error).slice(0,120));
      return [];
    });
  const sideStages = allSideStages.filter(stage => stage.enabled);
  const pluginRegistry = await loadPluginRegistry(env, userId, { includeDisabled: true });
  const cloudflarePlugin = pluginRegistry.plugins.find((row) => row.plugin_key === CLOUDFLARE_PLUGIN_KEY) || null;
  const nativeSideStage = row =>
    Number(row.built_in) === 1 && row.plugin_kind === 'native' &&
    row.metadata?.side_stage?.renderer === 'builtin';
  // Admin applications belong in Settings → Apps even when both surfaces
  // are backed by the same agentsam_plugins catalog. Do not count them as
  // installed external plugins or executable tools.
  const nativeAdminApp = row => row.plugin_kind === 'native' &&
    Array.isArray(row.metadata?.app?.surfaces) &&
    row.metadata.app.surfaces.includes('admin-nav');
  // 'side-stage-v1' rows only record whether a tab is switched on; they are not installs.
  const isInstall = row => row.installation_key !== 'side-stage-v1';
  const settingsPlugins = pluginRegistry.plugins
    .filter((row) => isInstall(row) && (row.settings_visible === 1 || row.settings_visible === true)
      && !nativeSideStage(row) && !nativeAdminApp(row))
    .map((row) => safePluginSettingsRecord(row, pluginRegistry.tools));
  const composerPlugins = pluginRegistry.plugins
    // Connected/enabled installations are always offered in the composer:
    // composer_visible only governs discoverability of not-yet-connected
    // catalog entries. Filtering connected installs on it hid plugins the
    // account had already authorized. Readiness stays a separate state.
    .filter((row) => isComposerPluginVisible(row)
      && !nativeSideStage(row) && !nativeAdminApp(row) && !isCloudflarePermissionDefinition(row))
    // The composer projection carries effective visibility, including enabled
    // installations. Settings retains the original catalog visibility flag.
    .map((row) => ({ ...safePluginSettingsRecord(row, pluginRegistry.tools), composer_visible:true }));

  const latestByProvider = new Map();
  for (const row of secretsResult?.results || []) {
    const provider = canonicalByokProvider(row.service_name);
    if (!BYOK_PROVIDER_DEFINITIONS.some((entry) => entry.provider === provider)) continue;
    if (latestByProvider.has(provider)) continue;
    const metadata = parseMetadata(row.metadata_json);
    latestByProvider.set(provider, {
      id: row.id,
      name: row.secret_name,
      description: row.description || null,
      last4: typeof metadata.last4 === "string" ? metadata.last4 : null,
      last_used_at: row.last_used_at || null,
      usage_count: Number(row.usage_count || 0),
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  return {
    machines: machineRegistry,
    plugins: settingsPlugins,
    tools_verified:pluginRegistry.toolsVerified !== false,
    // Independent views of the SAME registry, never a second authority.
    composer_plugins: composerPlugins,
    side_stages: sideStages,
    side_stage_catalog: allSideStages,
    // Non-secret OAuth evidence and registered repositories from the existing account SSOT.
    oauth_status: {
      available: oauthRecords.available,
      providers: oauthRecords.rows.map(row=>({
        provider:String(row.provider),activeCount:Number(row.active_count||0),
        status:"recorded", // token row is not proof of a successful provider API request
      })),
    },
    repositories: {
      available: repositories.available,
      items: repositories.rows.map(row=>({
        id:row.id,provider:row.provider,owner:row.owner,
        name:row.name,fullName:row.repo_full_name,defaultBranch:row.default_branch,
      })),
    },
    connections: [
      {
        provider: "cloudflare",
        plugin_key: CLOUDFLARE_PLUGIN_KEY,
        display_name: CLOUDFLARE_PLUGIN_NAME,
        kind: "oauth",
        status: oauthConnected ? "connected" : "not_configured",
        available: cloudflare.configured,
        client_status: cloudflare.status,
        callback_path: cloudflare.callbackPath,
        connection: cloudflare.connection,
        capabilities: cloudflareCapabilities,
        account_selection_required: Boolean(cloudflare.account_selection_required),
        preferred_connection_id: cloudflare.preferred_connection_id || null,
        accounts: Array.isArray(cloudflare.accounts) ? cloudflare.accounts : [],
        plugin: cloudflarePlugin ? {
          id: cloudflarePlugin.id,
          plugin_key: cloudflarePlugin.plugin_key,
          setup_status: cloudflarePlugin.setup_status,
          health_status: cloudflarePlugin.health_status,
          health_strategy: cloudflarePlugin.health_strategy,
          last_health_at: cloudflarePlugin.last_health_at,
          last_healthy_at: cloudflarePlugin.last_healthy_at,
          consecutive_failures: cloudflarePlugin.consecutive_failures,
          avg_latency_ms: cloudflarePlugin.avg_latency_ms,
          last_error_code: cloudflarePlugin.last_error_code,
        } : null,
      },
      ...BYOK_PROVIDER_DEFINITIONS.map((definition) => {
        const credential = latestByProvider.get(definition.provider) || null;
        return {
          provider: definition.provider,
          service: definition.service,
          label: definition.label,
          kind: "byok",
          status: credential ? "configured" : "missing",
          last4: credential?.last4 || null,
          credential,
        };
      }),
    ],
  };
}
