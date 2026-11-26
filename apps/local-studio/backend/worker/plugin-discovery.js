/**
 * Catalog discovery is data, not executable authority. Only operator-configured
 * HTTPS catalog sources may be fetched. Installation is user-scoped, idempotent,
 * and registers NO executable tools until a real auth/connection flow exists.
 */
import { installPlugin, updatePluginPreferences } from '@inneranimalmedia/agentsam-sdk/plugins';
import { CLOUDFLARE_PLUGIN_KEY, loadPluginRegistry } from './plugin-registry.js';
import { connectorProvider } from './connector-oauth.js';
import { PROVIDER as GMAIL_PROVIDER } from './gmail-service.js';
import { normalizeCatalogSideStage } from './plugin-side-stages.js';
import { validatePluginCatalogEndpoint } from './plugin-discovery-policy.js';
import { ENTERTAINMENT_PLUGIN_KEYS, installFirstPartyEntertainment, removeFirstPartyEntertainment } from './first-party-entertainment.js';

/**
 * Provider-neutral public plugin catalog source validation and projection.
 * Data metadata only: no permissions or executable tools are granted here.
 */
const CATALOG_SCHEMA = 'agentsam.plugin-catalog/v1';
const KEY = /^[a-z0-9][a-z0-9-]{1,79}$/;
export function isCatalogPluginKey(value) {
  return typeof value === 'string' && KEY.test(value);
}
const MAX_SOURCES = 8;
const MAX_PLUGINS = 150;
const MAX_BYTES = 256_000;

function text(value, max = 300) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function httpUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}
function strings(input, max = 24, length = 150) {
  if (!Array.isArray(input)) return [];
  return input.filter(value=>typeof value === 'string').slice(0,max).map(value=>text(value,length)).filter(Boolean);
}
function jsonValue(value, fallback) {
  try { const parsed = JSON.parse(String(value || '')); return parsed ?? fallback; }
  catch { return fallback; }
}
function link(value) {
  const url = httpUrl(value);
  return url ? url.toString() : null;
}
export function configuredPluginCatalogSources(env) {
  let raw;
  try { raw = JSON.parse(String(env.AGENTSAM_PLUGIN_CATALOG_URLS || '[]')); }
  catch { throw new Error('plugin_catalog_sources_invalid'); }
  if (!Array.isArray(raw) || raw.length > MAX_SOURCES) throw new Error('plugin_catalog_sources_invalid');
  // Prevent loopback/private literal addresses even in operator configuration.
  const forbidden = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|169\.254(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|\[?::1\]?)$/i;
  const seen = new Set();
  return raw.map(value=>{
    const url = httpUrl(value);
    if (!url || forbidden.test(url.hostname) || url.pathname !== '/catalog/plugins' || url.search) throw new Error('plugin_catalog_source_url_invalid');
    if (seen.has(url.toString())) throw new Error('plugin_catalog_source_duplicate');
    seen.add(url.toString());
    return url;
  });
}

/**
 * Route first-party plugin traffic over the existing Cloudflare service binding.
 * A public custom domain remains the sole URL in manifests and OAuth audiences;
 * the binding only avoids same-account Worker-to-Worker fetch limitations.
 * Independent third-party catalogs continue through ordinary HTTPS.
 */
export function fetchPluginResource(env, url, init = {}, requestFetch = fetch) {
  const origin = new URL(url).origin;
  // The first configured catalog is the first-party Worker associated with the
  // PLUGIN_CATALOG service binding. No provider URL belongs in SDK source.
  const boundOrigin = env?.PLUGIN_CATALOG?.fetch
    ? configuredPluginCatalogSources(env)[0]?.origin : null;
  if (origin === boundOrigin) {
    return env.PLUGIN_CATALOG.fetch(url, init);
  }
  return requestFetch(url, init);
}

