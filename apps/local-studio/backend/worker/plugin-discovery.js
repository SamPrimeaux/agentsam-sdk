/**
 * The plugin catalog is the agentsam_plugins table: nothing is fetched from, or
 * configured by, environment variables. Installation is account-scoped, idempotent,
 * and registers NO executable tools until a real auth/connection flow exists.
 */
import { installPlugin, updatePluginPreferences } from '@inneranimalmedia/agentsam-sdk/plugins';
import { CLOUDFLARE_PLUGIN_KEY, loadPluginRegistry } from './plugin-registry.js';
import { connectorProvider } from './connector-oauth.js';
import { PROVIDER as GMAIL_PROVIDER } from './gmail-service.js';
import { ENTERTAINMENT_PLUGIN_KEYS, installFirstPartyEntertainment, removeFirstPartyEntertainment } from './first-party-entertainment.js';

/**
 * Provider-neutral public plugin catalog source validation and projection.
 * Data metadata only: no permissions or executable tools are granted here.
 */
const KEY = /^[a-z0-9][a-z0-9-]{1,79}$/;
export function isCatalogPluginKey(value) {
  return typeof value === 'string' && KEY.test(value);
}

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
const BINDING_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
let bindingCache = { at: 0, map: new Map() };
/** Origins served by a Cloudflare service binding, declared on first-party (non-custom)
 * plugin definitions as config_json.service_binding. Database-driven; no env catalog. */
async function serviceBoundOrigins(env) {
  if (Date.now() - bindingCache.at < 60_000) return bindingCache.map;
  const map = new Map();
  try {
    const rows = await env.DB.prepare(
      `SELECT endpoint_url, json_extract(config_json,'$.service_binding') AS binding
       FROM agentsam_plugins
       WHERE COALESCE(json_extract(metadata_json,'$.custom_mcp'),0)=0
         AND json_extract(config_json,'$.service_binding') IS NOT NULL`
    ).all();
    for (const row of rows?.results || []) {
      if (!BINDING_NAME.test(String(row.binding || ''))) continue;
      try { map.set(new URL(row.endpoint_url).origin, row.binding); } catch {}
    }
  } catch { /* no binding map: fall back to ordinary HTTPS */ }
  bindingCache = { at: Date.now(), map };
  return map;
}
/** Route first-party plugin traffic over its Cloudflare service binding when the
 * plugin definition declares one; everything else uses ordinary HTTPS. */
export async function fetchPluginResource(env, url, init = {}, requestFetch = fetch) {
  const binding = (await serviceBoundOrigins(env)).get(new URL(url).origin);
  if (binding && env?.[binding]?.fetch) return env[binding].fetch(url, init);
  return requestFetch(url, init);
}


/** The single server-side answer to "can this app start OAuth for this plugin?".
 * The UI renders its Connect action from this flag and keeps no provider list. */
export function platformPluginConnectable(row) {
  if (row?.plugin_kind === 'mcp') return row.auth_type === 'oauth' && Boolean(row.endpoint_url);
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
      builtIn:Number(row.built_in)===1,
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
      setupStatus:row.setup_status||row.fallback_setup_status||(installedCount>0?'unconfigured':'not_installed'),
      surface:isStage?'side_stage':metadata?.app?'app':'integration',
      // 'declared' is NOT the same as a verified executable tool or healthy connection.
      readiness:tools.some(tool=>tool.plugin_key===row.plugin_key)?'tools_registered':'definition_only',
      connectable:platformPluginConnectable(row),
      endpointUrl:row.endpoint_url||null,
      custom:metadata?.custom_mcp===true,
      healthStatus:row.health_status||'unknown',
      lastHealthAt:row.last_health_at?Number(row.last_health_at):null,
    };
  });
}

