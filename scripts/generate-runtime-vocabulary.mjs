import { readFileSync, writeFileSync } from 'node:fs';
import { transform } from 'esbuild';

// Standalone source-entrypoint consumers (including packaged runtime and Vault)
// retain their JS imports; TypeScript is the only handwritten policy source.
const mirrors = [
  ['packages/agentsam-contracts/src/runtime-vocabulary.ts', 'packages/runtime-protocol/src/vocabulary.generated.js'],
  ['packages/agentsam-vault/src/runtime/scope-policy.ts', 'packages/agentsam-vault/src/runtime/scope-policy.generated.js'],
];
for (const [sourcePath, targetPath] of mirrors) {
  const source = new URL('../' + sourcePath, import.meta.url);
  const target = new URL('../' + targetPath, import.meta.url);
  const result = await transform(readFileSync(source, 'utf8'), { loader: 'ts', format: 'esm', target: 'es2022' });
  const expected = '// Generated from ' + sourcePath + '. Do not edit.\n' + result.code;
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== expected) throw new Error('Stale generated mirror: ' + targetPath);
  } else writeFileSync(target, expected);
}
