import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPluginOAuthPermissionRegistry } from './cloudflare-plugin-permission-registry.js';

function pluginRow(id, pluginKey, permissions) {
  return {
    id,
    plugin_key: pluginKey,
    display_name: pluginKey,
    description: pluginKey,
    category: 'connections',
    config_json: JSON.stringify({ oauth_permissions: permissions }),
  };
}

test('Cloudflare permission adapter aggregates multiple plugin-owned catalogs', async () => {
  let sql = '';
  let args = [];
  const rows = [
    pluginRow('plg_dev', 'cloudflare-developer-platform', {
      version: 1,
      baseline_scopes: ['offline_access'],
      default_packs: [],
      default_capabilities: [],
      allow_full_catalog_opt_in: false,
      aliases: { data: ['cloudflare-developer-platform'] },
      packs: [{ id: 'cloudflare-developer-platform', label: 'Developer Platform', scopes: ['d1.read', 'd1.write'], capabilities: ['cloudflare.d1'] }],
      capabilities: [{ id: 'cloudflare.d1', label: 'D1', scopes: ['d1.read', 'd1.write'] }],
      available_permissions: [
        { scope: 'd1.read', label: 'D1 Read', category: 'developer-platform' },
        { scope: 'd1.write', label: 'D1 Write', category: 'developer-platform' },
      ],
    }),
    pluginRow('plg_security', 'cloudflare-app-security', {
      version: 1,
      baseline_scopes: ['offline_access'],
      default_packs: [],
      default_capabilities: [],
      allow_full_catalog_opt_in: false,
      aliases: { security: ['cloudflare-app-security'] },
      packs: [{ id: 'cloudflare-app-security', label: 'Application Security', scopes: ['access-policy.read'], capabilities: ['cloudflare.security'] }],
      capabilities: [{ id: 'cloudflare.security', label: 'Security', scopes: ['access-policy.read'] }],
      available_permissions: [{ scope: 'access-policy.read', label: 'Read Access Policies', category: 'app-security' }],
    }),
  ];
  const env = {
    DB: {
      prepare(statement) {
        if (statement.startsWith('SELECT config_json FROM agentsam_plugins')) return {bind:()=>({first:async()=>({config_json:JSON.stringify({oauth_client_id:'cloudflare-client',oauth_authority:'cloudflare',token_auth_method:'none_pkce',callback_url:'https://agentsam.example/api/connections/cloudflare/callback'})})})};
        sql = statement;
        return {
          bind(...values) {
            args = values;
            return { all: async () => ({ results: rows }) };
          },
        };
      },
    },
  };
  const catalog = await createPluginOAuthPermissionRegistry(env).getOAuthPermissionCatalog('cloudflare');
  assert.deepEqual(args, ['cloudflare']);
  assert.match(sql, /provider_key=\?/);
  assert.match(sql, /plugin_kind='oauth'/);
  assert.match(sql, /json_type\(config_json,'\$\.oauth_permissions'\)/);
  assert.doesNotMatch(sql, /plugin_key=\?/);
  assert.equal(catalog.pluginId, null);
  assert.equal(catalog.pluginKey, 'cloudflare-domain-plugins');
  assert.deepEqual(catalog.pluginKeys, ['cloudflare-developer-platform', 'cloudflare-app-security']);
  assert.deepEqual(catalog.baselineScopes, ['offline_access']);
  assert.deepEqual(catalog.defaultPacks, []);
  assert.deepEqual(catalog.defaultCapabilities, []);
  assert.equal(catalog.allowFullCatalogOptIn, false);
  assert.deepEqual(catalog.packs.map(pack => pack.id), ['cloudflare-app-security', 'cloudflare-developer-platform']);
  assert.equal(catalog.packs.find(pack => pack.id === 'cloudflare-developer-platform').pluginKey, 'cloudflare-developer-platform');
  assert.equal(catalog.packs.find(pack => pack.id === 'cloudflare-app-security').pluginId, 'plg_security');
  assert.ok(catalog.availablePermissions.some(permission => permission.scope === 'access-policy.read' && permission.label === 'Read Access Policies'));
  assert.deepEqual(catalog.availablePermissions.map(permission => permission.scope), ['access-policy.read', 'd1.read', 'd1.write', 'offline_access']);
});

