#!/usr/bin/env node
// Keep npm publish fast: full verification is an explicit release/CI step.
// The release publisher independently checks package inventory, dependency graph,
// version alignment and dependency pins before publishing.
import { spawnSync } from 'node:child_process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const nativeGate = spawnSync(process.execPath, [new URL('./sam-machine/build-native-runtime.mjs', import.meta.url).pathname, '--verify'], { stdio: 'inherit' });
if (nativeGate.status !== 0) process.exit(nativeGate.status ?? 1);
const dependencyGate = spawnSync(process.execPath, [new URL('./check-internal-dependency-availability.mjs', import.meta.url).pathname, process.cwd()], { stdio: 'inherit', env: process.env });
if (dependencyGate.status !== 0) process.exit(dependencyGate.status ?? 1);
for (const script of ['release:train:check']) {
  const result = spawnSync(npm, ['run', script], { stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
