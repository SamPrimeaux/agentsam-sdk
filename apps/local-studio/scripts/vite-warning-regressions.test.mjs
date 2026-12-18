import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const STUDIO = path.resolve(HERE, '..');
const read = (relative) => readFileSync(path.join(REPO_ROOT, relative), 'utf8');

test('auth identity state has one dependency direction and no ineffective dynamic import', () => {
  const client = read('apps/local-studio/frontend/src/lib/auth/client.ts');
  const identity = read('apps/local-studio/frontend/src/lib/auth/use-current-user.ts');
  assert.match(client, /from "\.\/browser-auth-state"/);
  assert.match(client, /import \{ browserIdentity \} from "\.\/use-current-user"/);
  assert.doesNotMatch(client, /import\(["']\.\/use-current-user["']\)/);
  assert.doesNotMatch(identity, /from ["']\.\/client["']/);
});

test('heavy creative editors and 3D scene components load at their feature boundaries', () => {
  const creativeStage = read('apps/local-studio/frontend/src/components/workbench/creative-workspace-stage.tsx');
  const movieMode = read('apps/agentsam-copro-studio/src/MovieModeApp.tsx');
  assert.match(creativeStage, /lazy\(\(\) => import\("@inneranimalmedia\/agentsam-design-canvas\/app"\)/);
  assert.match(creativeStage, /from "@inneranimalmedia\/agentsam-design-canvas\/core"/);
  assert.doesNotMatch(creativeStage, /from "@inneranimalmedia\/agentsam-design-canvas\/react"/);
  assert.match(movieMode, /React\.lazy\(\(\) => import\('\.\/CoProWorldScene'\)/);
  assert.match(movieMode, /from "@inneranimalmedia\/copro-templates\/motion"/);
  assert.doesNotMatch(movieMode, /import\(["']@inneranimalmedia\/copro-templates\/motion["']\)/);
});

test('TanStack route discovery sees only route modules, not helpers or tests', () => {
  const routes = path.join(STUDIO, 'frontend/src/routes/api');
  const helpers = path.join(STUDIO, 'frontend/src/lib/chat');
  for (const name of ['chat-tools.ts', 'chat-upstream.ts', 'chat-tools.test.ts', 'chat-upstream.test.ts']) {
    assert.equal(existsSync(path.join(routes, name)), false, `${name} must not live in routes/api`);
    assert.equal(existsSync(path.join(helpers, name)), true, `${name} must live in lib/chat`);
  }
  const route = read('apps/local-studio/frontend/src/routes/api/chat.ts');
  assert.match(route, /\.\.\/\.\.\/lib\/chat\/chat-tools/);
  assert.match(route, /\.\.\/\.\.\/lib\/chat\/chat-upstream/);
});

test('Ecommerce host styles and classic scripts are injected after Vite builds its SPA', () => {
  const index = read('apps/ecommerce-cms-agentsam/frontend/index.html');
  const vite = read('apps/ecommerce-cms-agentsam/frontend/vite.config.ts');
  const assets = read('apps/ecommerce-cms-agentsam/bin/build-assets.mjs');
  assert.match(index, /AGENTSAM_HOST_ADMIN_STYLES/);
  assert.match(index, /AGENTSAM_HOST_ADMIN_SCRIPTS/);
  assert.doesNotMatch(index, /<script src="\/admin\/js\/(?:shell|inspector)\.js"/);
  assert.doesNotMatch(index, /<link rel="stylesheet" href="\/admin\/css\/(?:admin|console)\.css"/);
  assert.match(vite, /hostAdminAssetsPlugin/);
  assert.match(assets, /renderHostAdminAssets/);
  assert.match(assets, /Ecommerce host-admin asset missing from release/);
});

test('Local Studio shared Vite config does not conflict with Nitro inline output', () => {
  const vite = read('apps/local-studio/vite.config.ts');
  assert.doesNotMatch(vite, /rolldownOptions\s*:/);
  assert.match(vite, /chunkSizeWarningLimit: 1200/);
});

test('SamSketch keeps Three core static and lazily loads GLTF export code', () => {
  const cad = read('apps/samsketch/src/cad.ts');
  const main = read('apps/samsketch/src/main.ts');
  const importer = read('apps/samsketch/src/scene-file-import.ts');
  assert.match(cad, /import \* as THREE from 'three'/);
  assert.doesNotMatch(cad, /import\(['"]three['"]\)/);
  assert.match(cad, /await import\('three\/addons\/exporters\/GLTFExporter\.js'\)/);
  assert.doesNotMatch(main, /import\s+\{\s*GLTFExporter\s*\}/);
  assert.match(main, /await import\("three\/addons\/exporters\/GLTFExporter\.js"\)/);
  assert.doesNotMatch(importer, /import\s+\{\s*GLTFExporter\s*\}/);
  assert.match(importer, /await import\('three\/addons\/exporters\/GLTFExporter\.js'\)/);
});
