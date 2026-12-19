import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SDK_NAME = '@inneranimalmedia/agentsam-sdk';
const CONTRACTS_NAME = '@inneranimalmedia/agentsam-contracts';
// Root-level Studio scripts also consume the public SDK, not monorepo deep imports.
const CONSUMERS = ['.', 'backend', 'frontend', 'shared/agentsam'];

function lstatOrNull(target) {
  try { return fs.lstatSync(target); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function linkLocalPackage({ localStudioRoot, consumer, packageName, packageRoot }) {
  const scopeDir = path.join(localStudioRoot, consumer, 'node_modules', '@inneranimalmedia');
  const target = path.join(scopeDir, packageName.split('/').at(-1));
  fs.mkdirSync(scopeDir, { recursive: true });

  const stat = lstatOrNull(target);
  if (stat?.isSymbolicLink()) {
    const current = path.resolve(path.dirname(target), fs.readlinkSync(target));
    if (current === path.resolve(packageRoot)) return { consumer, packageName, status: 'already-linked' };
    fs.unlinkSync(target);
  } else if (stat) {
    if (!stat.isDirectory()) throw new Error(`Refusing to replace non-directory package target: ${target}`);
    const installedManifestPath = path.join(target, 'package.json');
    if (!fs.existsSync(installedManifestPath)) throw new Error(`Refusing to replace unrecognized package at ${target}`);
    const installedManifest = JSON.parse(fs.readFileSync(installedManifestPath, 'utf8'));
    if (installedManifest.name !== packageName) {
      throw new Error(`Refusing to replace ${installedManifest.name ?? 'unknown package'} at ${target}`);
    }
    fs.rmSync(target, { recursive: true, force: true });
  }

  const linkTarget = process.platform === 'win32' ? path.resolve(packageRoot) : path.relative(scopeDir, path.resolve(packageRoot));
  fs.symlinkSync(linkTarget, target, process.platform === 'win32' ? 'junction' : 'dir');
  return { consumer, packageName, status: 'linked' };
}

export function linkLocalSdk({ repoRoot, localStudioRoot }) {
  const sdkRoot = path.resolve(repoRoot);
  const sdkManifest = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'package.json'), 'utf8'));
  if (sdkManifest.name !== SDK_NAME) {
    throw new Error(`Expected ${SDK_NAME} at ${sdkRoot}; found ${sdkManifest.name ?? 'unnamed package'}`);
  }

  const contractsRoot = path.join(sdkRoot, 'packages', 'agentsam-contracts');
  const contractsManifest = JSON.parse(fs.readFileSync(path.join(contractsRoot, 'package.json'), 'utf8'));
  if (contractsManifest.name !== CONTRACTS_NAME) {
    throw new Error(`Expected ${CONTRACTS_NAME} at ${contractsRoot}; found ${contractsManifest.name ?? 'unnamed package'}`);
  }

  const results = CONSUMERS.map((consumer) => linkLocalPackage({
    localStudioRoot,
    consumer,
    packageName: SDK_NAME,
    packageRoot: sdkRoot,
  }));

  // The published SDK pinned by Local Studio may carry an older transitive
  // contracts copy under backend/node_modules. Worker imports resolve from
  // that directory before the Local Studio workspace root, so link the
  // backend's declared local contracts dependency explicitly as well.
  results.push(linkLocalPackage({
    localStudioRoot,
    consumer: 'backend',
    packageName: CONTRACTS_NAME,
    packageRoot: contractsRoot,
  }));

  return results;
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const localStudioRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(localStudioRoot, '../..');
const results = linkLocalSdk({ repoRoot, localStudioRoot });
for (const result of results) console.log(`${result.status}: ${result.consumer} -> ${result.packageName}`);
