import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const semver = require('semver');

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return { ok: result.status === 0, status: result.status, stdout: String(result.stdout || '').trim(), stderr: String(result.stderr || '').trim() };
}

function normalizePath(value) {
  return String(value || '').replaceAll('\\', '/').replace(/^\.\//, '');
}

function isWithinPackage(file, packagePath) {
  const candidate = normalizePath(file);
  const scope = normalizePath(packagePath);
  if (!scope || scope === '.') return true;
  return candidate === scope || candidate.startsWith(`${scope}/`);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function manifestChangedBeyondVersion(root, baseline, packagePath, currentManifest) {
  const relativeManifest = packagePath && packagePath !== '.'
    ? `${normalizePath(packagePath)}/package.json`
    : 'package.json';
  const previous = git(root, ['show', `${baseline}:${relativeManifest}`]);
  if (!previous.ok) return true;
  try {
    const before = JSON.parse(previous.stdout);
    const after = { ...currentManifest };
    delete before.version;
    delete after.version;
    return JSON.stringify(stableValue(before)) !== JSON.stringify(stableValue(after));
  } catch {
    return true;
  }
}

export function readGitReleaseSnapshot(root) {
  const head = git(root, ['rev-parse', 'HEAD']);
  if (!head.ok) return { available: false, head: null, dirtyPaths: [] };

  const status = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (status.status !== 0) return { available: false, head: head.stdout, dirtyPaths: [] };

  const records = String(status.stdout || '').split('\0').filter(Boolean);
  const dirtyPaths = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    dirtyPaths.push(normalizePath(record.slice(3)));
    if (/^[RC]/.test(record.slice(0, 2))) index += 1;
  }

  return { available: true, head: head.stdout, dirtyPaths: [...new Set(dirtyPaths)] };
}

export function inspectPackageSource({ root, packagePath, manifest, registry, snapshot }) {
  if (!registry?.checked) return { state: 'registry_unchecked', baseline: null, changedFiles: [], dirtyFiles: [] };

  const dirtyFiles = (snapshot?.dirtyPaths || []).filter((file) => isWithinPackage(file, packagePath));
  if (!registry.latest) {
    return { state: 'new_package', baseline: null, changedFiles: [], dirtyFiles };
  }

  // Compare an already-published manifest against that exact publication, never
  // against a newer dist-tag. The same-version latest response is a valid fallback.
  const exactPublished = registry.localPublished === true;
  const baselineVersion = exactPublished ? manifest.version : registry.latest;
  const baseline = exactPublished
    ? registry.exactGitHead || (registry.latest === manifest.version ? registry.latestGitHead : null) || null
    : registry.latestGitHead || null;
  if (!baseline) return { state: 'baseline_unknown', baseline: null, changedFiles: [], dirtyFiles };
  if (!snapshot?.available || !snapshot.head) {
    return { state: 'git_unavailable', baseline, changedFiles: [], dirtyFiles };
  }

  const ancestor = git(root, ['merge-base', '--is-ancestor', baseline, snapshot.head]);
  if (!ancestor.ok) {
    // A release branch may be squash-merged. A registry-attributed commit is
    // still a valid tree comparison if its exact package identity is verified.
    const manifestPath = packagePath && packagePath !== '.' ? `${normalizePath(packagePath)}/package.json` : 'package.json';
    const published = git(root, ['show', `${baseline}:${manifestPath}`]);
    try {
      const previous = JSON.parse(published.stdout);
      if (!published.ok || previous.name !== manifest.name || previous.version !== baselineVersion) {
        return { state: 'baseline_not_ancestor', baseline, changedFiles: [], dirtyFiles };
      }
    } catch {
      return { state: 'baseline_not_ancestor', baseline, changedFiles: [], dirtyFiles };
    }
  }

  const scope = packagePath && packagePath !== '.' ? packagePath : '.';
  const diff = git(root, ['diff', '--name-only', '--no-renames', `${baseline}..${snapshot.head}`, '--', scope]);
  if (!diff.ok) return { state: 'git_diff_unavailable', baseline, changedFiles: [], dirtyFiles };

  let changedFiles = diff.stdout ? diff.stdout.split('\n').map(normalizePath).filter(Boolean) : [];
  const manifestPath = packagePath && packagePath !== '.' ? `${normalizePath(packagePath)}/package.json` : 'package.json';
  if (changedFiles.includes(manifestPath) && !manifestChangedBeyondVersion(root, baseline, packagePath, manifest)) {
    changedFiles = changedFiles.filter((file) => file !== manifestPath);
  }

  return {
    state: changedFiles.length ? 'changed' : 'unchanged',
    baseline,
    changedFiles,
    dirtyFiles,
  };
}

export function classifyPackageRelease({ version, latest, localPublished, source, explicit = false }) {
  if (source?.dirtyFiles?.length) {
    return { state: 'blocked_dirty_worktree', candidate: false, reason: 'package has uncommitted, staged, or untracked files' };
  }
  if (!semver.valid(version)) {
    return { state: 'blocked_invalid_version', candidate: false, reason: `invalid package version: ${version || '<missing>'}` };
  }
  if (!source || source.state === 'registry_unchecked') {
    return { state: 'blocked_registry_unchecked', candidate: false, reason: 'npm registry state could not be verified' };
  }
  if (localPublished) {
    if (source.state === 'changed') {
      return { state: 'version_bump_required', candidate: false, reason: 'package source changed after the published version; bump this package version' };
    }
    if (['baseline_unknown', 'baseline_not_ancestor', 'git_unavailable', 'git_diff_unavailable'].includes(source.state)) {
      return { state: 'blocked_baseline_unknown', candidate: false, reason: 'exact package version is published, but its source baseline cannot be verified' };
    }
    return { state: 'published_current', candidate: false, reason: 'this exact package version is published and its source is unchanged' };
  }
  if (latest && (!semver.valid(latest) || !semver.gt(version, latest))) {
    return { state: 'local_version_not_newer', candidate: false, reason: `local ${version} is not newer than registry ${latest}` };
  }
  if (!latest) {
    return { state: 'new_package_candidate', candidate: true, reason: 'new public package has no published version' };
  }
  if (explicit) {
    return { state: 'explicit_candidate', candidate: true, reason: 'package was explicitly selected for release' };
  }
  if (source.state === 'changed') {
    return { state: 'changed_candidate', candidate: true, reason: 'package source changed since its latest npm publication' };
  }
  if (source.state === 'baseline_unknown' || source.state === 'baseline_not_ancestor' || source.state === 'git_unavailable' || source.state === 'git_diff_unavailable') {
    return { state: 'blocked_baseline_unknown', candidate: false, reason: 'cannot prove package changes from the latest npm publication; explicitly select it to release' };
  }
  return { state: 'version_bumped_without_source_changes', candidate: false, reason: 'version changed but package source did not; likely an unrelated release-train bump' };
}

export function orderPackageReleaseCandidates(candidates) {
  const byName = new Map(candidates.map((item) => [item.name, item]));
  const indegree = new Map(candidates.map((item) => [item.name, 0]));
  const dependents = new Map(candidates.map((item) => [item.name, []]));

  for (const item of candidates) {
    for (const [dependency, details] of Object.entries(item.internal_dependencies || {})) {
      const selectedDependency = byName.get(dependency);
      if (!selectedDependency) continue;
      const range = details?.version || '*';
      if (!semver.validRange(range) || !semver.satisfies(selectedDependency.version, range)) continue;
      indegree.set(item.name, indegree.get(item.name) + 1);
      dependents.get(dependency).push(item.name);
    }
  }

  const ready = candidates.filter((item) => indegree.get(item.name) === 0).sort((a, b) => a.name.localeCompare(b.name));
  const ordered = [];
  while (ready.length) {
    const current = ready.shift();
    ordered.push(current);
    for (const child of dependents.get(current.name) || []) {
      indegree.set(child, indegree.get(child) - 1);
      if (indegree.get(child) === 0) {
        ready.push(byName.get(child));
        ready.sort((a, b) => a.name.localeCompare(b.name));
      }
    }
  }

  const orderedNames = new Set(ordered.map((item) => item.name));
  return { ordered, cycle: candidates.filter((item) => !orderedNames.has(item.name)).map((item) => item.name) };
}
