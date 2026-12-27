import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { stageDesktopPublicAssets, assertDesktopPublicBoundary } from './desktop-public-assets.mjs';

test('desktop stages app assets without hosted website, docs or overwriting generated assets', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-desktop-public-'));
  try {
    const source = join(root, 'public');
    const output = join(root, 'desktop-dist');
    for (const dir of ['site', 'docs', 'brand', 'cad-creator', 'theme-editor']) {
      mkdirSync(join(source, dir), { recursive: true });
      writeFileSync(join(source, dir, 'index.html'), dir);
    }
    writeFileSync(join(source, '.gitignore'), '*');
    writeFileSync(join(source, 'cad-creator', '.gitignore'), '*');
    mkdirSync(join(output, 'theme-editor'), { recursive: true });
    writeFileSync(join(output, 'theme-editor/index.html'), 'generated');
    stageDesktopPublicAssets(source, output);
    for (const dir of ['site', 'docs', '.gitignore']) assert.equal(existsSync(join(output, dir)), false);
    for (const dir of ['brand', 'cad-creator']) assert.equal(readFileSync(join(output, dir, 'index.html'), 'utf8'), dir);
    assert.equal(readFileSync(join(output, 'theme-editor/index.html'), 'utf8'), 'generated');
    assert.equal(existsSync(join(source, 'site/index.html')), true);
    assert.equal(existsSync(join(output, 'cad-creator/.gitignore')), false);
    assert.equal(existsSync(join(source, 'cad-creator/.gitignore')), true);
    // Static desktop artifact carries the PWA manifest the hosted Worker
    // serves dynamically; the service worker cache.addAll() requires it.
    const manifest = JSON.parse(readFileSync(join(output, '__agentsam/pwa/manifest.webmanifest'), 'utf8'));
    assert.equal(manifest.name, 'AgentSam');
    assert.equal(manifest.display, 'standalone');
    assert.ok(manifest.icons.some((icon) => icon.src === '/__agentsam/pwa/icon-512.png'));
    mkdirSync(join(output, 'site'));
    assert.throws(() => assertDesktopPublicBoundary(output), /hosted-only asset: site/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('published package files exclude hosted website trees even if staged', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const dir of ['site', 'docs', 'learn', 'privacy', 'terms']) {
    assert.ok(pkg.files.includes(`!desktop-dist/${dir}/**`), `missing exclusion for ${dir}`);
  }
});
