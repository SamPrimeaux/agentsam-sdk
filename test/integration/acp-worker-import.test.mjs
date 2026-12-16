import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The Cloudflare Worker bundle evaluates every module statically reachable
 * from the ACP barrel (apps/local-studio/backend/worker/acp-execution-host.js
 * imports `@inneranimalmedia/agentsam-sdk/acp`). Any static import of a
 * Node-local implementation module anywhere in that graph crashes worker
 * startup with `TypeError: The "path" argument must be of type string...
 * Received undefined` at `fileURLToPath(import.meta.url)`, which then also
 * hides the worker's named entrypoints (e.g. CanvasWorkflow).
 *
 * Local SQLite / CLI auth modules may only be reached through lazy dynamic
 * `import()` inside the local-client code paths, never through static
 * `import`/`export ... from` statements.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT_PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// node:crypto is the only Node builtin the worker-safe modules use
// (randomUUID for run/queue ids); workerd provides it via nodejs_compat.
const ALLOW_BUILTINS = new Set(['node:crypto']);
// CLI / local-machine implementation modules: never statically reachable
// from the worker bundle. src/lib/core-client.js itself is allowed: it is
// worker-safe as long as its own static imports stay within the allowlist.
const DENY_PREFIXES = ['src/local/'];
const DENY_FILES = new Set([
  'src/lib/auth.js',
  'src/lib/app-authority.js',
  'src/lib/account-session.js',
  'src/lib/open-url.js',
  'src/lib/cli-preferences.js',
  'src/lib/project-config.js',
]);

function readPkg(pkgDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

function resolveFile(candidate) {
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  for (const ext of ['.js', '.mjs', '.json']) {
    if (fs.existsSync(candidate + ext) && fs.statSync(candidate + ext).isFile()) return candidate + ext;
  }
  for (const base of ['index.js', 'index.mjs']) {
    const joined = path.join(candidate, base);
    if (fs.existsSync(joined)) return joined;
  }
  return null;
}

function resolveSelfSubpath(spec) {
  const key = './' + spec.slice('@inneranimalmedia/agentsam-sdk/'.length);
  const target = ROOT_PKG.exports?.[key];
  if (typeof target === 'string') return resolveFile(path.join(ROOT, target));
  return null;
}

function resolveScopedSubpath(spec) {
  const withoutScope = spec.slice('@inneranimalmedia/'.length);
  const slash = withoutScope.indexOf('/');
  if (slash === -1) return null;
  const pkgDir = path.join(ROOT, 'packages', withoutScope.slice(0, slash));
  const key = './' + withoutScope.slice(slash + 1);
  const target = readPkg(pkgDir).exports?.[key];
  if (typeof target === 'string') return resolveFile(path.join(pkgDir, target));
  return resolveFile(path.join(pkgDir, withoutScope.slice(slash + 1)));
}

function staticSpecs(source) {
  const specs = new Set();
  for (const re of [/\bfrom\s+['"]([^'"]+)['"]/g, /^\s*import\s*['"]([^'"]+)['"]/gm]) {
    for (const match of source.matchAll(re)) specs.add(match[1]);
  }
  return specs;
}

function walkStaticGraph(entry) {
  const seen = new Map(); // file -> specs
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    const specs = staticSpecs(source);
    seen.set(file, specs);
    if (seen.size > 1000) throw new Error('acp static graph exceeds 1000 files');
    for (const spec of specs) {
      let next = null;
      if (spec.startsWith('.')) {
        next = resolveFile(path.resolve(path.dirname(file), spec));
      } else if (spec.startsWith('@inneranimalmedia/agentsam-sdk/')) {
        next = resolveSelfSubpath(spec);
      } else if (spec.startsWith('@inneranimalmedia/')) {
        next = resolveScopedSubpath(spec);
      }
      if (next && !seen.has(next)) queue.push(next);
    }
  }
  return seen;
}

test('ACP barrel static graph stays free of Node-local implementation modules', () => {
  const entry = path.join(ROOT, 'src/acp/index.js');
  const graph = walkStaticGraph(entry);
  assert.ok(graph.size > 5, 'expected to traverse the ACP module graph, visited ' + graph.size);
  const violations = [];
  for (const [file, specs] of graph) {
    const rel = path.relative(ROOT, file).replaceAll(path.sep, '/');
    for (const spec of specs) {
      if (spec.startsWith('node:') && !ALLOW_BUILTINS.has(spec)) {
        violations.push(`${rel} statically imports denied builtin ${spec}`);
        continue;
      }
      let target = null;
      if (spec.startsWith('.')) target = resolveFile(path.resolve(path.dirname(file), spec));
      else if (spec.startsWith('@inneranimalmedia/agentsam-sdk/')) target = resolveSelfSubpath(spec);
      else if (spec.startsWith('@inneranimalmedia/')) target = resolveScopedSubpath(spec);
      if (!target) continue;
      const targetRel = path.relative(ROOT, target).replaceAll(path.sep, '/');
      if (DENY_FILES.has(targetRel) || DENY_PREFIXES.some((prefix) => targetRel.startsWith(prefix))) {
        violations.push(`${rel} statically imports Node-local module ${targetRel}`);
      }
    }
  }
  assert.deepEqual(violations, [], 'worker bundle must not statically evaluate Node-local modules');
});
