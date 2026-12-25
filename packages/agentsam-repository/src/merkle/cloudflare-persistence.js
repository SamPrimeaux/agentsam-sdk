import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveGitContext } from '../git-context.js';
import { validateSnapshot } from './snapshot.js';
import {
  MERKLE_SNAPSHOT_STORAGE_PREFIX,
  MERKLE_EDGE_TABLE,
  MERKLE_SNAPSHOT_TABLE,
  MERKLE_WEBSITE_ASSETS_BINDING,
  merkleSnapshotStorageKey,
  normalizeMerkleStoragePrefix,
} from './persistence.js';

const D1_BINDING = 'DB';
const CAPTURE_KINDS = new Set(['deploy', 'manual', 'agent', 'index']);
const SOURCES = new Set(['github', 'gitlab', 'bitbucket', 'local', 'upload']);
const SOURCE_KIND = { github: 'repository', gitlab: 'repository', bitbucket: 'repository', local: 'filesystem', upload: 'upload' };

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function stripJsonComments(input) {
  let out = '';
  let string = false;
  let quote = '';
  let escaped = false;
  let line = false;
  let block = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    const next = input[i + 1];
    if (line) {
      if (char === '\n') { line = false; out += char; }
      continue;
    }
    if (block) {
      if (char === '*' && next === '/') { block = false; i += 1; }
      continue;
    }
    if (string) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) string = false;
      continue;
    }
    if (char === '"' || char === "'") { string = true; quote = char; out += char; continue; }
    if (char === '/' && next === '/') { line = true; i += 1; continue; }
    if (char === '/' && next === '*') { block = true; i += 1; continue; }
    out += char;
  }
  return out;
}

function parseTomlBindings(text) {
  const rows = { r2_buckets: [], d1_databases: [] };
  let current = null;
  let currentType = null;
  const flush = () => {
    if (current && currentType) rows[currentType].push(current);
    current = null;
    currentType = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = line.match(/^\[\[(?:env\.([^.\]]+)\.)?(r2_buckets|d1_databases)\]\]$/);
    if (header) {
      flush();
      currentType = header[2];
      current = { environment: header[1] || null };
      continue;
    }
    if (/^\[/.test(line)) { flush(); continue; }
    if (!current || !line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z0-9_]+)\s*=\s*["']([^"']*)["']/);
    if (match) current[match[1]] = match[2];
  }
  flush();
  return rows;
}

function rowsFromJson(parsed, environment) {
  const base = parsed && typeof parsed === 'object' ? parsed : {};
  const env = environment && base.env?.[environment] && typeof base.env[environment] === 'object'
    ? base.env[environment]
    : {};
  return {
    r2_buckets: ((environment ? env : base).r2_buckets || []).map(row => ({ ...row, environment })),
    d1_databases: ((environment ? env : base).d1_databases || []).map(row => ({ ...row, environment })),
  };
}

export function readWranglerPersistenceBindings(configPath, { environment = null } = {}) {
  const filename = path.resolve(configPath);
  const text = fs.readFileSync(filename, 'utf8');
  const ext = path.extname(filename).toLowerCase();
  let rows;
  if (ext === '.json' || ext === '.jsonc') rows = rowsFromJson(JSON.parse(stripJsonComments(text)), environment);
  else rows = parseTomlBindings(text);
  const scoped = (items) => {
    if (!environment) return items.filter((row) => !row.environment);
    const envRows = items.filter((row) => row.environment === environment);
    return envRows;
  };
  return { configPath: filename, r2_buckets: scoped(rows.r2_buckets), d1_databases: scoped(rows.d1_databases) };
}

export function resolveWranglerMerklePersistence({
  configPath,
  environment = null,
  r2Binding = MERKLE_WEBSITE_ASSETS_BINDING,
  d1Binding = D1_BINDING,
  r2Only = false,
} = {}) {
  if (!clean(configPath)) throw new Error('wrangler_config_required');
  const rows = readWranglerPersistenceBindings(configPath, { environment });
  const r2 = rows.r2_buckets.find((row) => clean(row.binding) === clean(r2Binding));
  if (!r2?.bucket_name) throw new Error(`wrangler_r2_binding_not_found:${r2Binding}`);
  const d1 = rows.d1_databases.find((row) => clean(row.binding) === clean(d1Binding));
  if (!r2Only && !d1?.database_name) throw new Error(`wrangler_d1_binding_not_found:${d1Binding}`);
  return {
    config_path: rows.configPath,
    environment: environment || null,
    r2_binding: r2Binding,
    storage_bucket: String(r2.bucket_name),
    d1_binding: r2Only ? null : d1Binding,
    database_name: r2Only ? null : String(d1.database_name),
  };
}

