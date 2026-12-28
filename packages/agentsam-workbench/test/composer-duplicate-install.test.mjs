import test from 'node:test';
import assert from 'node:assert/strict';
import { projectComposerCatalog } from '../dist/agent/capability-catalog.js';

test('a connected install wins over a stale disabled install of the same plugin', () => {
  const row = { id: 'plg_gh', plugin_key: 'github', display_name: 'GitHub' };
  const stale = { ...row, is_enabled: false, setup_status: 'configured' };
  const live = { ...row, is_enabled: true, setup_status: 'connected', health_status: 'healthy' };
  for (const plugins of [[stale, live], [live, stale]]) {
    const found = projectComposerCatalog({ plugins }).filter(e => e.mention === '@github');
    assert.equal(found.length, 1);
    assert.equal(found[0].ready, true);
    assert.deepEqual(found[0].action, { type: 'mention' });
  }
});
