import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createPluginOAuthPermissionRegistry } from './cloudflare-plugin-permission-registry.js';

test('host adapter reads the configured Cloudflare provider plugin permission authority', async () => {
  let sql = '';
  let args = [];
  const env = {
    DB: {
      prepare(statement) {
        sql = statement;
        return {
          bind(...values) {
            args = values;
            return {
              first: async () => ({
                id: 'plg_root',
                plugin_key: 'cloudflare',
                config_json: JSON.stringify({
                  oauth_permissions: {
                    version: 1,
                    baseline_scopes: ['offline_access'],
                    default_packs: [],
                    default_capabilities: ['cloudflare.r2'],
                    allow_full_catalog_opt_in: true,
                    aliases: { media: ['store', 'create'] },
                    packs: [
                      { id: 'watch', label: 'Watch', read_scopes: ['workers-tail.read'], write_scopes: [] },
                      { id: 'store', label: 'Store', read_scopes: ['d1.read'], write_scopes: ['d1.write'] },
                      { id: 'create', label: 'Create', read_scopes: ['images.read'], write_scopes: ['images.write'] },
                    ],
                    capabilities: [{ id: 'cloudflare.r2', scopes: ['workers-r2.read', 'workers-r2.write'] }],
                    available_permissions: [{ scope: 'access-policy.read', label: 'Read Access Policies', category: 'zero-trust' }],
                  },
                }),
              }),
            };
          },
        };
      },
    },
  };
  const catalog = await createPluginOAuthPermissionRegistry(env).getOAuthPermissionCatalog('cloudflare');
  assert.deepEqual(args, ['cloudflare', 'cloudflare']);
  assert.match(sql, /plugin_key=\?/);
  assert.equal(catalog.pluginId, 'plg_root');
  assert.equal(catalog.pluginKey, 'cloudflare');
  assert.deepEqual(catalog.baselineScopes, ['offline_access']);
  assert.deepEqual(catalog.defaultPacks, []);
  assert.deepEqual(catalog.defaultCapabilities, ['cloudflare.r2']);
  assert.equal(catalog.allowFullCatalogOptIn, true);
  assert.deepEqual(catalog.packs.find((pack) => pack.id === 'store').scopes, ['d1.read', 'd1.write']);
  assert.ok(catalog.availablePermissions.some((permission) => permission.scope === 'images.write'));
  assert.ok(catalog.availablePermissions.some((permission) => permission.scope === 'access-policy.read' && permission.label === 'Read Access Policies'));
});