function snapshotIdFor({ snapshot, accountId, repositoryId, captureKind, deploymentId, parentSnapshotId, connectionId, runtimeLeaseId, wrangler, storagePrefix }) {
  const digest = createHash('sha256')
    .update(JSON.stringify([accountId, repositoryId, snapshot, captureKind, clean(deploymentId), clean(parentSnapshotId), clean(connectionId), clean(runtimeLeaseId), wrangler.storage_bucket, wrangler.database_name, storagePrefix]))
    .digest('hex');
  return `mrs_${digest}`;
}

function sqlEsc(value) {
  return String(value ?? '').replaceAll("'", "''");
}

function sqlText(value) {
  return value == null || value === '' ? 'NULL' : `'${sqlEsc(value)}'`;
}

function sqlInt(value) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? 'NULL' : String(Math.trunc(Number(value)));
}

export function buildMerklePersistencePlan({
  snapshot,
  root = process.cwd(),
  accountId,
  repositoryId,
  source = 'local',
  captureKind = 'manual',
  connectionId = null,
  runtimeLeaseId = null,
  deploymentId = null,
  workerVersionId = null,
  referenceLabel = null,
  parentSnapshotId = null,
  storagePrefix = MERKLE_SNAPSHOT_STORAGE_PREFIX,
  wrangler,
} = {}) {
  if (!snapshot?.rootHash || !Array.isArray(snapshot?.entries)) throw new Error('merkle_snapshot_required');
  const account = clean(accountId);
  const repository = clean(repositoryId);
  if (!account) throw new Error('account_id_required');
  if (!repository) throw new Error('repository_id_required');
  if (!CAPTURE_KINDS.has(captureKind)) throw new Error(`capture_kind_invalid:${captureKind}`);
  if (!SOURCES.has(source)) throw new Error(`source_invalid:${source}`);
  if (captureKind !== 'deploy' && !clean(connectionId) && !clean(runtimeLeaseId)) throw new Error('execution_provenance_required');
  let git = null;
  try { git = resolveGitContext({ cwd: root }); } catch { git = null; }
  const prefix = normalizeMerkleStoragePrefix(storagePrefix);
  const snapshotId = snapshotIdFor({ snapshot, accountId: account, repositoryId: repository, captureKind, deploymentId, parentSnapshotId, connectionId, runtimeLeaseId, wrangler, storagePrefix: prefix });
  const storageKey = merkleSnapshotStorageKey({ accountId: account, repositoryId: repository, snapshotId, prefix });
  const createdAt = Math.floor(Date.now() / 1000);
  const classifier = snapshot.semantic?.classifier || null;
  const commit = git?.revisionSha || null;
  const row = {
    snapshot_id: snapshotId,
    account_id: account,
    // Portable repository identity (github:owner/repo). The D1 repository_id FK is
    // resolved from code_repositories at write time; see merklePersistenceUpsertSql.
    repository_ref: repository,
    repository_provider: source,
    snapshot_kind: captureKind === 'agent' ? 'agent_checkpoint' : 'filesystem',
    merkle_spec: 'agentsam.fs.v1',
    manifest_format: snapshot.format || 'agentsam-merkle',
    manifest_version: snapshot.version || 1,
    hash_algorithm: snapshot.algorithm || 'sha256',
    root_hash: snapshot.rootHash,
    manifest_hash: `sha256:${createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')}`,
    git_object_format: null,
    git_native_commit_sha: null,
    git_native_tree_sha: null,
    git_branch: git?.branch || null,
    git_ref: null,
    working_tree_dirty: git?.dirty ? 1 : 0,
    parent_snapshot_id: clean(parentSnapshotId) || null,
    branch_key: git?.branch || null,
    capture_source_kind: SOURCE_KIND[source],
    capture_source_provider: source,
    capture_source_ref: repository,
    connection_id: clean(connectionId) || null,
    runtime_lease_id: clean(runtimeLeaseId) || null,
    // The rebuilt table has no 'deploy' capture kind; deploys are manual captures
    // whose trigger and linkage live in metadata_json.
    capture_kind: captureKind === 'deploy' ? 'manual' : captureKind,
    policy_hash: snapshot.policyHash || null,
    metadata_root: snapshot.semantic?.rootHash || null,
    classifier_format: classifier?.format || null,
    classifier_version: classifier?.version ?? null,
    classifier_source: classifier?.source || null,
    storage_mode: 'external',
    storage_provider: 'r2',
    storage_namespace: wrangler.storage_bucket,
    storage_key: storageKey,
    entry_count: snapshot.entries.length,
    file_count: snapshot.stats?.files ?? 0,
    directory_count: snapshot.stats?.directories ?? 0,
    symlink_count: snapshot.stats?.symlinks ?? 0,
    total_bytes: snapshot.stats?.bytes ?? 0,
    status: 'ready',
    metadata: {
      observed_git_commit_at_publication: commit,
      repository_url: git?.remoteUrl || null,
      capture_trigger: captureKind,
      deployment_id: clean(deploymentId) || null,
      worker_version_id: clean(workerVersionId) || null,
      reference_label: clean(referenceLabel) || `${captureKind}:${snapshotId}`,
    },
    created_at: createdAt,
    completed_at: createdAt,
    persisted_at: createdAt,
  };
  return { snapshot_id: snapshotId, storage_key: storageKey, row, wrangler, prefix };
}

