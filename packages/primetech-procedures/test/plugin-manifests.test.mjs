import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));

test('generated plugin manifests are in sync with plugin.json and package.json', () => {
  const result = spawnSync('python3', ['scripts/sync-plugin-manifests.py', '--check'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('every host manifest shares one identity, version, description and keyword set', () => {
  const pkg = read('package.json');
  const manifests = ['plugin.json', '.codex-plugin/plugin.json', '.claude-plugin/plugin.json'].map(read);
  assert.equal(read('companion.json').plugin.version, pkg.version);
  assert.equal(read('companion.json').plugin.display_name, 'PrimeTech Design Studio');
  for (const manifest of manifests) {
    assert.equal(manifest.name, 'primetech-design-studio');
    assert.equal(manifest.version, pkg.version);
    assert.equal(manifest.description, manifests[0].description);
    assert.deepEqual(manifest.keywords, manifests[0].keywords);
    assert.equal(manifest.author.email, undefined, 'shipped manifests must not carry contact emails');
  }
});

test('plugin listing artwork exists in the package', () => {
  const listing = read('plugin.json').extensions['com.openai'].interface;
  for (const key of ['logo', 'logoDark', 'composerIcon', 'composerIconDark']) {
    assert.ok(fs.existsSync(path.join(root, listing[key])), `${key}: ${listing[key]}`);
  }
});

test('every canonical skill ships SKILL.md and AgentSam metadata', () => {
  const dirs = fs.readdirSync(path.join(root, 'skills'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  assert.equal(dirs.length, 10);
  for (const dir of dirs) {
    assert.ok(fs.existsSync(path.join(root, 'skills', dir, 'SKILL.md')), `${dir}/SKILL.md`);
    assert.ok(fs.existsSync(path.join(root, 'skills', dir, 'agentsam.skill.json')), `${dir}/agentsam.skill.json`);
  }
});

test('no remote MCP manifest is advertised until a verified PrimeTech tool service exists', () => {
  assert.equal(fs.existsSync(path.join(root, '.mcp.json')), false);
  assert.equal(fs.existsSync(path.join(root, 'mcp.json')), false);
});

test('PrimeTech public listing describes real skill workflows and uses all three starter prompts', () => {
  const listing = read('plugin.json').extensions['com.openai'].interface;
  assert.deepEqual(read('.codex-plugin/plugin.json').interface, listing);
  assert.ok(listing.capabilities.length >= 10 && listing.capabilities.length <= 20);
  assert.equal(listing.defaultPrompt.length, 3);
  for (const [items, limit] of [[listing.capabilities, 120], [listing.defaultPrompt, 128]]) {
    assert.equal(new Set(items.map(item => item.trim().toLowerCase())).size, items.length);
    for (const item of items) {
      assert.ok(item.trim() && item.length <= limit);
      assert.doesNotMatch(item, /[\r\n]/);
    }
  }
  for (const domain of ['brand', 'icon', 'typography', 'UI', 'responsive', 'character', 'sprite', 'EPUB', 'OCR', 'video', 'audio']) {
    assert.ok(listing.capabilities.some(label => label.toLowerCase().includes(domain.toLowerCase())), domain);
  }
});
