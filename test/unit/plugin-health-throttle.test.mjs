import assert from 'node:assert/strict';
import test from 'node:test';
import { recordPluginHealthCheck } from '../../src/plugins/registry.js';

function fakeDb(currentStatus) {
  const inserts = [];
  return {
    inserts,
    prepare(sql) {
      return {
        bind: () => ({
          first: async () => ({ health_status: currentStatus }),
          run: async () => { if (/INSERT INTO agentsam_plugin_health_checks/.test(sql)) inserts.push(sql); return {}; },
        }),
        run: async () => { if (/INSERT INTO agentsam_plugin_health_checks/.test(sql)) inserts.push(sql); return {}; },
      };
    },
  };
}
const base = { pluginId: 'plg_x', pluginKey: 'x', accountId: 'a', checkKind: 'oauth_probe', checkSource: 'page_load' };

test('page-load probes with an unchanged status do not add a history row', async () => {
  const db = fakeDb('healthy');
  await recordPluginHealthCheck(db, { ...base, status: 'healthy' });
  assert.equal(db.inserts.length, 0);
});
test('a changed status and any manual check still record history', async () => {
  const db = fakeDb('healthy');
  await recordPluginHealthCheck(db, { ...base, status: 'auth_error' });
  await recordPluginHealthCheck(db, { ...base, status: 'healthy', checkSource: 'manual' });
  assert.equal(db.inserts.length, 2);
});