export function merklePersistenceUpsertSql(row) {
  const parent = sqlText(row.parent_snapshot_id);
  const repoId = `(SELECT id FROM code_repositories WHERE account_id = ${sqlText(row.account_id)} AND provider = ${sqlText(row.repository_provider)} AND ${sqlText(row.repository_ref)} IN (repo_full_name, provider || ':' || repo_full_name, source_uri) LIMIT 1)`;
  const generation = row.parent_snapshot_id
    ? `(SELECT graph_generation + 1 FROM ${MERKLE_SNAPSHOT_TABLE} WHERE snapshot_id = ${parent} AND account_id = ${sqlText(row.account_id)} AND capture_source_ref = ${sqlText(row.capture_source_ref)} AND status = 'ready')`
    : '0';
  const insert = `INSERT INTO ${MERKLE_SNAPSHOT_TABLE} (
  snapshot_id, account_id, repository_id, snapshot_kind,
  merkle_spec, manifest_format, manifest_version, hash_algorithm, root_hash, manifest_hash,
  git_object_format, git_native_commit_sha, git_native_tree_sha, git_branch, git_ref, working_tree_dirty,
  parent_snapshot_id, graph_generation, branch_key,
  capture_source_kind, capture_source_provider, capture_source_ref, connection_id, runtime_lease_id, capture_kind,
  policy_hash, metadata_root, classifier_format, classifier_version, classifier_source,
  storage_mode, storage_provider, storage_namespace, storage_key,
  entry_count, file_count, directory_count, symlink_count, total_bytes,
  status, metadata_json, created_at, completed_at, persisted_at
) VALUES (
  ${sqlText(row.snapshot_id)}, ${sqlText(row.account_id)}, ${repoId}, ${sqlText(row.snapshot_kind)},
  ${sqlText(row.merkle_spec)}, ${sqlText(row.manifest_format)}, ${sqlInt(row.manifest_version)}, ${sqlText(row.hash_algorithm)}, ${sqlText(row.root_hash)}, ${sqlText(row.manifest_hash)},
  ${sqlText(row.git_object_format)}, ${sqlText(row.git_native_commit_sha)}, ${sqlText(row.git_native_tree_sha)}, ${sqlText(row.git_branch)}, ${sqlText(row.git_ref)}, ${sqlInt(row.working_tree_dirty)},
  ${parent}, ${generation}, ${sqlText(row.branch_key)},
  ${sqlText(row.capture_source_kind)}, ${sqlText(row.capture_source_provider)}, ${sqlText(row.capture_source_ref)}, ${sqlText(row.connection_id)}, ${sqlText(row.runtime_lease_id)}, ${sqlText(row.capture_kind)},
  ${sqlText(row.policy_hash)}, ${sqlText(row.metadata_root)}, ${sqlText(row.classifier_format)}, ${sqlInt(row.classifier_version)}, ${sqlText(row.classifier_source)},
  ${sqlText(row.storage_mode)}, ${sqlText(row.storage_provider)}, ${sqlText(row.storage_namespace)}, ${sqlText(row.storage_key)},
  ${sqlInt(row.entry_count)}, ${sqlInt(row.file_count)}, ${sqlInt(row.directory_count)}, ${sqlInt(row.symlink_count)}, ${sqlInt(row.total_bytes)},
  ${sqlText(row.status)}, ${sqlText(JSON.stringify(row.metadata || {}))}, ${sqlInt(row.created_at)}, ${sqlInt(row.completed_at)}, ${sqlInt(row.persisted_at)}
)
ON CONFLICT(snapshot_id) DO NOTHING;`;
  if (!row.parent_snapshot_id) return insert;
  return `${insert}
INSERT OR IGNORE INTO ${MERKLE_EDGE_TABLE} (account_id, child_snapshot_id, parent_snapshot_id, edge_kind)
SELECT account_id, snapshot_id, parent_snapshot_id, 'parent' FROM ${MERKLE_SNAPSHOT_TABLE}
WHERE snapshot_id = ${sqlText(row.snapshot_id)} AND account_id = ${sqlText(row.account_id)} AND parent_snapshot_id = ${parent} AND manifest_hash = ${sqlText(row.manifest_hash)};`;
}

