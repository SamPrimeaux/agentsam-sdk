export const MERKLE_SNAPSHOT_TABLE = 'agentsam_fs_merkle_snapshots';
export const MERKLE_EDGE_TABLE = 'agentsam_fs_merkle_edges';
export const MERKLE_SNAPSHOT_STORAGE_PREFIX = 'agentsam_fs_merkle_snapshots';
export const MERKLE_WEBSITE_ASSETS_BINDING = 'WEBSITE_ASSETS';

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function safeSegment(value, name) {
  const segment = clean(value);
  if (!segment) throw new Error(`${name}_required`);
  if (segment === '.' || segment === '..' || /[\u0000-\u001f\u007f]/.test(segment)) {
    throw new Error(`${name}_invalid`);
  }
  return encodeURIComponent(segment);
}

export function normalizeMerkleStoragePrefix(value = MERKLE_SNAPSHOT_STORAGE_PREFIX) {
  const prefix = clean(value || MERKLE_SNAPSHOT_STORAGE_PREFIX).replace(/^\/+|\/+$/g, '');
  if (!prefix || prefix.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('merkle_storage_prefix_invalid');
  }
  return prefix;
}

/**
 * Provider-neutral object key. The host chooses which physical bucket is bound
 * to the logical WEBSITE_ASSETS role; the SDK never owns cloud credentials.
 */
export const MERKLE_PERSISTENCE_SCHEMA_VERSION = 2;

export function merkleSnapshotStorageKey({ accountId, repositoryId, snapshotId, prefix = MERKLE_SNAPSHOT_STORAGE_PREFIX } = {}) {
  return `${normalizeMerkleStoragePrefix(prefix)}/${safeSegment(accountId, 'account_id')}/${safeSegment(repositoryId, 'repository_id')}/${safeSegment(snapshotId, 'snapshot_id')}.json`;
}

/** Portable D1/SQLite schema for hosts that opt into persisted Merkle snapshots. */
export const MERKLE_SNAPSHOT_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS ${MERKLE_SNAPSHOT_TABLE} (
  snapshot_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  repository_id TEXT,
  project_id TEXT,
  snapshot_kind TEXT NOT NULL CHECK (snapshot_kind IN ('git_commit','git_tree','working_tree','filesystem','agent_checkpoint','merge','recovery_checkpoint')),
  merkle_spec TEXT NOT NULL DEFAULT 'agentsam.fs.v1',
  manifest_format TEXT NOT NULL DEFAULT 'agentsam-merkle',
  manifest_version INTEGER NOT NULL DEFAULT 1 CHECK (manifest_version > 0),
  hash_algorithm TEXT NOT NULL DEFAULT 'sha256',
  root_hash TEXT,
  manifest_hash TEXT,
  git_object_format TEXT CHECK (git_object_format IS NULL OR git_object_format IN ('sha1','sha256')),
  git_native_commit_sha TEXT,
  git_native_tree_sha TEXT,
  git_branch TEXT,
  git_ref TEXT,
  working_tree_dirty INTEGER NOT NULL DEFAULT 0 CHECK (working_tree_dirty IN (0,1)),
  parent_snapshot_id TEXT,
  merge_parent_ids_json TEXT NOT NULL DEFAULT '[]',
  graph_generation INTEGER NOT NULL DEFAULT 0 CHECK (graph_generation >= 0),
  branch_key TEXT,
  capture_source_kind TEXT NOT NULL CHECK (capture_source_kind IN ('repository','filesystem','container','volume','upload','archive','other')),
  capture_source_provider TEXT NOT NULL,
  capture_source_ref TEXT,
  capture_location_json TEXT NOT NULL DEFAULT '{}',
  capture_runtime TEXT,
  capture_machine_id TEXT,
  connection_id TEXT,
  runtime_lease_id TEXT,
  capture_kind TEXT NOT NULL DEFAULT 'agent' CHECK (capture_kind IN ('manual','agent','index','reconciliation','merge','recovery')),
  agent_run_id TEXT,
  execution_step_id TEXT,
  operation_id TEXT,
  policy_hash TEXT,
  metadata_root TEXT,
  classifier_format TEXT,
  classifier_version INTEGER,
  classifier_source TEXT,
  storage_mode TEXT NOT NULL DEFAULT 'external' CHECK (storage_mode IN ('external','inline','none')),
  storage_provider TEXT,
  storage_resource_id TEXT,
  storage_namespace TEXT,
  storage_key TEXT,
  manifest_inline_json TEXT,
  entry_count INTEGER NOT NULL DEFAULT 0 CHECK (entry_count >= 0),
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  directory_count INTEGER NOT NULL DEFAULT 0 CHECK (directory_count >= 0),
  symlink_count INTEGER NOT NULL DEFAULT 0 CHECK (symlink_count >= 0),
  total_bytes INTEGER NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  status TEXT NOT NULL DEFAULT 'building' CHECK (status IN ('building','ready','failed','invalidated')),
  error_code TEXT,
  error_message TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  completed_at INTEGER,
  persisted_at INTEGER,
  UNIQUE (snapshot_id, account_id),
  FOREIGN KEY (parent_snapshot_id, account_id) REFERENCES ${MERKLE_SNAPSHOT_TABLE}(snapshot_id, account_id) ON DELETE RESTRICT,
  CHECK (status <> 'ready' OR (root_hash IS NOT NULL AND manifest_hash IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK (storage_mode <> 'external' OR (storage_provider IS NOT NULL AND storage_namespace IS NOT NULL AND storage_key IS NOT NULL)),
  CHECK (entry_count >= file_count + directory_count + symlink_count)
);
CREATE TABLE IF NOT EXISTS ${MERKLE_EDGE_TABLE} (
  account_id TEXT NOT NULL,
  child_snapshot_id TEXT NOT NULL,
  parent_snapshot_id TEXT NOT NULL,
  edge_kind TEXT NOT NULL CHECK (edge_kind IN ('parent','merge_parent')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (child_snapshot_id, parent_snapshot_id),
  FOREIGN KEY (child_snapshot_id, account_id) REFERENCES ${MERKLE_SNAPSHOT_TABLE}(snapshot_id, account_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_snapshot_id, account_id) REFERENCES ${MERKLE_SNAPSHOT_TABLE}(snapshot_id, account_id) ON DELETE RESTRICT,
  CHECK (child_snapshot_id <> parent_snapshot_id)
);`;
