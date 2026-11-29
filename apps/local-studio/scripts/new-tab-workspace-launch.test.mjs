import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sourceUrl = new URL('../frontend/src/components/workbench/new-tab-widgets.tsx', import.meta.url);

test('New Tab Design opens the Creative Workspace gallery without silently creating a blank document or chat', async () => {
  const source = await readFile(sourceUrl, 'utf8');
  const start = source.indexOf("if(key==='design-entry')");
  assert.notEqual(start, -1, 'Design entry should have its own launcher behavior');
  const end = source.indexOf("if(key==='slides-entry'", start);
  assert.notEqual(end, -1, 'Slides creation should remain a separate action');
  const designLaunch = source.slice(start, end);
  assert.match(designLaunch, /navigateApp\('\/admin\/canvas\?workspace=creative'\)/);
  assert.match(designLaunch, /setSideOpen\(false\)/);
  assert.doesNotMatch(designLaunch, /openSideTab/);
  assert.doesNotMatch(designLaunch, /startArtifactCreation|startChat/);
});

test('New Tab opens saved assets through the shared Library workspace router', async () => {
  const source = await readFile(sourceUrl, 'utf8');
  const launcher = await readFile(new URL('../frontend/src/lib/work/artifact-launcher.ts', import.meta.url), 'utf8');
  assert.match(source, /openLibraryArtifact\(a\)/);
  assert.match(launcher, /navigateApp\("\/admin\/library\?artifact=" \+ encodeURIComponent\(artifact.id\)\)/);
});
