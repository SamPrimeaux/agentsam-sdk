import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { posix } from 'node:path';
import { assertArtifactBoundary } from './lib/artifact-boundary.mjs';
import { firstPack } from './lib/npm-pack-json.mjs';
import { SDK_NATIVE_DIR, assertSdkNativePackFiles } from '../src/commands/native-runtime-distribution.js';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const result = spawnSync(
  npm,
  ['pack', '--dry-run', '--json'],
  {
    cwd: process.cwd(),
    encoding: 'utf8',
  },
);

if (result.status !== 0) {
  process.stderr.write(result.stderr || result.stdout);
  process.exit(result.status || 1);
}

const payload = JSON.parse(result.stdout);
const pack = firstPack(payload);
if (existsSync(SDK_NATIVE_DIR)) assertSdkNativePackFiles(pack.files);

const nestedNodeModules = (pack.files || [])
  .map((entry) => entry.path)
  .filter((path) => path.split('/').includes('node_modules'));

if (nestedNodeModules.length) {
  console.error('pack-check failed: nested node_modules would be published');
  for (const path of nestedNodeModules.slice(0, 40)) {
    console.error(`- ${path}`);
  }
  process.exit(1);
}

const forbiddenPackedPath = [
  /(^|\/)\.native-build(\/|$)/,
  /(^|\/)__pycache__(\/|$)/,
  /\.pyc$/,
  /\.bak(-[^/]*)?$/,
  /(^|\/)a\.out$/,
  /(^|\/)\.agentsam\/(machine|data|cache|merkle)(\/|$)/,
];
const junkPaths = (pack.files || [])
  .map((entry) => entry.path)
  .filter((path) => forbiddenPackedPath.some((pattern) => pattern.test(path)));
if (junkPaths.length) {
  console.error('pack-check failed: build output, caches or backups would be published');
  for (const path of junkPaths.slice(0, 40)) console.error(`- ${path}`);
  process.exit(1);
}

const packedPaths = new Set((pack.files || []).map((entry) => entry.path));
const requiredPortableRuntimeFiles = [
  'native/agentsam-machine/Cargo.toml',
  'native/agentsam-machine/cli/src/main.rs',
  'native/agentsam-machine/core/src/frontend.rs',
  'protocol/registry/universal-catalog.v1.json',
  'contracts/source-types.v1.json',
  'contracts/source-types.v2.json',
  'contracts/source-types.v2.schema.json',
  'packages/agentsam-cms/package.json',
  'packages/agentsam-cms/src/index.js',
  'packages/agentsam-cms/src/node.js',
  'packages/agentsam-cms/src/machine.js',
  'packages/agentsam-ide/src/lsp/host.mjs',
  'packages/agentsam-ide/src/lsp/host.d.mts',
];
const missingPortableRuntimeFiles = requiredPortableRuntimeFiles.filter((path) => !packedPaths.has(path));
if (missingPortableRuntimeFiles.length) {
  console.error('pack-check failed: portable AgentSam runtime archive would be incomplete');
  for (const path of missingPortableRuntimeFiles) console.error(`- ${path}`);
  process.exit(1);
}

// Every relative import a published module makes must be published too. A
// checkout resolves them, so only the packed file list can show the gap. A
// target that is not a file in the checkout is scaffold template text.
const unpackedImports = [];
for (const file of packedPaths) {
  if (!/^(src|packages)\/.*\.m?js$/.test(file) || /(^|\/)tests?\//.test(file)) continue;
  const source = readFileSync(file, 'utf8');
  for (const [, specifier] of source.matchAll(/^(?:import|export)\b[^'";]*?(?:\bfrom\s*)?['"](\.{1,2}\/[^'"]+)['"]/gm)) {
    const target = posix.join(posix.dirname(file), specifier);
    if (!packedPaths.has(target) && statSync(target, { throwIfNoEntry: false })?.isFile()) unpackedImports.push(`${file} -> ${target}`);
  }
}
if (unpackedImports.length) {
  console.error('pack-check failed: published modules import files that are not published');
  for (const row of unpackedImports.slice(0, 40)) console.error(`- ${row}`);
  process.exit(1);
}

assertArtifactBoundary(process.cwd(), { surface: "distribution", files: (pack.files || []).map((entry) => entry.path) });

console.log(
  `pack-check OK ${pack.name}@${pack.version} · ${pack.files.length} files · no nested node_modules · no build junk`
);