test('Cloudflare permission adapter fails closed when no valid plugin-owned catalog exists', async () => {
  for (const rows of [
    [],
    [{ id: 'plg_bad', plugin_key: 'cloudflare-bad', config_json: '{invalid-json' }],
    [{ id: 'plg_bad', plugin_key: 'cloudflare-bad', config_json: JSON.stringify({ oauth_permissions: { version: 2 } }) }],
  ]) {
    const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }) } };
    assert.equal(await createPluginOAuthPermissionRegistry(env).getOAuthPermissionCatalog('cloudflare'), null);
  }
});

test('host adapter can map another provider to a different registered plugin key', async () => {
  let args = [];
  const env = {
    DB: {
      prepare: () => ({
        bind: (...values) => {
          args = values;
          return {
            first: async () => pluginRow('plg_other', 'my-google-connector', {
              version: 1,
              baseline_scopes: ['profile'],
              default_packs: [],
              default_capabilities: [],
              allow_full_catalog_opt_in: false,
              packs: [],
              capabilities: [],
              available_permissions: [{ scope: 'profile', label: 'Profile', category: 'identity' }],
            }),
          };
        },
      }),
    },
  };
  const catalog = await createPluginOAuthPermissionRegistry(env, {
    pluginKeys: { google: 'my-google-connector' },
  }).getOAuthPermissionCatalog('google');
  assert.deepEqual(args, ['my-google-connector', 'google']);
  assert.equal(catalog.pluginKey, 'my-google-connector');
  assert.deepEqual(catalog.baselineScopes, ['profile']);
});

test('host adapter reads previously granted scopes from the exact active plugin OAuth grant', async () => {
  let sql = '';
  let args = [];
  const env = {
    CLOUDFLARE_OAUTH_CLIENT_ID: 'stale-identity-client',
    pluginOAuthStore: {resolveOAuthClient:async()=>({clientId:'cloudflare-client'})},
    DB: {
      prepare(statement) {
        sql = statement;
        return {
          bind(...values) {
            args = values;
            return { first: async () => ({
              client_id: 'cloudflare-client',
              scopes_json: JSON.stringify(['d1.read', 'images.read']),
            }) };
          },
        };
      },
    },
  };
  const scopes = await createPluginOAuthPermissionRegistry(env).getActiveGrantedScopes({
    ownerId: 'user-1', providerKey: 'cloudflare', accountIdentifier: 'account-1',
  });
  assert.deepEqual(args, ['user-1', 'cloudflare', 'account-1', 'cloudflare', 'cloudflare-client']);
  assert.match(sql, /FROM agentsam_plugin_oauth_grants/);
  assert.match(sql, /JOIN agentsam_plugin_installations/);
  assert.match(sql, /JOIN agentsam_plugins/);
  assert.match(sql, /g\.account_id=\?/);
  assert.match(sql, /provider_account_id/);
  assert.match(sql, /p\.plugin_key=\?/);
  assert.match(sql, /g\.client_id=\?/);
  assert.deepEqual(scopes, ['d1.read', 'images.read']);
});