export function normalizeDiscoveredPlugin(input, source) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('plugin_catalog_item_invalid');
  const key = text(input.plugin_key, 81);
  if (!KEY.test(key)) throw new Error('plugin_catalog_key_invalid');
  const sourceUrl = httpUrl(source);
  const remoteMcp = input.remote_mcp === true;
  const identityMode = input.identity_mode === 'oauth_state_bound' ? 'oauth_state_bound' : 'studio_handoff';
  const endpointPolicy = validatePluginCatalogEndpoint({
    pluginKey: key,
    source,
    endpointUrl: input.endpoint_url,
    oauthResource: input.oauth_resource,
    remoteMcp,
    identityMode,
  });
  const endpoint = httpUrl(endpointPolicy.endpointUrl);
  const oauthResource = endpointPolicy.oauthResource;
  if (!sourceUrl || !endpoint) throw new Error('plugin_catalog_endpoint_invalid');
  if (input.auth_type !== 'oauth' || input.transport !== 'streamable-http') throw new Error('plugin_catalog_protocol_unsupported');
  const name = text(input.display_name, 100);
  if (!name) throw new Error('plugin_catalog_display_name_missing');
  const icon = httpUrl(input.icon_url);
  const iconUrl = icon && icon.origin === sourceUrl.origin
    && /^\/catalog\/icons\/[a-z0-9-]+\.png$/.test(icon.pathname)
    ? icon.toString() : null;
  // Catalog-owned publisher SVG is distinct from the product's PNG icon.
  // Do not admit arbitrary external SVG sources into privileged Settings UI.
  const publisherIcon = httpUrl(input.publisher_icon_url);
  const publisherIconUrl = publisherIcon && publisherIcon.origin === sourceUrl.origin
    && /^\/catalog\/icons\/[a-z0-9-]+\.svg$/.test(publisherIcon.pathname)
    && !publisherIcon.search ? publisherIcon.toString() : null;
  // Catalog contributions cannot inject components or widen host privileges.
  const sideStage = normalizeCatalogSideStage(input.side_stage, sourceUrl.toString());
  return {
    pluginKey: key,
    version: text(input.version, 40),
    name,
    subtitle: text(input.short_description, 180),
    description: text(input.description, 1600),
    publisher: text(input.developer_name, 100),
    iconUrl,
    publisherIconUrl,
    sideStage,
    category: text(input.category, 55) || 'Other',
    keywords: strings(input.keywords, 20, 50),
    capabilities: strings(input.capabilities, 25, 150),
    examples: strings(input.example_prompts, 8, 400),
    tools: strings(input.tools, 150, 120),
    oauthScopes: strings(input.oauth_scopes,50,64),
    readOnlyScopes: strings(input.read_only_scopes,50,64),
    oauthResource,
    identityMode: endpointPolicy.identityMode,
    remoteMcp: endpointPolicy.remoteMcp,
    toolPermissions: Array.isArray(input.tool_permissions) ? input.tool_permissions.map(row=>({
      id:text(row?.id,120), title:text(row?.title,160),
      scopes:strings(row?.scopes,12,64), readOnly:row?.read_only===true,
      requiresApproval:row?.requires_approval===true,
    })) : [],
    toolCount: Number.isInteger(input.tool_count) && input.tool_count >= 0 ? input.tool_count : 0,
    skillCount: Number.isInteger(input.skill_count) && input.skill_count >= 0 ? input.skill_count : 0,
    endpointUrl: endpoint.toString(),
    catalogUrl: sourceUrl.toString(),
    transport: 'streamable-http',
    authType: 'oauth',
    websiteUrl: link(input.website_url),
    privacyUrl: link(input.privacy_url),
    termsUrl: link(input.terms_url),
    supportUrl: link(input.support_url),
    repositoryUrl: link(input.repository_url),
    availability: 'requires_connection',
  };
}

