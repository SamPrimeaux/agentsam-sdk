import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function ldflags(commit, source, builtAt) {
  return [
    '-s',
    '-w',
    '-X github.com/inneranimalmedia/agentsam-go-worker/internal/health.BuildCommit=' + (commit || ''),
    '-X github.com/inneranimalmedia/agentsam-go-worker/internal/health.BuildSource=' + (source || ''),
    '-X github.com/inneranimalmedia/agentsam-go-worker/internal/health.BuildTime=' + (builtAt || ''),
  ].join(' ');
}

// The CLI and desktop releases build the same daemon from the SDK's bundled
// Go source. The package version describes that distribution, not the hosted
// service's version or the protocol version.
export function agentsamdBuildLdflags(packageRoot, runtimeRoot, builtAt = new Date().toISOString()) {
  const pkg = readPackage(packageRoot);
  if (!pkg?.name || !pkg?.version || /\s/.test(pkg.name + pkg.version)) {
    throw new Error('agentsamd_distribution_metadata_missing');
  }
  // Only a checkout rooted at the package can supply a Git commit. npm
  // source installed below a consumer's Git repo must not claim its revision.
  const git = fs.existsSync(path.join(packageRoot, '.git'))
    ? spawnSync('git', ['rev-parse', 'HEAD'], { cwd: packageRoot, encoding: 'utf8' })
    : null;
  const commit = git?.status === 0 ? String(git.stdout || '').trim() : '';
  const digest = sourceTreeDigest(runtimeRoot);
  return [
    ldflags(commit, 'tree:' + digest, builtAt),
    '-X github.com/inneranimalmedia/agentsam-go-worker/internal/health.BuildPackage=' + pkg.name,
    '-X github.com/inneranimalmedia/agentsam-go-worker/internal/health.BuildVersion=' + pkg.version,
  ].join(' ');
}

export function readPackage(productRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(productRoot, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function sourceTreeDigest(runtimeRoot) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.agentsam-build') || entry.name === '.agentsam-built-at') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'go.mod' || entry.name === 'go.sum' || entry.name.endsWith('.go')) files.push(full);
    }
  };
  walk(runtimeRoot);
  files.sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(path.relative(runtimeRoot, file));
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return 'sha256:' + hash.digest('hex');
}

