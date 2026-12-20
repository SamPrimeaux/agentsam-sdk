import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildHostManifests, syncHostManifests, PLUGIN_HOST_DIRS } from '../../src/plugins/host-manifests.js';

function fixture(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-plugin-hosts-'));
  fs.writeFileSync(path.join(root, 'plugin.json'), JSON.stringify({
    name: 'demo', version: '1.2.3', description: 'Demo plugin', author: { name: 'A' }, keywords: ['x'],
    homepage: 'https://example.test', repository: 'https://example.test/repo', license: 'MIT',
    extensions: { 'com.openai': { interface: { displayName: 'Demo', defaultPrompt: ['hi'] } } },
    ...extra,
  }));
  return root;
}

test('three peer hosts each get their own manifest folder', () => {
  assert.deepEqual(Object.values(PLUGIN_HOST_DIRS), ['.claude-plugin', '.codex-plugin', '.agentsam-plugin']);
});

test('host manifests are generated from the single portable source', () => {
  const root = fixture();
  fs.mkdirSync(path.join(root, 'skills'));
  const { claude, codex, agentsam } = buildHostManifests(root);
  assert.deepEqual(Object.keys(claude), ['name', 'version', 'description', 'author', 'keywords', 'homepage', 'repository', 'license']);
  assert.equal(codex.skills, './skills');
  assert.equal(codex.interface.displayName, 'Demo');
  assert.equal(agentsam.skills, './skills');
  assert.equal(agentsam.interface.displayName, 'Demo');
  for (const manifest of [claude, codex, agentsam]) {
    assert.equal(manifest.name, 'demo');
    assert.equal(manifest.version, '1.2.3');
  }
});

test('component pointers appear only when the file exists', () => {
  const root = fixture();
  assert.equal(buildHostManifests(root).agentsam.mcpServers, undefined);
  assert.equal(buildHostManifests(root).agentsam.product, undefined);
  fs.writeFileSync(path.join(root, 'mcp.json'), '{}');
  fs.writeFileSync(path.join(root, 'agentsam.product.json'), '{}');
  const { agentsam } = buildHostManifests(root);
  assert.equal(agentsam.mcpServers, './mcp.json');
  assert.equal(agentsam.product, './agentsam.product.json');
});

test('sync writes the folders, check detects missing and drift, sync repairs', () => {
  const root = fixture();
  assert.equal(syncHostManifests(root, { check: true }).ok, false);
  assert.deepEqual(syncHostManifests(root, { check: true }).hosts.map((row) => row.status), ['missing', 'missing', 'missing']);
  assert.deepEqual(syncHostManifests(root).hosts.map((row) => row.status), ['created', 'created', 'created']);
  assert.equal(syncHostManifests(root, { check: true }).ok, true);
  for (const directory of Object.values(PLUGIN_HOST_DIRS)) {
    assert.deepEqual(fs.readdirSync(path.join(root, directory)), ['plugin.json']);
  }
  const claude = path.join(root, '.claude-plugin', 'plugin.json');
  fs.writeFileSync(claude, fs.readFileSync(claude, 'utf8').replace('1.2.3', '9.9.9'));
  const drift = syncHostManifests(root, { check: true });
  assert.equal(drift.ok, false);
  assert.equal(drift.hosts.find((row) => row.host === 'claude').status, 'drift');
  assert.equal(syncHostManifests(root).hosts.find((row) => row.host === 'claude').status, 'updated');
  assert.equal(syncHostManifests(root, { check: true }).ok, true);
});

test('the shipped PrimeTech plugin has all three manifests in sync', () => {
  const root = path.resolve(import.meta.dirname, '..', '..', 'packages', 'primetech-procedures');
  const result = syncHostManifests(root, { check: true });
  assert.deepEqual(result.hosts.filter((row) => row.status !== 'unchanged'), []);
});