export async function listCatalogForAccount(env, accountId) {
  const installed = await loadPluginRegistry(env,accountId,{includeDisabled:true});
  // Definitions in D1 are the catalog: platform rows plus custom MCPs this account has
  // installed (ownership is installations.account_id). No other account's are ever listed.
  const registryRows = await env.DB.prepare(`
    SELECT p.id,p.plugin_key,p.display_name,p.description,p.plugin_kind,p.category,
           p.version,p.provider_key,p.capabilities_json,p.metadata_json,p.auth_type,p.transport,
           p.icon_url,p.icon_dark_url,p.icon_alt,p.icon_fit,p.composer_visible,p.settings_visible,p.sort_priority,
           p.endpoint_url,p.built_in,
           SUM(CASE WHEN i.id IS NOT NULL THEN 1 ELSE 0 END) AS installations,
           MAX(CASE WHEN i.enabled=1 THEN 1 ELSE 0 END) AS enabled,
           MAX(CASE WHEN i.enabled=1 THEN i.setup_status ELSE NULL END) AS setup_status,
           MAX(i.setup_status) AS fallback_setup_status,
           MAX(i.health_status) AS health_status,
           MAX(i.last_health_at) AS last_health_at
    FROM agentsam_plugins p
    LEFT JOIN agentsam_plugin_installations i ON i.plugin_id=p.id AND i.account_id=?
    -- Custom MCP definitions are listed only to an account that has installed them.
    WHERE (COALESCE(json_extract(p.metadata_json,'$.custom_mcp'),0)=0 OR i.id IS NOT NULL)
      AND NOT (
        p.provider_key='cloudflare' AND p.plugin_kind='oauth' AND p.plugin_key<>'cloudflare'
        AND json_type(p.config_json,'$.oauth_permissions')='object'
      )
    GROUP BY p.id ORDER BY p.sort_priority,p.display_name
  `).bind(accountId).all();
  return {
    platformPlugins: projectPlatformPluginDefinitions(registryRows?.results||[],installed.tools),
    plugins: [],
    errors: [],
    configuredSources: 0,
  };
}

/**
 * First-party native container-engine capabilities (Docker, Apple
 * container). Installation does NOT authorize the host or prove the
 * engine is ready; health is the paired daemon's substrate status.
 */
export const FIRST_PARTY_NATIVE_CONTAINER_PLUGINS = Object.freeze({
  'agentsam-docker-engine': { instanceKey: 'docker-v1', notRegistered: 'docker_plugin_not_registered' },
  'agentsam-apple-container': { instanceKey: 'apple-container-v1', notRegistered: 'apple_container_plugin_not_registered' },
});
export async function installFirstPartyNativeContainer(env,accountId,pluginKey) {
  if(!accountId)throw Error('plugin_account_required');
  const spec=FIRST_PARTY_NATIVE_CONTAINER_PLUGINS[pluginKey];
  if(!spec)throw Error('plugin_catalog_key_invalid');
  const plugin=await env.DB.prepare(
    "SELECT id FROM agentsam_plugins WHERE plugin_key=? AND plugin_kind='native' LIMIT 1"
  ).bind(pluginKey).first();
  if(!plugin)throw Error(spec.notRegistered);
  await env.DB.prepare(
    "INSERT INTO agentsam_plugin_installations (account_id,plugin_id,instance_key,enabled,setup_status,health_status) VALUES (?,?,?,1,'configured','unknown') "
    + "ON CONFLICT(account_id,plugin_id,instance_key) DO UPDATE SET enabled=1,setup_status='configured',updated_at=unixepoch()"
  ).bind(accountId,plugin.id,spec.instanceKey).run();
  return {pluginId:plugin.id,installed:true,enabled:true,setup_status:'configured',authorization:'host_required'};
}
export async function installFirstPartyDocker(env,accountId) {
  return installFirstPartyNativeContainer(env,accountId,'agentsam-docker-engine');
}

