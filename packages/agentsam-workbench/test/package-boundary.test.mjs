import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

// Internal dependencies use caret ranges tracking each sibling package's own
// published version (independent versioning), not this package's version:
// contracts moved to 2.6.20 while workbench/loading-scene stayed on 2.6.19.
test('workbench depends on contracts, not product apps', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  for (const sibling of ['agentsam-contracts', 'agentsam-loading-scene']) {
    const siblingPkg = JSON.parse(
      await readFile(new URL(`../../${sibling}/package.json`, import.meta.url), 'utf8'),
    );
    assert.equal(
      pkg.dependencies[siblingPkg.name],
      `^${siblingPkg.version}`,
      `${siblingPkg.name} range must track the sibling package version it is built against`,
    );
    assert.doesNotMatch(pkg.dependencies[siblingPkg.name], /^(?:file:|link:|workspace:)/);
  }
  assert.ok(!JSON.stringify(pkg).includes('apps/local-studio'));
  assert.ok(!JSON.stringify(pkg).includes('apps/cad-creator'));
});
