import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workerRoot = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(workerRoot, '../../../..');

function sourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (['node_modules', '.output', 'dist'].includes(entry.name)) continue;
      files.push(...sourceFiles(path.join(directory, entry.name)));
    } else if (/\.(?:cjs|js|mjs|ts|tsx)$/.test(entry.name)) {
      files.push(path.join(directory, entry.name));
    }
  }
  return files;
}

test('hosted Worker imports ACP leaf modules, never the Node-only client barrel', () => {
  const packageJson = JSON.parse(readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
  const requiredExports = {
    './acp/dependencies': './src/acp/dependencies.js',
    './acp/queue-executor': './src/acp/queue-executor.js',
    './acp/runtime-selection': './src/acp/runtime-selection.js',
    './acp/runtime-candidates': './src/acp/runtime-candidates.js',
  };

  for (const [specifier, target] of Object.entries(requiredExports)) {
    assert.equal(packageJson.exports?.[specifier], target, `missing public SDK export: ${specifier}`);
  }

  const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;
  const violations = [];

  for (const file of sourceFiles(workerRoot)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(importPattern)) {
      if (match[1] === '@inneranimalmedia/agentsam-sdk/acp') {
        violations.push(path.relative(workerRoot, file));
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    'Hosted Worker code must not import @inneranimalmedia/agentsam-sdk/acp: that barrel includes the Node-only local SQLite client.',
  );
});