export async function discoverPublicPlugins(env, requestFetch = fetch) {
  const sources = configuredPluginCatalogSources(env);
  const plugins = [];
  const failures = [];
  const keys = new Set();
  for (const url of sources) {
    try {
      const response = await fetchPluginResource(env, url.toString(), {
        method: 'GET',
        // Cloudflare Workers does not implement fetch redirect:'error'.
        // Manual mode preserves no-redirect security without failing all requests.
        redirect: 'manual',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      }, requestFetch);
      if (!response.ok) throw new Error('upstream_unavailable');
      if (Number(response.headers.get('content-length') || '0') > MAX_BYTES) throw new Error('upstream_too_large');
      const body = await response.text();
      if (body.length > MAX_BYTES) throw new Error('upstream_too_large');
      const catalog = JSON.parse(body);
      if (catalog.schema !== CATALOG_SCHEMA || !Array.isArray(catalog.plugins) || catalog.plugins.length > MAX_PLUGINS) {
        throw new Error('schema_invalid');
      }
      // All-or-nothing per catalog: don't install from a partial/invalid listing.
      const validated = catalog.plugins.map(plugin=>normalizeDiscoveredPlugin(plugin,url.toString()));
      if (validated.some(plugin=>keys.has(plugin.pluginKey)) || new Set(validated.map(plugin=>plugin.pluginKey)).size !== validated.length) {
        throw new Error('duplicate_plugin_key');
      }
      validated.forEach(plugin=>{keys.add(plugin.pluginKey);plugins.push(plugin);});
    } catch (error) {
      console.warn('plugin_catalog_source_unavailable',url.origin,String(error?.message || 'error').slice(0,90));
      failures.push({ source: url.origin, reason: 'catalog_unavailable' });
    }
  }
  return {
    schema: CATALOG_SCHEMA,
    plugins,
    errors: failures,
    configuredSources: sources.length,
  };
}

/** The single server-side answer to "can this app start OAuth for this plugin?".
 * The UI renders its Connect action from this flag and keeps no provider list. */
export function platformPluginConnectable(row) {
  if (row?.plugin_kind !== 'oauth' || row?.auth_type !== 'oauth') return false;
  if (row.plugin_key === CLOUDFLARE_PLUGIN_KEY) return true;
  const provider = String(row.provider_key || '').trim().toLowerCase();
  return Boolean(connectorProvider(provider)) || provider === GMAIL_PROVIDER;
}

export function projectPlatformPluginDefinitions(rows, tools = []) {
  return (Array.isArray(rows)?rows:[]).map(row=>{
    const metadata=jsonValue(row.metadata_json,{});
    const capabilities=strings(jsonValue(row.capabilities_json,[]),24,150);
    const installedCount=Number(row.installations||0);
    const isStage=metadata?.side_stage?.renderer==='builtin';
    const store=metadata?.store && typeof metadata.store==='object' ? metadata.store : {};
    return {
      id:row.id,
      pluginKey:row.plugin_key,
      name:row.display_name,
      description:row.description||'',
      kind:row.plugin_kind,
      category:row.category,
      provider:row.provider_key,
      publisher:metadata?.publisher||store?.publisher||row.provider_key,
      version:row.version,
      capabilities,
      iconUrl:link(row.icon_url),
      iconDarkUrl:link(row.icon_dark_url),
      iconAlt:text(row.icon_alt,160)||null,
      iconFit:row.icon_fit==='cover'?'cover':'contain',
      composerVisible:Number(row.composer_visible)===1,
      settingsVisible:Number(row.settings_visible)===1,
      sortPriority:Number(row.sort_priority||50),
      featured:store?.featured===true||store?.featured===1,
      collections:strings(store?.collections,12,60),
      authType:row.auth_type||'none',
      transport:row.transport||'',
      websiteUrl:link(metadata?.provider_home||metadata?.website_url),
      docsUrl:link(metadata?.docs_url),
      installed:installedCount>0,
      enabled:Number(row.enabled)===1,
      setupStatus:row.setup_status||'not_installed',
      surface:isStage?'side_stage':metadata?.app?'app':'integration',
      // 'declared' is NOT the same as a verified executable tool or healthy connection.
      readiness:tools.some(tool=>tool.plugin_key===row.plugin_key)?'tools_registered':'definition_only',
      connectable:platformPluginConnectable(row),
    };
  });
}

