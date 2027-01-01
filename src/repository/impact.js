/** Shared, diagnostic repository impact calculation. Never authorizes CI skips. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const sorted = values => [...new Set(values)].sort();
const GIT_MAX_BYTES = 32 * 1024 * 1024;
const MAX_CHANGED = 20_000;
function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BYTES, timeout: 30_000 });
  if (result.status !== 0) throw new Error(`ci_git_failed:${args[0]}`);
  return result.stdout;
}

export function readChangeSet(root, range) {
  if (!range.base) return { paths: [], known: false, reason: range.reason };
  try {
    // A non-ancestor range can omit changes previously tested against another
    // base. Do not use it as proof of narrow impact (e.g. force-push/merge race).
    git(root, ['merge-base', '--is-ancestor', range.base, range.head]);
    const entries = git(root, ['diff', '--name-only', '-z', '--no-renames', range.base, range.head, '--']).split('\0').filter(Boolean);
    if (entries.length > MAX_CHANGED) return { paths: [], known: false, reason: 'change-set-over-limit' };
    return { paths: sorted(entries), known: true, reason: range.reason };
  } catch {
    return { paths: [], known: false, reason: 'unavailable-or-non-ancestor-diff' };
  }
}

const groups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const packagePath = (file) => path.posix.dirname(file);
const isFirstPartyManifest = (file) => file === 'package.json' || /^(packages|apps|examples)\/.+\/package\.json$/.test(file);
const excluded = (file) => /(^|\/)(node_modules|\.git|dist|build|coverage|target|vendor|fixtures|test|tests)(\/|$)/.test(file);

/** Read only tracked manifests at the exact commit, not generated/ignored files.
 * Name collisions or unreadable manifests produce broad shadow impact. */
export function readPackageGraph(root, head) {
  if (!/^[0-9a-f]{40,64}$/.test(head)) throw new Error('ci_invalid_head_sha');
  const entries = git(root, ['ls-tree', '-r', '-z', head, '--', 'package.json', 'packages', 'apps', 'examples']).split('\0').filter(Boolean);
  const manifests = new Map();
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const file = entry.slice(tab + 1);
    if (isFirstPartyManifest(file) && !excluded(file)) {
      const [mode, type, oid] = entry.slice(0, tab).split(' ');
      manifests.set(file, { mode, type, oid });
    }
  }
  const nodes = [];
  for (const file of sorted(manifests.keys())) {
    // Read the immutable Git blob, never a dirty worktree or a symlink target.
    try {
      const {mode, type, oid} = manifests.get(file);
      if (type !== 'blob' || !['100644', '100755'].includes(mode)) throw Error('not_regular_blob');
      const m = JSON.parse(git(root, ['cat-file', 'blob', oid]));
      if (typeof m.name !== 'string' || !m.name) continue;
      nodes.push({ name: m.name, dir: packagePath(file), deps: sorted(groups.flatMap((key) => Object.keys(m[key] || {}))) });
    } catch {
      return { nodes, known: false, reason: `unreadable-manifest:${file}` };
    }
  }
  if (!nodes.some((n) => n.dir === '.')) return { nodes, known: false, reason: 'missing-root-manifest' };
  return { nodes, known: true, reason: 'tracked-npm-manifests-only' };
}

export function calculateImpact(changes, graph) {
  const all = sorted(graph.nodes.map((n) => n.name));
  const broad = (reason) => ({ mode: 'broad', reason, packages: all });
  if (!changes.known) return broad(changes.reason);
  if (!graph.known) return broad(graph.reason);
  const names = new Map();
  for (const node of graph.nodes) {
    if (names.has(node.name)) return broad(`duplicate-package-name:${node.name}`);
    names.set(node.name, node);
  }
  const dirs = [...graph.nodes].filter((n) => n.dir !== '.').sort((a, b) => b.dir.length - a.dir.length || a.dir.localeCompare(b.dir));
  const affected = new Set();
  for (const file of changes.paths) {
    // Lockfiles, manifest topology, native build definitions and shared files
    // can invalidate undeclared consumers. Broaden rather than guess.
    if (/(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|Package\.swift|Package\.resolved)$/.test(file)) return broad(`dependency-or-toolchain-change:${file}`);
    const owner = dirs.find((n) => file.startsWith(`${n.dir}/`));
    if (!owner) return broad(`unmapped-or-shared-path:${file}`);
    affected.add(owner.name);
  }
  if (affected.size) affected.add(graph.nodes.find((n) => n.dir === '.').name);
  // Reverse closure includes transitive consumers, optional, peer and dev edges.
  // This npm graph is purposely shadow-only: native/dynamic/import edges still
  // need completeness evidence before any existing job may be suppressed.
  let changed;
  do {
    changed = false;
    for (const n of graph.nodes) {
      if (!affected.has(n.name) && n.deps.some((dep) => affected.has(dep))) {
        affected.add(n.name);
        changed = true;
      }
    }
  } while (changed);
  return { mode: 'shadow', reason: 'npm-reverse-dependency-closure-not-a-skip-authority', packages: sorted(affected) };
}

