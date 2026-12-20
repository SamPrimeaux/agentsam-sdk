import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// Installed-release guard: the self-referencing import in
// src/commands/imessage.js only resolves in an installed SDK if the export
// map points at a real file AND that tree is in the published `files`.
test('@inneranimalmedia/agentsam-sdk/communications exports resolve and ship', async () => {
  const root = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(root.exports['./communications'], './packages/agentsam-communications/src/index.js');
  assert.ok(root.files.includes('packages/agentsam-communications'),
    'communications tree must be in published files or the installed import breaks');
  const mod = await import('@inneranimalmedia/agentsam-sdk/communications');
  assert.equal(typeof mod.createDaemonClient, 'function');
  assert.equal(typeof mod.normalizeHandle, 'function');
  assert.ok(mod.DaemonError.prototype instanceof Error);
  assert.equal(mod.normalizeHandle('Me@Example.COM'), 'me@example.com');
  assert.throws(() => mod.createDaemonClient({}), /daemon_token_provider_required/);
});
