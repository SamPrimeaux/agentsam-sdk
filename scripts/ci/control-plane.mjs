#!/usr/bin/env node
/** Owner-repository CI control plane. Dependency impact is shadow evidence until
 * selection has been proved against the existing full suite. It MUST NOT be
 * used to skip existing required jobs in this revision. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_JOBS = Object.freeze(['plan', 'sdk', 'checks', 'apps', 'go', 'packaging', 'rc', 'release-build', 'studio-worker-gate', 'runtime-conformance', 'consolidation-wave']);
const SHA = /^[0-9a-f]{40}$/;
const validSha = (s) => typeof s === 'string' && SHA.test(s) && !/^0+$/.test(s);
const sorted = (values) => [...new Set(values)].sort();
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const GIT_MAX_BYTES = 32 * 1024 * 1024;
const MAX_CHANGED = 20_000;

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BYTES, timeout: 30_000 });
  if (result.status !== 0) throw new Error(`ci_git_failed:${args[0]}`);
  return result.stdout;
}

export function resolveRange({ eventName, event = {}, head }) {
  if (!validSha(head)) throw new Error('ci_invalid_head_sha');
  if (eventName === 'pull_request') {
    const base = event.pull_request?.base?.sha;
    return validSha(base) ? { base, head, reason: 'pull-request-base-to-checked-out-merge' } : { base: null, head, reason: 'missing-pr-base' };
  }
  if (eventName === 'push') {
    const base = event.before;
    return validSha(base) ? { base, head, reason: 'push-before-to-head' } : { base: null, head, reason: 'missing-push-base' };
  }
  return { base: null, head, reason: 'manual-or-unknown-event-full-verification' };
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
  const manifests = git(root, ['ls-tree', '-r', '--name-only', '-z', head, '--', 'package.json', 'packages', 'apps', 'examples']).split('\0')
    .filter((f) => isFirstPartyManifest(f) && !excluded(f));
  const nodes = [];
  for (const file of sorted(manifests)) {
    // Plan runs on a fresh checkout. Refuse local symlink/tracked-tree ambiguity.
    try {
      const m = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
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

export function createPlan({ head, eventName, changes, graph }) {
  if (!validSha(head)) throw new Error('ci_invalid_head_sha');
  const required = [...REQUIRED_JOBS, ...(eventName === 'pull_request' ? [] : ['ui'])];
  const allowedSkipped = eventName === 'pull_request' ? ['ui'] : [];
  const impact = calculateImpact(changes, graph);
  const payload = { schema: 'agentsam.ci.plan.v1', source_sha: head, event: eventName, required_jobs: required, allowed_skipped_jobs: allowedSkipped,
    changed_files: changes.known ? changes.paths.length : null, change_reason: changes.reason,
    graph_digest: hash(graph.nodes), impact_mode: impact.mode, impact_reason: impact.reason, affected_packages: impact.packages,
    selection_authority: false };
  return { ...payload, plan_digest: hash(payload) };
}

export function verifyResults({ plan, needs, head, eventName }) {
  if (!plan || plan.schema !== 'agentsam.ci.plan.v1' || plan.source_sha !== head || plan.event !== eventName || !validSha(head)) throw new Error('ci_missing_or_stale_plan');
  const { plan_digest: digest, ...payload } = plan;
  if (hash(payload) !== digest || plan.selection_authority !== false) throw new Error('ci_invalid_plan_digest_or_authority');
  const required = [...REQUIRED_JOBS, ...(eventName === 'pull_request' ? [] : ['ui'])];
  const allowed = eventName === 'pull_request' ? ['ui'] : [];
  // Never let an untrusted/malformed plan redefine the gate's required set.
  if (JSON.stringify(plan.required_jobs) !== JSON.stringify(required) || JSON.stringify(plan.allowed_skipped_jobs) !== JSON.stringify(allowed)) throw new Error('ci_plan_coverage_mismatch');
  if (!needs || typeof needs !== 'object' || Array.isArray(needs)) throw new Error('ci_missing_needs');
  const expected = sorted([...required, ...allowed]);
  const actual = Object.keys(needs).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`ci_job_inventory_mismatch:expected=${expected.join(',')}:actual=${actual.join(',')}`);
  const jobs = Object.fromEntries(expected.map((name) => [name, needs[name]?.result ?? null]));
  const failures = required.filter((name) => jobs[name] !== 'success').map((name) => ({ job: name, result: jobs[name] }));
  for (const name of allowed) if (!['success', 'skipped'].includes(jobs[name])) failures.push({ job: name, result: jobs[name] });
  return { schema: 'agentsam.ci.receipt.v1', source_sha: head, plan_digest: digest, event: eventName, ok: failures.length === 0, jobs, failures,
    allowed_skipped_jobs: allowed.filter((name) => jobs[name] === 'skipped') };
}

function jsonEnv(name) {
  if (!process.env[name]) throw new Error(`ci_missing_env:${name}`);
  return JSON.parse(process.env[name]);
}
function writeReceipt(value) {
  console.log(JSON.stringify(value, null, 2));
  if (process.env.CI_RECEIPT_PATH) writeFileSync(process.env.CI_RECEIPT_PATH, JSON.stringify(value, null, 2) + '\n');
}
function main() {
  const command = process.argv[2];
  const root = process.cwd();
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== head) throw new Error('ci_checkout_sha_mismatch');
  const eventName = process.env.GITHUB_EVENT_NAME || 'local';
  if (command === 'plan') {
    if (git(root, ['status', '--porcelain', '--untracked-files=no']).trim()) throw new Error('ci_checkout_tracked_dirty');
    const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
    const range = resolveRange({ eventName, event, head });
    const changes = readChangeSet(root, range);
    const graph = readPackageGraph(root, head);
    const plan = createPlan({ head, eventName, changes, graph });
    writeReceipt(plan);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `plan=${JSON.stringify(plan)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## CI plan\n\nSource: \`${head}\` · ${plan.changed_files ?? 'unknown'} changed files · ${plan.affected_packages.length} shadow-affected packages. Existing required checks remain mandatory.\n`);
  } else if (command === 'verify') {
    const receipt = verifyResults({ plan: jsonEnv('CI_PLAN_JSON'), needs: jsonEnv('CI_NEEDS_JSON'), head, eventName });
    writeReceipt(receipt);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## CI verdict: ${receipt.ok ? 'PASS' : 'FAIL'}\n\n${Object.entries(receipt.jobs).map(([name, status]) => `- ${name}: ${status}`).join('\n')}\n`);
    if (!receipt.ok) process.exitCode = 1;
  } else throw new Error('usage: node scripts/ci/control-plane.mjs plan|verify');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(error.message);
    // Preserve a terminal failure artifact even when the plan itself was missing.
    if (process.env.CI_RECEIPT_PATH) {
      try { writeFileSync(process.env.CI_RECEIPT_PATH, JSON.stringify({schema:'agentsam.ci.error.v1',source_sha:process.env.GITHUB_SHA||null,event:process.env.GITHUB_EVENT_NAME||null,ok:false,error:error.message},null,2)+'\n'); } catch {}
    }
    process.exitCode = 1;
  }
}
