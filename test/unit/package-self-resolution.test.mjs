import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// Local Studio Worker files import the SDK by package name from outside the
// root package, where Node self-referencing does not apply. The root install
// must therefore link the checkout into its own node_modules; without this
// devDependency, root-only CI jobs fail with
// "Cannot find package '@inneranimalmedia/agentsam-sdk'".
test('root install self-links the SDK for out-of-package Worker imports', () => {
  assert.equal(manifest.devDependencies['@inneranimalmedia/agentsam-sdk'], 'file:.');
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.deepEqual(lock.packages['node_modules/@inneranimalmedia/agentsam-sdk'], {
    resolved: '',
    link: true,
  });
});

test('memory subpaths the Worker imports are exported and resolve', async () => {
  for (const subpath of ['./memory/commit', './memory/retrieval', './providers']) {
    assert.ok(manifest.exports[subpath], `missing export ${subpath}`);
    const resolved = import.meta.resolve(`@inneranimalmedia/agentsam-sdk${subpath.slice(1)}`);
    assert.ok(fs.existsSync(fileURLToPath(resolved)), `${subpath} resolves to a real file`);
  }
  const commit = await import('@inneranimalmedia/agentsam-sdk/memory/commit');
  assert.equal(typeof commit.validateMemoryInput, 'function');
});
