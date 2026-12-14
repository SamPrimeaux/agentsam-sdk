import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPluginInstallation } from './github-app-settings.js';

const ACCOUNT_ID = 'au_871d920d1233cbd1';
const CLIENT_ID = 'Iv23likfrsHDFXHiiXAK';

test('GitHub App settings selects only the plugin installation granted to the configured App client ID', async () => {
  const calls = [];
  const expected = {
    id: 'pinst_agentsam_local_studio',
    account_id: ACCOUNT_ID,
    setup_status: 'disabled',
    enabled: 0,
    resource_scope_json: JSON.stringify({ provider: 'github', owner: 'account' }),
  };
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ sql, args });
              return expected;
            },
          };
        },
      };
    },
  };
  const row = await loadPluginInstallation(DB, ACCOUNT_ID, CLIENT_ID);
  assert.equal(row.id, 'pinst_agentsam_local_studio');
  assert.match(calls[0].sql, /JOIN agentsam_plugin_oauth_grants/);
  assert.match(calls[0].sql, /i\.setup_status IN \\('connected','disabled'\\)/);
  assert.doesNotMatch(calls[0].sql, /i\.enabled\\s*=\\s*1/);
  assert.match(calls[0].sql, /g\.client_id, json_extract\(g\.metadata_json, '\$\.oauth_client_id'\)\) = \?/);
  assert.deepEqual(calls[0].args, [ACCOUNT_ID, CLIENT_ID]);
});

test('GitHub App settings fails closed without the configured App client ID', async () => {
  const DB = { prepare() { throw new Error('must not query an unspecified GitHub App'); } };
  assert.equal(await loadPluginInstallation(DB, ACCOUNT_ID, ''), null);
});
