// Assemble an independently publishable package from the canonical SDK source.
// Generated release contents are not a second implementation or a dependency on the SDK npm package.
//
// The JavaScript file set is the static import closure of the CLI entrypoints,
// computed at pack time, so a new import in canonical source can never ship a
// package that fails with ERR_MODULE_NOT_FOUND. Non-JavaScript assets (the Go
// runtime source that builds agentsamd) are copied as tracked directories.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const pkg = fileURLToPath(new URL('../', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const dist = join(pkg, 'dist');
const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
const declared = new Set(Object.keys(manifest.dependencies || {}));

const entries = ['src/commands/remote.js', 'src/lib/open-url.js', 'src/remote-control/remote-boot.js'];
const assetDirectories = ['apps/agentsam-go-worker/runtime'];
const importPattern = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

// Workspace packages are vendored as source: one copy, resolved relatively.
const workspacePackages = new Map();
for (const dir of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const file = join(root, 'packages', dir.name, 'package.json');
  if (!existsSync(file)) continue;
  const meta = JSON.parse(readFileSync(file, 'utf8'));
  const exported = typeof meta.exports === 'string' ? meta.exports : meta.exports?.['.']?.import || meta.exports?.['.']?.default || meta.main;
  if (meta.name && exported) workspacePackages.set(meta.name, normalize(join('packages', dir.name, exported)));
}

const files = new Set();
const rewrites = new Map();
const undeclared = new Map();
function resolveRelative(from, spec) {
  let target = normalize(join(dirname(from), spec));
  if (!extname(target)) target += existsSync(join(root, target + '.js')) ? '.js' : '/index.js';
  return target;
}
function walk(rel) {
  if (files.has(rel)) return;
  if (!existsSync(join(root, rel))) throw new Error(`agentsam-rc closure: ${rel} is imported but does not exist`);
  files.add(rel);
  if (!/\.(m?js)$/.test(rel)) return;
  const source = readFileSync(join(root, rel), 'utf8');
  for (const match of source.matchAll(importPattern)) {
    const spec = match[1] || match[2] || match[3];
    if (spec.startsWith('.')) walk(resolveRelative(rel, spec));
    else if (spec.startsWith('node:')) continue;
    else if (workspacePackages.has(spec) && !declared.has(spec)) {
      const target = workspacePackages.get(spec);
      let replacement = relative(dirname(rel), target).split(sep).join('/');
      if (!replacement.startsWith('.')) replacement = './' + replacement;
      if (!rewrites.has(rel)) rewrites.set(rel, new Map());
      rewrites.get(rel).set(spec, replacement);
      walk(target);
    } else {
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (!declared.has(name)) undeclared.set(name, rel);
    }
  }
}
entries.forEach(walk);
walk('packages/identity/src/contracts/auth-config.js');
if (undeclared.size) {
  throw new Error(`agentsam-rc closure: undeclared dependencies ${[...undeclared].map(([name, from]) => `${name} (from ${from})`).join(', ')}`);
}

const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z', '--', ...assetDirectories], { encoding: 'utf8' }).split('\0').filter(Boolean);
rmSync(dist, { recursive: true, force: true });
for (const rel of new Set([...files, ...tracked])) {
  const to = join(dist, rel);
  mkdirSync(dirname(to), { recursive: true });
  const replacements = rewrites.get(rel);
  if (!replacements) { cpSync(join(root, rel), to, { dereference: false }); continue; }
  let source = readFileSync(join(root, rel), 'utf8');
  for (const [spec, replacement] of replacements) source = source.split(`'${spec}'`).join(`'${replacement}'`).split(`"${spec}"`).join(`"${replacement}"`);
  writeFileSync(to, source);
}
const app = JSON.parse(readFileSync(join(root, 'apps/local-studio/agentsam.app.json'), 'utf8'));
const appPath = join(dist, 'apps/local-studio/agentsam.app.json');
mkdirSync(dirname(appPath), { recursive: true });
writeFileSync(appPath, JSON.stringify({ id: app.id, hosts: app.hosts }) + '\n');
writeFileSync(join(dist, 'package.json'), JSON.stringify({ type: 'module', private: true, name: manifest.name, version: manifest.version }) + '\n');
console.log(`Assembled ${files.size} canonical source files (+${tracked.length} runtime assets) for AgentSam RC`);
