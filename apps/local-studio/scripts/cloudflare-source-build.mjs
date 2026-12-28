#!/usr/bin/env node
/**
 * Reproducible source-checkout build shared by Workers Builds and release CI.
 * CI always clean-installs; local source builds reuse verified lockfile trees.
 * Registry-consumer publication checks remain a separate release gate.
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanInstallEnvironment, ensureNpmDependencies, isCleanInstallRequested } from './npm-dependencies.mjs';

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(studio, '../..');
const ecommerce = path.join(repo, 'apps/ecommerce-cms-agentsam');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const forceClean = process.argv.includes('--clean') || isCleanInstallRequested(process.env);
function timed(label, operation) {
  const started=performance.now();
  let ok=false;
  try { const result=operation(); ok=true; return result; }
  finally { console.log('[source-build timing] '+JSON.stringify({step:label,ok,duration_ms:Math.round(performance.now()-started)})); }
}
// Workers Builds sets WORKERS_CI. main requires the `verify` check, which already ran
// the backend tests and Worker smoke, so the deploy build does not repeat them.
const buildScript = process.env.WORKERS_CI ? 'cf:build:deploy' : 'cf:build';
const steps = [
  ['Install root dependencies', npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], repo],
  ['Install Ecommerce dependencies', npm, ['run', 'install:studio'], ecommerce],
  ['Verify Ecommerce installer', process.execPath, ['--test', 'apps/ecommerce-cms-agentsam/tests/install-studio-deps.test.mjs'], repo],
  ['Install Studio dependencies', npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], studio],
  ['Build and verify complete hosted application', npm, ['run', buildScript], studio],
];

if (process.argv.includes('--plan')) {
  console.log(JSON.stringify({ installMode: forceClean ? 'clean' : 'reuse-verified', steps: steps.map(([name, command, args, cwd]) => ({
    name, command: command === process.execPath ? 'node' : command, args, cwd: path.relative(repo, cwd) || '.',
  })) }, null, 2));
} else {
  for (const cwd of [repo, studio, ecommerce, path.join(ecommerce, 'frontend')]) {
    if (!existsSync(path.join(cwd, 'package-lock.json'))) throw new Error('Required lockfile missing: ' + path.relative(repo, cwd));
  }
  console.log(`[source-build] dependency mode: ${forceClean ? 'clean CI install' : 'reuse verified local installs'}`);
  const buildStarted=performance.now();
  console.log('[source-build] Install root dependencies');
  timed('root dependencies',()=>ensureNpmDependencies({
    cwd: repo,
    lockfile: 'package-lock.json',
    requiredPaths: ['node_modules/.package-lock.json'],
    installCommand: [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
    forceClean,
    label: 'SDK root',
  }));

  console.log('[source-build] Install Ecommerce dependencies');
  const nestedEnvironment = cleanInstallEnvironment({
    ...process.env,
    ...(forceClean ? { AGENTSAM_CLEAN_INSTALL: '1', AGENTSAM_INSTALL_RUN_ID: randomUUID() } : {}),
  });
  timed('Ecommerce dependencies',()=>execFileSync(npm, ['run', 'install:studio'], { cwd: ecommerce, stdio: 'inherit', env: nestedEnvironment }));

  console.log('[source-build] Verify Ecommerce installer');
  timed('Ecommerce installer tests',()=>execFileSync(process.execPath, ['--test', 'apps/ecommerce-cms-agentsam/tests/install-studio-deps.test.mjs'], {
    cwd: repo, stdio: 'inherit', env: nestedEnvironment,
  }));

  console.log('[source-build] Install Studio dependencies');
  timed('Studio dependencies',()=>ensureNpmDependencies({
    cwd: studio,
    lockfile: 'package-lock.json',
    requiredPaths: ['node_modules/.package-lock.json'],
    installCommand: [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
    forceClean,
    label: 'Local Studio',
  }));

  console.log('[source-build] Build and verify complete hosted application');
  timed('hosted application build and verification',()=>execFileSync(npm, ['run', buildScript], { cwd: studio, stdio: 'inherit', env: nestedEnvironment }));
  console.log('[source-build timing] '+JSON.stringify({step:'total',ok:true,duration_ms:Math.round(performance.now()-buildStarted)}));
}