test('host adapter fails closed if the configured plugin permission catalog is missing or malformed', async () => {
  for (const row of [
    null,
    { id: 'plg_root', plugin_key: 'cloudflare', config_json: '{"oauth_permissions":{"version":2}}' },
    { id: 'plg_root', plugin_key: 'cloudflare', config_json: '{invalid-json' },
  ]) {
    const env = {
      DB: {
        prepare: () => ({
          bind: () => ({ first: async () => row }),
        }),
      },
    };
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
            first: async () => ({
              id: 'plg_other',
              plugin_key: 'my-google-connector',
              config_json: JSON.stringify({
                oauth_permissions: {
                  version: 1,
                  default_scopes: ['profile'],
                  available_scopes: ['profile'],
                },
              }),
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
});

test('host adapter reads previously granted scopes for the exact active account', async () => {
  let sql = '';
  let args = [];
  const env = {
    CLOUDFLARE_OAUTH_CLIENT_ID: 'cloudflare-client',
    DB: {
      prepare(statement) {
        sql = statement;
        return {
          bind(...values) {
            args = values;
            return { first: async () => ({ scopes: 'd1.read images.read' }) };
          },
        };
      },
    },
  };
  const scopes = await createPluginOAuthPermissionRegistry(env).getActiveGrantedScopes({
    ownerId: 'user-1',
    providerKey: 'cloudflare',
    accountIdentifier: 'account-1',
  });
  assert.deepEqual(args, ['user-1', 'cloudflare', 'account-1', 'cloudflare-client']);
  assert.match(sql, /FROM user_oauth_tokens/);
  assert.match(sql, /account_id=\?/);
  assert.match(sql, /account_identifier=\?/);
  assert.match(sql, /oauth_owner/);
  assert.match(sql, /oauth_client_id/);
  assert.deepEqual(scopes, ['d1.read', 'images.read']);
});

test('host adapter returns an empty grant for no active token and null when the host store is unavailable', async () => {
  const emptyEnv = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
  };
  assert.deepEqual(await createPluginOAuthPermissionRegistry(emptyEnv).getActiveGrantedScopes({
    ownerId: 'user-1', providerKey: 'cloudflare', accountIdentifier: 'account-1',
  }), []);
  assert.equal(await createPluginOAuthPermissionRegistry({}).getActiveGrantedScopes({
    ownerId: 'user-1', providerKey: 'cloudflare', accountIdentifier: 'account-1',
  }), null);
});

test('plugin-owned migration preserves the Cloudflare catalog and the exact default grant', () => {
  const sql = readFileSync(new URL('../migrations/1387_plugin_owned_oauth_permissions.sql', import.meta.url), 'utf8');
  const match = sql.match(/json\('({[\s\S]*?})'\)/);
  assert.ok(match, 'expected a plugin-owned OAuth permission JSON payload');
  const catalog = JSON.parse(match[1]);
  assert.deepEqual(catalog.packs.map((pack) => pack.id).sort(), ['build', 'create', 'publish', 'store', 'watch']);
  assert.deepEqual(catalog.default_capabilities, [
    'cloudflare.workers',
    'cloudflare.d1',
    'cloudflare.r2',
    'cloudflare.pages',
    'cloudflare.images',
    'cloudflare.stream',
    'cloudflare.vectorize',
    'cloudflare.hyperdrive',
    'cloudflare.mcp_portals',
    'cloudflare.agents',
    'cloudflare.workflows',
  ]);
  assert.equal(catalog.capabilities.length, 39);
  assert.equal(catalog.available_permissions.length, 374);
  assert.equal(catalog.allow_full_catalog_opt_in, true);
});

test('host adapter does not assume a database binding exists', async () => {
  assert.equal(await createPluginOAuthPermissionRegistry({}).getOAuthPermissionCatalog('cloudflare'), null);
});



test('parent Cloudflare migration restores the exact canonical catalog without rewriting the legacy MCP plugin', () => {
  const legacySql = readFileSync(new URL('../migrations/1387_plugin_owned_oauth_permissions.sql', import.meta.url), 'utf8');
  const restoreSql = readFileSync(new URL('../migrations/1400_restore_cloudflare_oauth_permission_catalog.sql', import.meta.url), 'utf8');
  const extract = (sql) => {
    const match = sql.match(/json\('(\{[\s\S]*?\})'\)/);
    assert.ok(match, 'expected a Cloudflare OAuth permission catalog payload');
    return JSON.parse(match[1]);
  };
  const canonical = extract(legacySql);
  assert.deepEqual(extract(restoreSql), canonical);
  assert.match(restoreSql, /WHERE plugin_key = 'cloudflare'\s+AND provider_key = 'cloudflare'\s+AND plugin_kind = 'oauth'/);
  assert.doesNotMatch(restoreSql, /agentsam-mcp/);

  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agentsam_plugins (
    plugin_key TEXT PRIMARY KEY, provider_key TEXT, plugin_kind TEXT,
    config_json TEXT, updated_at INTEGER
  )`);
  db.prepare('INSERT INTO agentsam_plugins VALUES (?,?,?,?,0)').run('cloudflare', 'cloudflare', 'oauth', '{}');
  db.prepare('INSERT INTO agentsam_plugins VALUES (?,?,?,?,0)').run('agentsam-mcp', 'cloudflare', 'oauth', '{}');
  db.exec(restoreSql);
  const parent = JSON.parse(db.prepare('SELECT config_json FROM agentsam_plugins WHERE plugin_key=?').get('cloudflare').config_json);
  const legacy = JSON.parse(db.prepare('SELECT config_json FROM agentsam_plugins WHERE plugin_key=?').get('agentsam-mcp').config_json);
  assert.deepEqual(parent.oauth_permissions, canonical);
  assert.equal(legacy.oauth_permissions, undefined);
  db.close();
});
