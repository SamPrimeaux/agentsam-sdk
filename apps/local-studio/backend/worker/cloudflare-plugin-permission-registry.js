import { resolveCloudflareProviderClient } from './cloudflare-plugin-oauth.js';
import { clean, getPluginOAuthGrantByProviderAccount, normalizePluginOAuthScopes } from "./plugin-oauth-store.js";
/**
 * Local Studio adapter for OAuth permission metadata owned by provider plugins.
 *
 * Cloudflare is deliberately aggregated from its domain plugins. The connector
 * receives one provider catalog, while each pack retains the plugin identity
 * that owns its scopes. No provider-wide generic plugin owns all permissions.
 */

function unique(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || '').trim())
    .filter(Boolean))];
}

function humanizeScope(scope) {
  return String(scope || '')
    .replace(/\.(read|write|run|send|purge|index)$/i, ' $1')
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function parseCatalogRow(row) {
  let config;
  try {
    config = JSON.parse(row?.config_json || '{}');
  } catch {
    return null;
  }
  const source = config?.oauth_permissions;
  if (!source || typeof source !== 'object' || Number(source.version || 0) !== 1) return null;
  return { row, source };
}

function mergeCatalogRows(providerKey, rows) {
  const parsed = rows.map(parseCatalogRow).filter(Boolean);
  if (!parsed.length) return null;

  const baselineScopes = new Set();
  const defaultPacks = new Set();
  const defaultCapabilities = new Set();
  const aliases = {};
  const packs = new Map();
  const capabilities = new Map();
  const permissions = new Map();
  let allowFullCatalogOptIn = true;

  for (const { row, source } of parsed) {
    for (const scope of unique(source.baseline_scopes)) baselineScopes.add(scope);
    for (const packId of unique(source.default_packs)) defaultPacks.add(packId.toLowerCase());
    for (const capabilityId of unique(source.default_capabilities)) defaultCapabilities.add(capabilityId);
    allowFullCatalogOptIn = allowFullCatalogOptIn && source.allow_full_catalog_opt_in === true;

    if (source.aliases && typeof source.aliases === 'object' && !Array.isArray(source.aliases)) {
      for (const [key, values] of Object.entries(source.aliases)) {
        const alias = String(key || '').trim().toLowerCase();
        if (!alias) continue;
        aliases[alias] = unique([...(aliases[alias] || []), ...(Array.isArray(values) ? values : []).map((value) => String(value || '').toLowerCase())]);
      }
    }

    for (const pack of Array.isArray(source.packs) ? source.packs : []) {
      const id = String(pack?.id || '').trim().toLowerCase();
      if (!id) continue;
      const next = {
        id,
        label: String(pack.label || row.display_name || id),
        description: String(pack.description || row.description || ''),
        scopes: unique([
          ...(Array.isArray(pack.scopes) ? pack.scopes : []),
          ...(Array.isArray(pack.read_scopes) ? pack.read_scopes : []),
          ...(Array.isArray(pack.write_scopes) ? pack.write_scopes : []),
        ]),
        capabilities: unique(pack.capabilities),
        pluginKey: String(row.plugin_key || pack.plugin_key || ''),
        pluginId: String(row.id || ''),
      };
      const current = packs.get(id);
      if (current) {
        current.scopes = unique([...current.scopes, ...next.scopes]);
        current.capabilities = unique([...current.capabilities, ...next.capabilities]);
      } else {
        packs.set(id, next);
      }
    }

    for (const capability of Array.isArray(source.capabilities) ? source.capabilities : []) {
      const id = String(capability?.id || '').trim();
      if (!id) continue;
      const next = {
        id,
        label: String(capability.label || id),
        scopes: unique(capability.scopes),
        pluginKeys: [String(row.plugin_key || '').trim()].filter(Boolean),
      };
      const current = capabilities.get(id);
      if (current) {
        current.scopes = unique([...current.scopes, ...next.scopes]);
        current.pluginKeys = unique([...current.pluginKeys, ...next.pluginKeys]);
      } else {
        capabilities.set(id, next);
      }
    }

    for (const permission of Array.isArray(source.available_permissions) ? source.available_permissions : []) {
      const scope = String(permission?.scope || '').trim();
      if (!scope) continue;
      if (!permissions.has(scope)) {
        permissions.set(scope, {
          scope,
          label: String(permission.label || humanizeScope(scope)),
          category: String(permission.category || row.category || 'provider'),
        });
      }
    }
  }

  const scopeCategories = new Map();
  for (const pack of packs.values()) {
    for (const scope of pack.scopes) {
      if (!scopeCategories.has(scope)) scopeCategories.set(scope, new Set());
      scopeCategories.get(scope).add(pack.id);
    }
  }
  for (const capability of capabilities.values()) {
    for (const scope of capability.scopes) {
      if (!scopeCategories.has(scope)) scopeCategories.set(scope, new Set());
    }
  }
  for (const scope of baselineScopes) {
    if (!scopeCategories.has(scope)) scopeCategories.set(scope, new Set(['identity']));
  }
  for (const [scope, categories] of scopeCategories.entries()) {
    if (!permissions.has(scope)) {
      permissions.set(scope, {
        scope,
        label: humanizeScope(scope),
        category: [...categories].join(',') || 'provider',
      });
    }
  }

  return {
    providerKey,
    pluginId: null,
    pluginKey: providerKey === 'cloudflare' ? 'cloudflare-domain-plugins' : parsed[0].row.plugin_key,
    version: 1,
    baselineScopes: [...baselineScopes],
    defaultPacks: [...defaultPacks],
    defaultCapabilities: [...defaultCapabilities],
    aliases,
    allowFullCatalogOptIn,
    packs: [...packs.values()].sort((a, b) => a.id.localeCompare(b.id)),
    capabilities: [...capabilities.values()].sort((a, b) => a.id.localeCompare(b.id)),
    availablePermissions: [...permissions.values()].sort((a, b) => a.scope.localeCompare(b.scope)),
    pluginKeys: unique(parsed.map(({ row }) => row.plugin_key)),
  };
}

export function createPluginOAuthPermissionRegistry(env, options = {}) {
  return {
    async getOAuthPermissionCatalog(providerKey) {
      if (!env?.DB?.prepare) return null;
      const normalizedProvider = String(providerKey || '').trim().toLowerCase();
      if (!normalizedProvider) return null;

      try {
        if (normalizedProvider === 'cloudflare') {
          const result = await env.DB.prepare(
            "SELECT id,plugin_key,display_name,description,category,config_json " +
            "FROM agentsam_plugins WHERE provider_key=? AND plugin_kind='oauth' " +
            "AND plugin_key<>'cloudflare' AND json_type(config_json,'$.oauth_permissions')='object' ORDER BY sort_priority,plugin_key",
          ).bind(normalizedProvider).all();
          return mergeCatalogRows(normalizedProvider, result?.results || []);
        }

        const pluginKey = String(options.pluginKeys?.[normalizedProvider] || '').trim();
        if (!pluginKey) return null;
        const row = await env.DB.prepare(
          "SELECT id,plugin_key,display_name,description,category,config_json FROM agentsam_plugins " +
          "WHERE plugin_key=? AND provider_key=? AND plugin_kind='oauth' LIMIT 1",
        ).bind(pluginKey, normalizedProvider).first();
        return mergeCatalogRows(normalizedProvider, row ? [row] : []);
      } catch {
        return null;
      }
    },

    async getActiveGrantedScopes({ ownerId, providerKey, accountIdentifier, oauthClientId } = {}) {
      if (!env?.DB?.prepare || !ownerId || providerKey!=='cloudflare' || !accountIdentifier) return null;
      try {
        const clientId = (await resolveCloudflareProviderClient(env))?.clientId;
        if (!clientId || (oauthClientId && clean(oauthClientId)!==clientId)) return null;
        const row = await getPluginOAuthGrantByProviderAccount(
          env,String(ownerId),String(providerKey),String(accountIdentifier),
          {pluginKey:"cloudflare",clientId},
        );
        if (!row) return [];
        if (clientId && clean(row.client_id) !== clientId) return [];
        return normalizePluginOAuthScopes(row.scopes_json || []);
      } catch {
        return null;
      }
    },
  };
}