test('host adapter returns an empty grant for no active plugin grant and null when the host store is unavailable', async () => {
  const emptyEnv = { pluginOAuthStore: { resolveOAuthClient:async()=>({clientId:'cloudflare-client'}) }, DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
  assert.deepEqual(await createPluginOAuthPermissionRegistry(emptyEnv).getActiveGrantedScopes({
    ownerId: 'user-1', providerKey: 'cloudflare', accountIdentifier: 'account-1',
  }), []);
  assert.equal(await createPluginOAuthPermissionRegistry({}).getActiveGrantedScopes({
    ownerId: 'user-1', providerKey: 'cloudflare', accountIdentifier: 'account-1',
  }), null);
});

test('historical migration contains the original Cloudflare permission inventory', () => {
  const sql = readFileSync(new URL('../migrations/1387_plugin_owned_oauth_permissions.sql', import.meta.url), 'utf8');
  const match = sql.match(/json\('({[\s\S]*?})'\)/);
  assert.ok(match, 'expected the historical plugin-owned OAuth permission JSON payload');
  const catalog = JSON.parse(match[1]);
  assert.equal(catalog.capabilities.length, 39);
  assert.equal(catalog.available_permissions.length, 374);
});

test('the migrated eight-plugin catalog aggregates to the full 374-scope provider catalog', async () => {
  const sql = readFileSync(new URL('../migrations/1404_cloudflare_permission_plugin_families.sql', import.meta.url), 'utf8');
  const payloads = [...sql.matchAll(/json\('(\{[^']*"oauth_permissions"[^']*\})'\)/gs)];
  const rows = payloads.map((match, index) => {
    const config = JSON.parse(match[1]);
    const pack = config.oauth_permissions.packs[0];
    return {
      id: 'plg_' + String(index + 1).padStart(16, '0'),
      plugin_key: pack.id,
      display_name: pack.label,
      description: pack.description,
      category: 'cloudflare',
      config_json: JSON.stringify(config),
    };
  });
  const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }) } };
  const catalog = await createPluginOAuthPermissionRegistry(env).getOAuthPermissionCatalog('cloudflare');
  assert.equal(catalog.packs.length, 8);
  assert.equal(catalog.availablePermissions.length, 374);
  assert.equal(new Set(catalog.availablePermissions.map(permission => permission.scope)).size, 374);
  assert.equal(catalog.capabilities.length, 39);
  assert.equal(catalog.pluginKeys.length, 8);
  assert.deepEqual(catalog.defaultPacks, []);
  assert.deepEqual(catalog.defaultCapabilities, []);
  assert.equal(catalog.allowFullCatalogOptIn, false);
});

test('domain plugin migration partitions every Cloudflare scope and capability exactly once', () => {
  const sql = readFileSync(new URL('../migrations/1404_cloudflare_permission_plugin_families.sql', import.meta.url), 'utf8');
  const payloads = [...sql.matchAll(/json\('(\{[^']*"oauth_permissions"[^']*\})'\)/gs)];
  assert.equal(payloads.length, 8, 'expected eight plugin-owned permission catalogs');
  const catalogs = payloads.map(match => JSON.parse(match[1]).oauth_permissions);
  const scopes = catalogs.flatMap(catalog => catalog.available_permissions.map(permission => permission.scope));
  const capabilities = catalogs.flatMap(catalog => catalog.capabilities.map(capability => capability.id));
  assert.equal(scopes.length, 374);
  assert.equal(new Set(scopes).size, 374);
  assert.equal(capabilities.length, 39);
  assert.equal(new Set(capabilities).size, 39);
  assert.ok(catalogs.every(catalog => catalog.default_packs.length === 0));
  assert.ok(catalogs.every(catalog => catalog.default_capabilities.length === 0));
  assert.ok(catalogs.every(catalog => catalog.allow_full_catalog_opt_in === false));
  assert.deepEqual(catalogs[0].baseline_scopes, ['account-settings.read', 'user-details.read', 'memberships.read', 'offline_access']);
  assert.match(sql, /plugin_key='cloudflare-api-runtime'/);
  assert.match(sql, /oauth_connection_table/);
  assert.equal((sql.match(/json\('\[\]'\),json\('\["typed","api"\]'\)/g) || []).length, 8);
  assert.match(sql, /tool_name=replace\(tool_name,'agentsam_mcp_','cloudflare_api_runtime_'\)/);
  assert.match(sql, /INSERT OR IGNORE INTO agentsam_capabilities/);
  assert.doesNotMatch(sql, /DELETE FROM agentsam_plugin_oauth_grants/);
});

test('host adapter does not assume a database binding exists', async () => {
  assert.equal(await createPluginOAuthPermissionRegistry({}).getOAuthPermissionCatalog('cloudflare'), null);
});
