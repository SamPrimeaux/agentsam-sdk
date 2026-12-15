import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
test('native Files route mounts the existing IDE and validates the selected registered file', () => {
  const route = read('frontend/src/routes/(apps)/admin/files.tsx');
  assert.ok(route.includes('<FilesStage tab={tab}'));
  assert.ok(route.includes('target?.files.find(item => item.id === file)'));
  assert.ok(route.includes('}, "workspace")'));
  assert.ok(!route.includes('to: "/admin/agentsam"'));
});
test('workspace presentation does not open a duplicate Side Stage for singleton or new tabs', () => {
  const store = read('frontend/src/lib/work/store.ts');
  const launch = store.slice(store.indexOf('openSideTab: (kind, extra'), store.indexOf('convertSideTab: (id, kind, extra)'));
  assert.equal(launch.split('sideOpen: presentation === "side"').length - 1, 2);
});
test('library and widgets share one native asset router; the gallery stays the default', () => {
  const launcher = read('frontend/src/lib/work/artifact-launcher.ts');
  for (const route of ['/admin/library?artifact=', '/admin/canvas?canvas=', '/admin/files?project=']) assert.ok(launcher.includes(route));
  const host = [read('frontend/src/components/work/LocalStudioWorkPage.tsx'), read('frontend/src/components/work/work-host.ts')].join('\n');
  const widgets = read('frontend/src/components/workbench/new-tab-widgets.tsx');
  const stage = read('frontend/src/components/workbench/artifacts.tsx');
  assert.ok(host.includes('openArtifact: openLibraryArtifact'));
  assert.ok(widgets.includes('openLibraryArtifact(a)'));
  assert.ok(stage.includes('onOpenArtifact={openLibraryArtifact}'));
  assert.ok(!stage.includes('openSideTab("browser"'));
});
test('attachment picker uses a native top-layer dialog, does not force the keyboard open, and uses a two-column phone grid', () => {
  const picker = read('frontend/src/components/workbench/composer-library-picker.tsx');
  const css = read('frontend/src/components/workbench/composer-library.css');
  assert.ok(picker.includes('dialog.showModal()'));
  assert.ok(picker.includes('<dialog ref={dialogRef}'));
  assert.ok(!picker.includes('<input autoFocus'));
  assert.ok(css.includes('grid-template-columns:repeat(2,minmax(0,1fr))'));
  assert.ok(css.includes('safe-area-inset-bottom'));
});
test('media focus hides the Library header and dock and has container-adaptive controls', () => {
  const css = read('frontend/src/components/media/library-layout.css');
  const media = read('frontend/src/components/media/media-library.css');
  const viewer = read('frontend/src/components/media/MediaViewer.tsx');
  assert.ok(css.includes('.agentsam-media-library.is-focused'));
  assert.ok(media.includes('@container (max-width: 900px)'));
  assert.ok(viewer.includes('useState(intent !== "details")'));
});