export async function installFromCatalog(env,accountId,pluginKey) {
  if(ENTERTAINMENT_PLUGIN_KEYS.includes(pluginKey))return installFirstPartyEntertainment(env,accountId,pluginKey);
  if(FIRST_PARTY_NATIVE_CONTAINER_PLUGINS[pluginKey])return installFirstPartyNativeContainer(env,accountId,pluginKey);
  if (!isCatalogPluginKey(pluginKey)) throw new Error('plugin_catalog_key_invalid');
  const definition = await env.DB.prepare(`
    SELECT * FROM agentsam_plugins
    WHERE plugin_key=? AND COALESCE(json_extract(metadata_json,'$.custom_mcp'),0)=0
      AND settings_visible=1
    LIMIT 1
  `).bind(pluginKey).first();
  if (!definition) throw new Error('plugin_catalog_entry_not_found');
  const authType=String(definition.auth_type||'none');
  if (!['oauth','oauth_via_iam','api_key_secret'].includes(authType)) throw new Error('plugin_install_flow_unavailable');
  const isMcp = definition.plugin_kind === 'mcp';
  const registry = await loadPluginRegistry(env,accountId,{includeDisabled:true});
  const existing = registry.plugins.find(row=>row.plugin_key === pluginKey);
  if (existing) {
    // Idempotent: a repeat request never overwrites a connection, tools, scopes or health.
    return {pluginId:existing.id,pluginKey,status:existing.setup_status==='connected'?'connected':'requires_connection'};
  }
  const manifest = {
    plugin_key:definition.plugin_key, family_key:definition.family_key, version:definition.version,
    provider_key:definition.provider_key,
    // MCP definitions install under the instance key the OAuth broker resolves.
    installation_key:isMcp?'catalog-v1':'default',
    plugin_kind:definition.plugin_kind, category:definition.category, display_name:definition.display_name,
    short_name:definition.short_name, description:definition.description,
    mention_aliases:jsonValue(definition.mention_aliases_json,[]),
    endpoint_url:definition.endpoint_url, transport:definition.transport, auth_type:definition.auth_type,
    oauth_connect_url:definition.oauth_connect_url,
    capabilities:[], // tools are registered only after an authenticated connection
    tool_lanes:jsonValue(definition.tool_lanes_json,[]),
    config:jsonValue(definition.config_json,{}), metadata:jsonValue(definition.metadata_json,{}),
    icon_url:definition.icon_url, icon_dark_url:definition.icon_dark_url, icon_alt:definition.icon_alt,
    icon_fit:definition.icon_fit,
    composer_visible:Number(definition.composer_visible)===1,
    settings_visible:Number(definition.settings_visible)===1,
    sort_priority:Number(definition.sort_priority||50), health_strategy:definition.health_strategy,
    tools:[],
  };
  const installed = await installPlugin(env.DB,{
    accountId, environment:'production', manifest, preserveEnabled:true, startDisabled:true, preserveRegistry:true,
  });
  await updatePluginPreferences(env.DB,{accountId,pluginId:installed.plugin_id,
    composerVisible:Number(definition.composer_visible)===1,
    settingsVisible:Number(definition.settings_visible)===1});
  return {pluginId:installed.plugin_id,pluginKey,status:'requires_connection'};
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
     ORDER BY CASE instance_key WHEN 'catalog-v1' THEN 0 WHEN 'default' THEN 1 WHEN 'docker-v1' THEN 2 WHEN 'apple-container-v1' THEN 3 ELSE 4 END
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
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agentsam_plugin_oauth_states WHERE plugin_id=? AND account_id=?').bind(pluginId,accountId),
    env.DB.prepare('DELETE FROM agentsam_tools WHERE account_id=? AND plugin_key=?').bind(accountId,definition.plugin_key),
    env.DB.prepare('DELETE FROM agentsam_plugin_oauth_grants WHERE plugin_id=? AND account_id=?').bind(pluginId,accountId),
    env.DB.prepare('DELETE FROM agentsam_plugin_installations WHERE id=? AND account_id=?').bind(row.id,accountId),
  ]);
  return {pluginId,removed:true};
}
