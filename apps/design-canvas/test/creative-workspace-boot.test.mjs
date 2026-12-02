import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const stagePath = new URL('../../local-studio/frontend/src/components/workbench/creative-workspace-stage.tsx', import.meta.url);
const appPath = new URL('../src/DesignCanvasApp.tsx', import.meta.url);
const sideStagePath = new URL('../../local-studio/frontend/src/components/workbench/side-stage.tsx', import.meta.url);
const [stage, app, sideStage] = await Promise.all([
  readFile(stagePath, 'utf8'),
  readFile(appPath, 'utf8'),
  readFile(sideStagePath, 'utf8'),
]);

test('gallery and new-canvas routes mount before the saved-document collection is hydrated', () => {
  const galleryBranch = stage.indexOf('if (!requestedId) {');
  const galleryReady = stage.indexOf('setReady(true);', galleryBranch);
  const backgroundHydration = stage.indexOf('void hydrateCollection("");', galleryReady);
  const galleryBoot = stage.slice(galleryBranch, backgroundHydration + 'void hydrateCollection("");'.length);
  assert.ok(galleryBranch >= 0);
  assert.ok(galleryReady > galleryBranch);
  assert.ok(backgroundHydration > galleryReady);
  assert.ok(galleryBoot.indexOf("setReady(true);") < galleryBoot.indexOf('void hydrateCollection("");'));
  assert.doesNotMatch(galleryBoot, /await fetch|await hydrateCollection/);
});

test('a direct canvas URL loads only its requested document before mounting', () => {
  const requestedFetch = stage.indexOf('const response = await fetch(API + "/" + encodeURIComponent(requestedId)');
  const requestedReady = stage.indexOf('setReady(true);', requestedFetch);
  const backgroundHydration = stage.indexOf('void hydrateCollection(requestedId);', requestedReady);
  assert.ok(requestedFetch >= 0);
  assert.ok(requestedReady > requestedFetch);
  assert.ok(backgroundHydration > requestedReady);
  assert.doesNotMatch(stage, /Opening Creative Workspace/);
  assert.doesNotMatch(sideStage, /Opening Creative Workspace/);
});

test('late account-library hydration merges without replacing mounted edits', () => {
  assert.match(app, /mergeHydratedArtifacts/);
  assert.ok(app.includes('setArtifacts((current) => mergeHydratedArtifacts(current, hydrated));'));
});