export async function listCatalogForAccount(env, accountId, fetcher = fetch) {
  const [catalog, installed] = await Promise.all([
    discoverPublicPlugins(env,fetcher).catch(error=>({
      schema:CATALOG_SCHEMA,plugins:[],configuredSources:0,
      errors:[{source:'external',reason:'catalog_unavailable'}],
    })),
    loadPluginRegistry(env,accountId,{includeDisabled:true}),
  ]);
  const byKey = new Map(installed.plugins.map(row=>[row.plugin_key,row]));
  // Platform definitions are authoritative catalog entries, whether or not
  // this account has installed them. Do not fabricate an OAuth grant or tool.
  const registryRows = await env.DB.prepare(`
    SELECT p.id,p.plugin_key,p.display_name,p.description,p.plugin_kind,p.category,
           p.version,p.provider_key,p.capabilities_json,p.metadata_json,p.auth_type,p.transport,
           p.icon_url,p.icon_dark_url,p.icon_alt,p.icon_fit,p.composer_visible,p.settings_visible,p.sort_priority,
           SUM(CASE WHEN i.id IS NOT NULL THEN 1 ELSE 0 END) AS installations,
           MAX(CASE WHEN i.enabled=1 THEN 1 ELSE 0 END) AS enabled,
           MAX(CASE WHEN i.enabled=1 THEN i.setup_status ELSE NULL END) AS setup_status
    FROM agentsam_plugins p
    LEFT JOIN agentsam_plugin_installations i ON i.plugin_id=p.id AND i.account_id=?
    GROUP BY p.id ORDER BY p.sort_priority,p.display_name
  `).bind(accountId).all();
  const platformPlugins=projectPlatformPluginDefinitions(registryRows?.results||[],installed.tools);
  return {
    platformPlugins,
    ...catalog,
    plugins: catalog.plugins.map(plugin=>{
      const row = byKey.get(plugin.pluginKey);
      return {
        ...plugin,
        installationId: row?.id || null,
        setupStatus: row?.setup_status || 'not_installed',
        enabled: row?.is_enabled === true || row?.is_enabled === 1,
        healthStatus: row?.health_status || 'unknown',
        // A D1 row is not proof of an authorized MCP connection.
        availability: row?.setup_status === 'connected'
          && Number(row?.is_enabled) === 1
          && row?.health_status === 'healthy'
          && installed.tools.some(tool=>tool.plugin_key === row?.plugin_key)
          ? 'connected' : row ? 'requires_connection' : 'available',
      };
    }),
  };
}

/** First-party native Docker capability. Installation does NOT authorize the host. */
export async function installFirstPartyDocker(env,accountId) {
  if(!accountId)throw Error('plugin_account_required');
  const plugin=await env.DB.prepare(
    "SELECT id FROM agentsam_plugins WHERE plugin_key='agentsam-docker-engine' AND plugin_kind='native' LIMIT 1"
  ).first();
  if(!plugin)throw Error('docker_plugin_not_registered');
  await env.DB.prepare(
    "INSERT INTO agentsam_plugin_installations (account_id,plugin_id,instance_key,enabled,setup_status,health_status) VALUES (?,?,'docker-v1',1,'configured','unknown') "
    + "ON CONFLICT(account_id,plugin_id,instance_key) DO UPDATE SET enabled=1,setup_status='configured',updated_at=unixepoch()"
  ).bind(accountId,plugin.id).run();
  return {pluginId:plugin.id,installed:true,enabled:true,setup_status:'configured',authorization:'host_required'};
}

