import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const registryPath = new URL('../src/creative-registry.ts', import.meta.url);

async function loadRegistry() {
  const result = await build({
    entryPoints: [registryPath.pathname],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
}

test('PrimeTech creative kinds have one canonical ordered registry', async () => {
  const registry = await loadRegistry();
  assert.deepEqual(registry.CREATIVE_KIND_REGISTRY.map(kind => kind.type), [
    'page', 'document', 'spreadsheet', 'slides', 'design', 'system', 'whiteboard', 'code',
  ]);
  assert.equal(new Set(registry.CREATIVE_KIND_REGISTRY.map(kind => kind.type)).size, 8);
  for (const kind of registry.CREATIVE_KIND_REGISTRY) {
    assert.ok(kind.label);
    assert.ok(kind.cardLabel);
    assert.ok(kind.filterLabel);
    assert.ok(kind.createLabel);
    assert.ok(kind.defaultName);
    assert.ok(kind.icon);
    assert.ok(kind.editor);
    assert.equal(typeof kind.supportsCanvasComments, 'boolean');
    assert.ok(kind.launch);
    assert.ok(kind.persistence);
  }
});

test('all canvas kinds launch in Creative Workspace and Code hands off to Work IDE', async () => {
  const registry = await loadRegistry();
  const canvasKinds = registry.CREATIVE_KIND_REGISTRY.filter(kind => kind.type !== 'code');
  assert.ok(canvasKinds.every(kind => kind.launch === 'creative-workspace'));
  assert.ok(canvasKinds.every(kind => kind.persistence === 'creative-artifact'));
  const code = registry.getCreativeKind('code');
  assert.equal(registry.getCreativeKind('slides').editor, 'slides-editor');
  assert.equal(registry.getCreativeKind('design').editor, 'canvas-engine');
  assert.equal(registry.getCreativeKind('system').editor, 'design-system-editor');
  assert.equal(code.createLabel, 'Create in Code');
  assert.equal(code.editor, 'work-ide');
  assert.equal(code.launch, 'work-ide');
  assert.equal(code.persistence, 'work-ide');
});

test('creative host validation accepts registered kinds and rejects unrelated routes', async () => {
  const registry = await loadRegistry();
  for (const kind of registry.CREATIVE_KIND_REGISTRY) assert.equal(registry.isCreativeType(kind.type), true);
  for (const value of [null, undefined, '', 'brand', 'workflow', 'automation', 'not-a-kind']) {
    assert.equal(registry.isCreativeType(value), false);
  }
  assert.equal(registry.getCreativeKindLabel('system'), 'Design System');
});


test('Design Canvas and Local Studio consume the registry for creation and host routing', async () => {
  const appPath = new URL('../src/DesignCanvasApp.tsx', import.meta.url);
  const stagePath = new URL('../../local-studio/frontend/src/components/workbench/creative-workspace-stage.tsx', import.meta.url);
  const app = await readFile(appPath, 'utf8');
  const stage = await readFile(stagePath, 'utf8');
  assert.match(app, /CREATIVE_KIND_REGISTRY\.map/);
  assert.match(app, /getCreativeKind\(artifact\.type\)\.cardLabel/);
  assert.match(stage, /isCreativeType\(item\.type\)/);
  assert.match(stage, /getCreativeKind\(creativeHost\)\.launch === "work-ide"/);
  assert.match(stage, /store\.createCodeSession\(\)/);
  assert.doesNotMatch(stage, /\["page", "document", "spreadsheet", "slides", "design", "code", "system", "whiteboard"\]/);
});
