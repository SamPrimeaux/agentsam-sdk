import test from 'node:test';
import assert from 'node:assert/strict';
import { materializeCloudflarePlugin } from './plugin-registry.js';
import { updatePluginPreferences } from '../../../../src/plugins/registry.js';

test('Cloudflare runtime materializes domain installs only from Local Studio-owned grants and preserves disabled state', async () => {
  const pluginRows = [
    {
      id: 'plg_workers',
      plugin_key: 'cloudflare-developer-platform',
      config_json: JSON.stringify({
        oauth_permissions: {
          baseline_scopes: ['offline_access'],
          packs: [{ id: 'cloudflare-developer-platform', scopes: ['workers-scripts.read'] }],
        },
      }),
      composer_visible: 1,
      settings_visible: 1,
    },
    {
      id: 'plg_security',
      plugin_key: 'cloudflare-app-security',
      config_json: JSON.stringify({
        oauth_permissions: {
          baseline_scopes: ['offline_access'],
          packs: [{ id: 'cloudflare-app-security', scopes: ['access-policy.read'] }],
        },
      }),
      composer_visible: 1,
      settings_visible: 1,
    },
  ];
  const tokenRows = [{
    account_identifier: '0123456789abcdef0123456789abcdef',
    scopes: 'offline_access workers-scripts.read access-policy.read',
    is_active: 1,
    revoked_at: null,
    last_refresh_error_code: null,
    refresh_token_encrypted: 'sealed-refresh',
  }];
  const statements = [];
  const inserts = [];
  let installedManifest = null;
  const env = {
    CLOUDFLARE_OAUTH_CLIENT_ID: 'cloudflare-client',
    DB: {
      prepare(sql) {
        const record = { sql, args: [] };
        statements.push(record);
        return {
          bind(...args) {
            record.args = args;
            return this;
          },
          async all() {
            if (sql.includes('FROM agentsam_plugins')) return { results: pluginRows };
            if (sql.includes('FROM user_oauth_tokens')) return { results: tokenRows };
            return { results: [] };
          },
          async first() {
            if (sql.includes("instance_key='default'")) return null;
            if (sql.includes('instance_key=?')) {
              return record.args[1] === 'plg_security'
                ? { enabled: 0, setup_status: 'connected', config_json: JSON.stringify({ user_disabled: true }) }
                : null;
            }
            return null;
          },
          async run() {
            if (sql.includes('INSERT INTO agentsam_plugin_installations')) inserts.push(record);
            return { success: true, meta: { changes: 1 } };
          },
        };
      },
    },
  };

  const result = await materializeCloudflarePlugin(env, 'acct-1', {
    installPlugin: async (_db, options) => {
      installedManifest = options.manifest;
      return { plugin_id: 'plg_runtime', plugin_key: 'cloudflare-api-runtime' };
    },
    connected: true,
  });

  assert.equal(installedManifest.plugin_key, 'cloudflare-api-runtime');
  assert.equal(installedManifest.health_strategy, 'none');
  const catalogQuery = statements.find(row => row.sql.includes('FROM agentsam_plugins'));
  assert.match(catalogQuery.sql, /plugin_key<>'cloudflare'/);
  const tokenQuery = statements.find(row => row.sql.includes('FROM user_oauth_tokens'));
  assert.match(tokenQuery.sql, /oauth_owner='local-studio'/);
  assert.match(tokenQuery.sql, /oauth_client_id IN \(\?, 'legacy-local-studio'\)/);
  assert.deepEqual(tokenQuery.args, ['acct-1', 'cloudflare-client']);

  assert.equal(result.domainPlugins.length, 2);
  const workers = result.domainPlugins.find(row => row.plugin_key === 'cloudflare-developer-platform');
  const security = result.domainPlugins.find(row => row.plugin_key === 'cloudflare-app-security');
  assert.equal(workers.enabled, 1);
  assert.equal(workers.setup_status, 'connected');
  assert.equal(security.enabled, 0);
  assert.equal(security.setup_status, 'disabled');

  const workersInsert = inserts.find(row => row.args[1] === 'plg_workers');
  const securityInsert = inserts.find(row => row.args[1] === 'plg_security');
  assert.equal(workersInsert.args[3], 1);
  assert.equal(workersInsert.args[4], 'connected');
  assert.equal(securityInsert.args[3], 0);
  assert.equal(securityInsert.args[4], 'disabled');
  assert.ok(inserts.every(row => row.sql.includes("$.user_disabled")));
  assert.ok(inserts.every(row => row.sql.includes("json_extract(agentsam_plugin_installations.config_json")));
  assert.ok(inserts.every(row => row.sql.includes("setup_status='disabled' THEN 1 ELSE 0")));
  assert.equal(statements.some(row => row.sql.includes('agentsam_plugin_health_checks')), false,
    'materializing a connected Cloudflare installation must not create health evidence');
});


test('user-initiated plugin enable changes persist an explicit per-install disable preference', async () => {
  async function update(enabled) {
    const writes = [];
    const row = {
      id: 'plg_test', plugin_key: 'example-plugin', account_id: 'acct-1',
      mention_aliases_json: '[]', capabilities_json: '[]', tool_lanes_json: '[]',
      config_json: '{}', metadata_json: '{}', install_config_json: '{}',
    };
    const db = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async run() {
                writes.push({ sql, args });
                return { success: true, meta: { changes: 1 } };
              },
              async first() { return row; },
            };
          },
        };
      },
    };
    await updatePluginPreferences(db, {
      accountId: 'acct-1',
      pluginId: 'plg_test',
      enabled,
      userInitiated: true,
    });
    return writes[0];
  }

  const disabled = await update(false);
  assert.match(disabled.sql, /config_json=json_set/);
  assert.deepEqual(disabled.args.slice(0, 2), [0, 1]);

  const enabled = await update(true);
  assert.match(enabled.sql, /config_json=json_set/);
  assert.deepEqual(enabled.args.slice(0, 2), [1, 0]);
});

test('plugin preference values stay aligned when enabled and visibility fields are updated together', async () => {
  const writes = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              writes.push({ sql, args });
              return { success: true, meta: { changes: 1 } };
            },
            async first() {
              return {
                id: 'plg_test', plugin_key: 'example-plugin', account_id: 'acct-1',
                mention_aliases_json: '[]', capabilities_json: '[]', tool_lanes_json: '[]',
                config_json: '{}', metadata_json: '{}', install_config_json: '{}',
              };
            },
          };
        },
      };
    },
  };
  await updatePluginPreferences(db, {
    accountId: 'acct-1',
    pluginId: 'plg_test',
    enabled: false,
    composerVisible: true,
    settingsVisible: false,
    displayName: 'Example',
    userInitiated: true,
  });
  assert.deepEqual(writes[0].args.slice(0, 5), [0, 1, 0, 1, 'Example']);
});
