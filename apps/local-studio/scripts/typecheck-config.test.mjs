import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('Local Studio aggregate TypeScript config inherits the frontend module contract', () => {
  const aggregate = readJson('../tsconfig.json');
  const frontend = readJson('../frontend/tsconfig.json');

  assert.equal(aggregate.extends, './frontend/tsconfig.json');
  assert.deepEqual(aggregate.include, [
    'frontend/src',
    'backend/server',
    'shared/agentsam/src',
  ]);
  assert.deepEqual(aggregate.exclude, [
    'frontend/src/routes/_app',
    'frontend/src/routes/_app.tsx',
  ]);

  // Keep module aliases and resolution settings in the frontend config's single
  // source of truth instead of maintaining a divergent root copy.
  assert.equal(aggregate.compilerOptions.paths, undefined);
  assert.equal(frontend.compilerOptions.checkJs, true);
  assert.ok(frontend.compilerOptions.paths['@inneranimalmedia/agentsam-design-canvas/react']);
  assert.ok(frontend.compilerOptions.paths['@agentsam/icon-registry']);
});

test('Local Studio canonical typecheck runs each workspace with its own config', () => {
  const app = readJson('../package.json');
  assert.equal(app.scripts.typecheck, 'npm run typecheck --workspaces --if-present');

  for (const workspace of ['frontend', 'backend', 'shared/agentsam']) {
    const pkg = readJson('../' + workspace + '/package.json');
    assert.equal(pkg.scripts.typecheck, 'tsc --noEmit -p tsconfig.json', workspace);
  }
});
