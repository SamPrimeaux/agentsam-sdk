import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const frontend = path.resolve(import.meta.dirname, '../frontend');
const source = (relative) => readFileSync(path.join(frontend, relative), 'utf8');

test('obsolete Ship UI cannot be opened from navigation, palette, or side-stage actions', () => {
  assert.doesNotMatch(source('src/components/shell/nav-rail.tsx'), /itemId="ship"|to: "\/ship"/);
  assert.doesNotMatch(source('src/components/workbench/command-palette.tsx'), /to: "\/ship"/);
  assert.doesNotMatch(source('agentsam/side-stage-actions.ts'), /id: 'ship'/);
  assert.doesNotMatch(source('src/components/workbench/side-stage.tsx'), /<DeployStage|from .*workbench\/deploy/);
});

test('the retired /ship route has no route files or references', () => {
  for (const file of ['src/routes/_app/ship.tsx', 'src/routes/(apps)/ship.tsx', 'src/routes/(apps)/admin/ship.tsx']) {
    assert.equal(existsSync(path.join(frontend, file)), false, `${file} must stay deleted`);
  }
  assert.doesNotMatch(source('src/lib/work/terminal-runtime.ts'), /navigateApp\("\/ship"\)/);
  assert.match(source('src/lib/work/store.ts'), /filter\(\(t\) => t\.kind !== "deploy"\)/);
});