export async function installFromCatalog(env,accountId,pluginKey,fetcher=fetch) {
  if(ENTERTAINMENT_PLUGIN_KEYS.includes(pluginKey))return installFirstPartyEntertainment(env,accountId,pluginKey);
  if(pluginKey==='agentsam-docker-engine')return installFirstPartyDocker(env,accountId);
  if (!isCatalogPluginKey(pluginKey)) throw new Error('plugin_catalog_key_invalid');

  const platformDefinition = await env.DB.prepare(`
    SELECT * FROM agentsam_plugins
    WHERE plugin_key=? AND composer_visible=1 AND settings_visible=1
    LIMIT 1
  `).bind(pluginKey).first();
  const catalog = await discoverPublicPlugins(env,fetcher);
  const entry = catalog.plugins.find(plugin=>plugin.pluginKey===pluginKey);

  // Prefer a verified remote catalog manifest when one exists. If the remote
  // catalog is unavailable or does not publish this key, the account may still
  // install an explicitly public, first-party registry definition. The shared
  // definition and executable tool inventory are never rewritten by this flow.
  if (!entry && platformDefinition) {
    const authType=String(platformDefinition.auth_type||'none');
    const hasSupportedSetup=['oauth','oauth_via_iam','api_key_secret'].includes(authType);
    if (!hasSupportedSetup) throw new Error('plugin_install_flow_unavailable');
    const registry = await loadPluginRegistry(env,accountId,{includeDisabled:true});
    const existing = registry.plugins.find(row=>row.plugin_key===pluginKey);
    if (existing) {
      return {
        pluginId:existing.id,
        pluginKey,
        status:existing.setup_status==='connected'?'connected':'requires_connection',
      };
    }
    const manifest = {
      plugin_key:platformDefinition.plugin_key,
      family_key:platformDefinition.family_key,
      version:platformDefinition.version,
      provider_key:platformDefinition.provider_key,
      installation_key:'default',
      plugin_kind:platformDefinition.plugin_kind,
      category:platformDefinition.category,
      display_name:platformDefinition.display_name,
      short_name:platformDefinition.short_name,
      description:platformDefinition.description,
      mention_aliases:jsonValue(platformDefinition.mention_aliases_json,[]),
      endpoint_url:platformDefinition.endpoint_url,
      transport:platformDefinition.transport,
      auth_type:platformDefinition.auth_type,
      oauth_connect_url:platformDefinition.oauth_connect_url,
      capabilities:[],
      tool_lanes:jsonValue(platformDefinition.tool_lanes_json,[]),
      config:jsonValue(platformDefinition.config_json,{}),
      metadata:jsonValue(platformDefinition.metadata_json,{}),
      icon_url:platformDefinition.icon_url,
      icon_dark_url:platformDefinition.icon_dark_url,
      icon_alt:platformDefinition.icon_alt,
      icon_fit:platformDefinition.icon_fit,
      composer_visible:true,
      settings_visible:true,
      sort_priority:Number(platformDefinition.sort_priority||50),
      health_strategy:platformDefinition.health_strategy,
      tools:[],
    };
    const installed=await installPlugin(env.DB,{
      accountId,
      environment:'production',
      manifest,
      preserveEnabled:true,
      preserveRegistry:true,
    });
    await updatePluginPreferences(env.DB,{accountId,pluginId:installed.plugin_id,enabled:false,composerVisible:true});
    return {pluginId:installed.plugin_id,pluginKey,status:'requires_connection'};
  }

  if (!entry && catalog.errors.length === catalog.configuredSources && catalog.configuredSources > 0) {
    throw new Error('plugin_catalog_unavailable');
  }
  if (!entry) throw new Error('plugin_catalog_entry_not_found');
  const registry = await loadPluginRegistry(env,accountId,{includeDisabled:true});
  const existing = registry.plugins.find(row=>row.plugin_key === pluginKey);
  if (existing && existing.installation_key !== 'catalog-v1') {
    throw new Error('plugin_installation_conflict');
  }
  if (existing) {
    // Idempotent: a second add request never overwrites an existing authorized
    // connection, tool inventory, custom scopes, health state, or user choices.
    if (existing.endpoint_url !== entry.endpointUrl) {
      throw new Error('plugin_endpoint_changed_requires_reconnect');
    }
    return {
      pluginId: existing.id,
      pluginKey: entry.pluginKey,
      status: existing.setup_status === 'connected' ? 'connected' : 'requires_connection',
    };
  }
  const shared = await env.DB.prepare('SELECT endpoint_url FROM agentsam_plugins WHERE plugin_key = ? LIMIT 1').bind(pluginKey).first();
  if (shared && shared.endpoint_url !== entry.endpointUrl) {
    // The shared registry row is never rewritten by a catalog install.
    throw new Error('plugin_endpoint_changed_requires_reconnect');
  }
  const manifest = {
    plugin_key: entry.pluginKey,
    provider_key: entry.pluginKey,
    installation_key: 'catalog-v1',
    plugin_kind: 'mcp',
    category: entry.category.toLowerCase(),
    display_name: entry.name,
    description: entry.description || entry.subtitle,
    endpoint_url: entry.endpointUrl,
    transport: 'remote_jsonrpc',
    auth_type: 'oauth',
    mention_aliases: ['@'+entry.pluginKey],
    capabilities: [], // tool and permission activation is a separate authenticated step
    tools: [], // never allow a catalog payload to register executable tools
    composer_visible: true,
    settings_visible: true,
    health_strategy: 'oauth_probe',
    metadata: {source:entry.catalogUrl,version:entry.version,requires_authorization:true,
      declared_tools:entry.toolCount,privacy_url:entry.privacyUrl,terms_url:entry.termsUrl,
      identity_mode:entry.identityMode,remote_mcp:entry.remoteMcp,
      ...(entry.sideStage ? {side_stage:entry.sideStage} : {})},
  };
  const installed = await installPlugin(env.DB,{
    accountId,
    environment:'production',
    manifest,
    preserveEnabled:true,
    preserveRegistry:true,
  });
  await updatePluginPreferences(env.DB,{accountId,pluginId:installed.plugin_id,enabled:false,composerVisible:true});
  return {pluginId:installed.plugin_id,pluginKey:entry.pluginKey,status:'requires_connection'};
}