function wranglerArgs(base, wrangler) {
  const args = [...base, '--config', wrangler.config_path];
  if (wrangler.environment) args.push('--env', wrangler.environment);
  return args;
}

export function persistMerkleSnapshotCloudflare({
  snapshotPath,
  snapshot,
  plan,
  wranglerBin = process.env.WRANGLER_BIN || 'wrangler',
  r2Only = false,
  dryRun = false,
} = {}) {
  const filename = path.resolve(snapshotPath);
  if (!fs.existsSync(filename)) throw new Error('snapshot_file_not_found');
  // Publish the exact validated canonical manifest bytes bound to the plan and ID.
  validateSnapshot(snapshot);
  const bytes = JSON.stringify(snapshot);
  const manifestHash = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (plan.row.manifest_hash !== manifestHash) throw new Error('merkle_manifest_plan_mismatch');
  const result = {
    provider: 'cloudflare',
    binding: plan.wrangler.r2_binding,
    storage_bucket: plan.row.storage_namespace,
    storage_key: plan.row.storage_key,
    database_binding: plan.wrangler.d1_binding,
    database_name: plan.wrangler.database_name,
    table: r2Only ? null : MERKLE_SNAPSHOT_TABLE,
    snapshot_id: plan.row.snapshot_id,
    row: plan.row,
    dry_run: Boolean(dryRun),
  };
  if (dryRun) return result;

  const object = `${plan.row.storage_namespace}/${plan.row.storage_key}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-merkle-persist-'));
  try {
    const manifest = path.join(tmpDir, 'manifest.json');
    fs.writeFileSync(manifest, bytes, { mode: 0o600 });
    execFileSync(wranglerBin, wranglerArgs(['r2', 'object', 'put', object, '--file', manifest, '--remote'], plan.wrangler), {
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    });
    if (!r2Only) {
      const sql = path.join(tmpDir, 'index.sql');
      fs.writeFileSync(sql, merklePersistenceUpsertSql(plan.row) + '\n', { mode: 0o600 });
      // Never delete content on an ambiguous D1 failure: a prior successful
      // invocation may already reference it. Host GC can reconcile orphans.
      execFileSync(wranglerBin, wranglerArgs(['d1', 'execute', plan.wrangler.d1_binding, '--remote', '--yes', `--file=${sql}`], plan.wrangler), {
        stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return result;
}
