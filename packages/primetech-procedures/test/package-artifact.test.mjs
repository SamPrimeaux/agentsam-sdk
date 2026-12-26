import { firstPack } from '../../../scripts/lib/npm-pack-json.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

// Every companion's avatar and scene files come from companion.json, so a new companion or scene needs no edit here.
const companionArt = JSON.parse(fs.readFileSync(path.join(packageRoot, 'companion.json'), 'utf8')).companions
  .flatMap(companion => [companion.avatar, ...Object.values(companion.scenes).map(scene => scene.src)]);

test('npm tarball includes AgentSam and OpenAI manifests, skills, and TypeScript declarations', () => {
  const result = spawnSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
    cwd: packageRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const packed = firstPack(JSON.parse(result.stdout));
  const files = new Set(packed.files.map(file => file.path));
  for (const required of [
    'agentsam.package.json',
    'plugin.json',
    'agents/openai.yaml',
    '.codex-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    'assets/primetech-design-studio.svg',
    'companion.json',
    'plugin.README.md',
    'scripts/package-openai-plugin.py',
    'src/index.d.ts',
    'src/skills.d.ts',
    'src/production-board.d.ts',
    'src/creative/index.d.ts',
    'skills/primetech-brand-kit/SKILL.md',
    'skills/primetech-iconography/SKILL.md',
    ...companionArt,
  ]) assert.ok(files.has(required), `missing from npm tarball: ${required}`);
  assert.equal(files.has('test/typescript-consumer.mts'), false, 'test fixture must not ship');

  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'agentsam.package.json'), 'utf8'));
  const npmPackage = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.name, packed.name);
  assert.equal(manifest.version, npmPackage.version, 'agentsam.package.json version must match the npm package version');
  const plugin = JSON.parse(fs.readFileSync(path.join(packageRoot, 'plugin.json'), 'utf8'));
  assert.equal(plugin.name, 'primetech-design-studio');
  assert.equal(plugin.version, npmPackage.version, 'plugin.json version is generated from package.json');
  const codexPlugin = JSON.parse(fs.readFileSync(path.join(packageRoot, '.codex-plugin', 'plugin.json'), 'utf8'));
  assert.equal(codexPlugin.name, plugin.name);
  assert.equal(codexPlugin.version, plugin.version);
  const companion = JSON.parse(fs.readFileSync(path.join(packageRoot, 'companion.json'), 'utf8'));
  assert.equal(companion.plugin.version, plugin.version);
  const ui = plugin.extensions['com.openai'].interface;
  assert.equal(ui.category, 'Creativity');
  assert.ok(ui.shortDescription.length <= 30, 'OpenAI listing subtitle exceeds 30 characters');
  assert.equal(ui.displayName, 'PrimeTech Design Studio');
  assert.equal(ui.composerIcon, './assets/primetech-design-studio.svg');
  assert.equal(ui.logo, './assets/primetech-design-studio.svg');
  const skillDirs = fs.readdirSync(path.join(packageRoot, 'skills'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(packageRoot, 'skills', entry.name, 'SKILL.md')));
  assert.equal(skillDirs.length, 10, 'expected ten canonical skills');
  for (const skillDir of skillDirs) {
    assert.ok(files.has(`skills/${skillDir.name}/SKILL.md`), `missing skill from npm tarball: ${skillDir.name}`);
    assert.ok(files.has(`skills/${skillDir.name}/agentsam.skill.json`), `missing AgentSam skill manifest from npm tarball: ${skillDir.name}`);
  }
});


test('OpenAI plugin archive contains the ten canonical skills without AgentSam-only manifests or a fake MCP endpoint', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'primetech-plugin-'));
  const archivePath = path.join(tempDir, 'primetech-design-studio.zip');
  try {
    const build = spawnSync('python3', [
      path.join(packageRoot, 'scripts', 'package-openai-plugin.py'), '--output', archivePath,
    ], { cwd: packageRoot, encoding: 'utf8' });
    assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
    const summary = JSON.parse(build.stdout);
    assert.equal(summary.plugin, 'primetech-design-studio');
    assert.equal(summary.display_name, 'PrimeTech Design Studio');
    assert.equal(summary.version, JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version);
    assert.equal(summary.skills, 10);
    assert.equal(summary.uploaded, false);

    const listing = spawnSync('python3', ['-c',
      'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps(z.namelist()))', archivePath,
    ], { encoding: 'utf8' });
    assert.equal(listing.status, 0, `${listing.stdout}\n${listing.stderr}`);
    const paths = new Set(JSON.parse(listing.stdout));
    for (const required of [
      'primetech-design-studio/plugin.json',
      'primetech-design-studio/.codex-plugin/plugin.json',
      'primetech-design-studio/agents/openai.yaml',
      'primetech-design-studio/README.md',
      'primetech-design-studio/assets/primetech-design-studio.svg',
      'primetech-design-studio/companion.json',
      'primetech-design-studio/skills/primetech-brand-kit/SKILL.md',
      'primetech-design-studio/skills/primetech-visual-qa/SKILL.md',
      ...companionArt.map(rel => `primetech-design-studio/${rel}`),
    ]) assert.ok(paths.has(required), `missing from OpenAI plugin archive: ${required}`);
    assert.equal([...paths].filter(name => /\/skills\/[^/]+\/SKILL\.md$/.test(name)).length, 10);
    assert.equal([...paths].some(name => name.endsWith('agentsam.skill.json')), false);
    assert.equal([...paths].some(name => name.endsWith('/mcp.json')), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