export async function removeCatalogInstallation(env,accountId,pluginId) {
  if (!/^plg_[a-z0-9]+$/i.test(pluginId)) throw new Error('plugin_id_invalid');
  const definition=await env.DB.prepare('SELECT plugin_key,provider_key FROM agentsam_plugins WHERE id=? LIMIT 1').bind(pluginId).first();
  if(ENTERTAINMENT_PLUGIN_KEYS.includes(definition?.plugin_key)){
    return removeFirstPartyEntertainment(env,accountId,pluginId);
  }
  if(['agentsam-mcp','inneranimalmedia-cf-oauth'].includes(definition?.plugin_key)) {
    throw new Error('plugin_uninstall_managed_by_connection');
  }
  const row = await env.DB.prepare(
    `SELECT id,instance_key,setup_status FROM agentsam_plugin_installations
     WHERE plugin_id = ? AND account_id = ?
     ORDER BY CASE instance_key WHEN 'catalog-v1' THEN 0 WHEN 'default' THEN 1 WHEN 'docker-v1' THEN 2 ELSE 3 END
     LIMIT 1`
  ).bind(pluginId,accountId).first();
  if (!row) throw new Error('plugin_installation_not_found');
  if (row.instance_key==='local-studio-pkce') throw new Error('plugin_uninstall_managed_by_connection');
  if (row.setup_status==='connected') throw new Error('plugin_remove_requires_disconnect');
  const tools = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM agentsam_tools
     WHERE plugin_key = (SELECT plugin_key FROM agentsam_plugins WHERE id = ?)
       AND account_id = ?`
  ).bind(pluginId,accountId).first();
  if (Number(tools?.total || 0) > 0) throw new Error('plugin_remove_requires_disconnect');
  await env.DB.prepare('DELETE FROM agentsam_plugin_installations WHERE id = ? AND account_id = ?')
    .bind(row.id,accountId).run();
  return {pluginId,removed:true};
}
