#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const commands = [
  ['Vault key authority', 'npm', ['--prefix', 'packages/agentsam-vault', 'test']],
  ['canonical Merch package', 'npm', ['--prefix', 'packages/agentsam-merch', 'test']],
  ['Completeful provider contract', 'npm', ['run', 'build', '-w', '@inneranimalmedia/agentsam-provider-completeful']],
  ['Completeful provider tests', 'node', ['--test', 'packages/providers/completeful/test/openapi.test.mjs', 'packages/providers/completeful/test/provider.test.mjs']],
  ['CMS ownership tests', 'npm', ['--prefix', 'packages/agentsam-cms', 'test']],
  ['standalone RC package tests', 'npm', ['--prefix', 'packages/agentsam-rc', 'test']],
  ['Ecommerce package boundary tests', 'node', ['--test', 'apps/ecommerce-cms-agentsam/tests/package-boundaries.test.mjs']],
  ['wave boundary assertions', 'node', ['--test', 'test/ci/consolidation-wave.test.mjs']],
];

for (const [label, command, args] of commands) {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false, env: process.env });
  if (result.status !== 0) {
    console.error(`Consolidation wave failed: ${label}`);
    process.exit(result.status || 1);
  }
}
console.log('\nCONSOLIDATION_WAVE_01_PASS');
