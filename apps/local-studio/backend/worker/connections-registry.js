import {
  cloudflareConnectionSafeStatus,
  loadCloudflareConnectionRecord,
} from "@inneranimalmedia/agentsam-connector-cloudflare";
import { CLOUDFLARE_PLUGIN_KEY, CLOUDFLARE_PLUGIN_NAME, loadPluginRegistry, materializeCloudflarePlugin } from "./plugin-registry.js";
import { listAccountSideStages } from "./plugin-side-stages.js";
import { listPluginOAuthGrants } from "./plugin-oauth-store.js";

export const BYOK_PROVIDER_DEFINITIONS = Object.freeze([
  { provider: "openai", service: "openai", label: "OpenAI" },
  { provider: "anthropic", service: "anthropic", label: "Anthropic" },
  { provider: "gemini", service: "gemini", label: "Google Gemini" },
  { provider: "xai", service: "xai", label: "xAI" },
  { provider: "cursor", service: "cursor", label: "Cursor" },
  { provider: "cloudflare", service: "cloudflare", label: "Cloudflare API token" },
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

function safeGitHubInstallationSnapshot(value) {
  const row = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const permissions = row.permissions && typeof row.permissions === "object" && !Array.isArray(row.permissions)
    ? row.permissions : {};
  return {
    id: Number.isSafeInteger(Number(row.id)) && Number(row.id) > 0 ? Number(row.id) : 0,
    account_login: typeof row.account_login === "string" ? row.account_login : null,
    account_type: typeof row.account_type === "string" ? row.account_type : null,
    status: ["active", "suspended", "deleted", "not_visible"].includes(row.status) ? row.status : "unknown",
    repository_selection: row.repository_selection === "all" ? "all" : "selected",
    repository_count: Number.isFinite(Number(row.repository_count)) ? Number(row.repository_count) : null,
    repositories_complete: row.repositories_complete === true,
    permissions: Object.fromEntries(Object.entries(permissions)
      .filter(([key, permission]) => /^[a-z_]+$/.test(key) && typeof permission === "string")
      .map(([key, permission]) => [key, permission])),
    permissions_status: typeof row.permissions_status === "string" ? row.permissions_status : "observed",
    suspended_at: row.suspended_at || null,
    last_synced_at: Number(row.last_synced_at) || null,
  };
}

async function loadGitHubWebhookStatus(DB, accountId) {
  const since = Math.floor(Date.now() / 1000) - 30 * 86400;
  try {
    const [summary, recent] = await Promise.all([
      DB.prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status='received' THEN 1 ELSE 0 END) AS received,
                SUM(CASE WHEN status='processed' THEN 1 ELSE 0 END) AS processed,
                SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status='ignored' THEN 1 ELSE 0 END) AS ignored,
                MAX(received_at_unix) AS last_received_at,
                MAX(CASE WHEN status='processed' THEN processed_at_unix END) AS last_processed_at
         FROM agentsam_webhook_events
         WHERE account_id=? AND provider='github' AND received_at_unix>=?`,
      ).bind(accountId, since).first(),
      DB.prepare(
        `SELECT id,event_type,status,signature_valid,attempt_count,error_code,error_message,
                received_at_unix,processed_at_unix,metadata_json
         FROM agentsam_webhook_events
         WHERE account_id=? AND provider='github'
         ORDER BY received_at_unix DESC LIMIT 10`,
      ).bind(accountId).all(),
    ]);
    return {
      available: true,
      window_days: 30,
      total: Number(summary?.total || 0),
      received: Number(summary?.received || 0),
      processed: Number(summary?.processed || 0),
      failed: Number(summary?.failed || 0),
      ignored: Number(summary?.ignored || 0),
      last_received_at: summary?.last_received_at == null ? null : Number(summary.last_received_at),
      last_processed_at: summary?.last_processed_at == null ? null : Number(summary.last_processed_at),
      recent: (recent?.results || []).map(row => {
        const metadata = parseMetadata(row.metadata_json);
        return {
          id: row.id,
          event_type: row.event_type,
          status: row.status,
          signature_valid: row.signature_valid === 1 || row.signature_valid === true,
          attempt_count: Number(row.attempt_count || 1),
          error_code: row.error_code || null,
          error_message: row.error_message || null,
          received_at_unix: Number(row.received_at_unix) || null,
          processed_at_unix: row.processed_at_unix == null ? null : Number(row.processed_at_unix),
          action: typeof metadata.action === "string" ? metadata.action : null,
          repository: typeof metadata.repository === "string" ? metadata.repository : null,
        };
      }),
    };
  } catch (error) {
    console.warn("github_webhook_status_unavailable", String(error?.message || error).slice(0, 120));
    return {
      available: false, window_days: 30, total: 0, received: 0, processed: 0,
      failed: 0, ignored: 0, last_received_at: null, last_processed_at: null, recent: [],
    };
  }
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
    granted_scope_count: Math.max(0, Number(install.granted_scope_count || 0)),
    required_scope_count: Array.isArray(install.required_scopes) ? install.required_scopes.length : 0,
    missing_scopes: safeStringArray(install.missing_scopes),
    refresh_token_available: install.refresh_token_available === true,
    capabilities: safeStringArray(pack.capabilities),
  };
}

export function safePluginSettingsRecord(plugin, tools = []) {
  const pluginTools = tools.filter((tool) => tool.plugin_key === plugin.plugin_key);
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
    capabilities: safeStringArray(plugin.capabilities),
    tool_lanes: safeStringArray(plugin.tool_lanes),
    tool_count: pluginTools.length,
    permission_pack: safeCloudflarePermissionPack(plugin),
    github_app_installations: plugin.provider_key === "github" && Array.isArray(plugin.resource_scope?.github_app_installations)
      ? plugin.resource_scope.github_app_installations.map(safeGitHubInstallationSnapshot)
      : [],
    github_app_installations_synced_at: plugin.provider_key === "github"
      ? Number(plugin.resource_scope?.github_app_installations_synced_at) || null
      : null,
    github_webhook_status: plugin.provider_key === "github" ? (plugin.github_webhook_status || null) : null,
    mention_aliases: safeStringArray(plugin.mention_aliases),
  };
}

export async function loadConnectionsRegistry(env, userId) {
  const [machineRegistry, cloudflareRow, secretsResult, oauthRecords, repositories] = await Promise.all([
    env.DB.prepare(`SELECT i.id, i.name, i.provider, i.last_seen_at,
        c.id AS connection_id, c.name AS connection_name, c.transport, c.runtime_adapter,
        c.health_status, c.health_checked_at
      FROM terminal_instances i LEFT JOIN terminal_connections c
        ON c.instance_id = i.id AND c.account_id = i.account_id AND c.is_active = 1
      WHERE i.account_id = ? ORDER BY i.name, i.id, c.name, c.id`)
      .bind(userId).all().then(value => ({available:true, items:value.results || []}),
        () => ({available:false, items:[]})),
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
  const githubWebhookStatus = await loadGitHubWebhookStatus(env.DB, userId);
  for (const plugin of pluginRegistry.plugins) {
    if (plugin.plugin_key === "github" || plugin.provider_key === "github") {
      plugin.github_webhook_status = githubWebhookStatus;
    }
  }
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
    .filter((row) => isInstall(row) && (row.settings_visible === 1 || row.settings_visible === true) && !nativeSideStage(row) && !nativeAdminApp(row))
    .map((row) => safePluginSettingsRecord(row, pluginRegistry.tools));
  const composerPlugins = pluginRegistry.plugins
    // Public catalog plugins and explicitly composer-visible installations are
    // discoverable even when disabled; readiness is a separate runtime state.
    .filter((row) => isInstall(row) && (row.composer_visible === 1 || row.composer_visible === true || row.metadata?.store?.listed === 1)
      && !nativeSideStage(row) && !nativeAdminApp(row))
    .map((row) => safePluginSettingsRecord(row, pluginRegistry.tools));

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
