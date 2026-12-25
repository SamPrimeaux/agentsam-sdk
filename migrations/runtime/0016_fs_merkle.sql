-- Local mirror of the hosted Merkle tables (same names, columns and CHECKs).
-- Foreign keys to hosted-only parents are omitted; Merkle-to-Merkle keys stay.
CREATE TABLE IF NOT EXISTS agentsam_fs_merkle_snapshots (
    -- Snapshot identity
    snapshot_id TEXT PRIMARY KEY NOT NULL
        DEFAULT ('fsnap_' || lower(hex(randomblob(16)))),

    account_id TEXT NOT NULL,

    -- Logical codebase identity
    repository_id TEXT,

    project_id TEXT,

    -- Snapshot classification
    snapshot_kind TEXT NOT NULL
        CHECK (snapshot_kind IN (
            'git_commit',
            'git_tree',
            'working_tree',
            'filesystem',
            'agent_checkpoint',
            'merge',
            'recovery_checkpoint'
        )),

    -- Merkle specification
    merkle_spec TEXT NOT NULL DEFAULT 'agentsam.fs.v1',

    manifest_format TEXT NOT NULL DEFAULT 'agentsam-merkle',

    manifest_version INTEGER NOT NULL DEFAULT 1
        CHECK (manifest_version > 0),

    hash_algorithm TEXT NOT NULL DEFAULT 'sha256',

    -- Immutable content identity
    root_hash TEXT,
    manifest_hash TEXT,

    -- Git-native identity
    git_object_format TEXT
        CHECK (
            git_object_format IS NULL
            OR git_object_format IN ('sha1', 'sha256')
        ),

    git_native_commit_sha TEXT,
    git_native_tree_sha TEXT,

    git_branch TEXT,
    git_ref TEXT,

    working_tree_dirty INTEGER NOT NULL DEFAULT 0
        CHECK (working_tree_dirty IN (0,1)),

    -- DAG ancestry
    parent_snapshot_id TEXT,

    merge_parent_ids_json TEXT NOT NULL DEFAULT '[]'
        CHECK (
            json_valid(merge_parent_ids_json)
            AND json_type(merge_parent_ids_json) = 'array'
        ),

    graph_generation INTEGER NOT NULL DEFAULT 0
        CHECK (graph_generation >= 0),

    branch_key TEXT,

    -- Capture provenance
    capture_source_kind TEXT NOT NULL
        CHECK (capture_source_kind IN (
            'repository',
            'filesystem',
            'container',
            'volume',
            'upload',
            'archive',
            'other'
        )),

    capture_source_provider TEXT NOT NULL,

    capture_source_ref TEXT,

    capture_location_json TEXT NOT NULL DEFAULT '{}'
        CHECK (
            json_valid(capture_location_json)
            AND json_type(capture_location_json) = 'object'
        ),

    capture_runtime TEXT,
    capture_machine_id TEXT,

    connection_id TEXT,
    runtime_lease_id TEXT,

    -- Execution provenance
    capture_kind TEXT NOT NULL DEFAULT 'agent'
        CHECK (capture_kind IN (
            'manual',
            'agent',
            'index',
            'reconciliation',
            'merge',
            'recovery'
        )),

    agent_run_id TEXT,

    execution_step_id TEXT,

    operation_id TEXT,

    -- Snapshot content classification
    policy_hash TEXT,
    metadata_root TEXT,

    classifier_format TEXT,
    classifier_version INTEGER,
    classifier_source TEXT,

    -- Manifest persistence
    storage_mode TEXT NOT NULL DEFAULT 'external'
        CHECK (storage_mode IN (
            'external',
            'inline',
            'none'
        )),

    storage_provider TEXT,
    storage_resource_id TEXT,
    storage_namespace TEXT,
    storage_key TEXT,

    manifest_inline_json TEXT
        CHECK (
            manifest_inline_json IS NULL
            OR (
                json_valid(manifest_inline_json)
                AND json_type(manifest_inline_json) = 'object'
            )
        ),

    -- Change measurements
    entry_count INTEGER NOT NULL DEFAULT 0
        CHECK (entry_count >= 0),

    file_count INTEGER NOT NULL DEFAULT 0
        CHECK (file_count >= 0),

    directory_count INTEGER NOT NULL DEFAULT 0
        CHECK (directory_count >= 0),

    symlink_count INTEGER NOT NULL DEFAULT 0
        CHECK (symlink_count >= 0),

    total_bytes INTEGER NOT NULL DEFAULT 0
        CHECK (total_bytes >= 0),

    -- Lifecycle
    status TEXT NOT NULL DEFAULT 'building'
        CHECK (status IN (
            'building',
            'ready',
            'failed',
            'invalidated'
        )),

    error_code TEXT,
    error_message TEXT,

    revision INTEGER NOT NULL DEFAULT 1
        CHECK (revision >= 1),

    metadata_json TEXT NOT NULL DEFAULT '{}'
        CHECK (
            json_valid(metadata_json)
            AND json_type(metadata_json) = 'object'
        ),

    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    completed_at INTEGER,
    persisted_at INTEGER,

    -- Composite identity for ancestry
    UNIQUE (snapshot_id, account_id),

    FOREIGN KEY (
        parent_snapshot_id,
        account_id
    )
    REFERENCES agentsam_fs_merkle_snapshots(
        snapshot_id,
        account_id
    )
    ON DELETE RESTRICT,

    -- Integrity constraints
    CHECK (
        parent_snapshot_id IS NULL
        OR parent_snapshot_id <> snapshot_id
    ),

    CHECK (
        status <> 'ready'
        OR (
            root_hash IS NOT NULL
            AND manifest_hash IS NOT NULL
            AND completed_at IS NOT NULL
        )
    ),

    CHECK (
        status <> 'failed'
        OR error_code IS NOT NULL
    ),

    CHECK (
        storage_mode <> 'external'
        OR (
            storage_provider IS NOT NULL
            AND storage_namespace IS NOT NULL
            AND storage_key IS NOT NULL
        )
    ),

    CHECK (
        storage_mode <> 'inline'
        OR manifest_inline_json IS NOT NULL
    ),

    CHECK (
        storage_mode <> 'none'
        OR manifest_inline_json IS NULL
    ),

    CHECK (
        entry_count >=
        file_count + directory_count + symlink_count
    ),

    CHECK (
        completed_at IS NULL
        OR completed_at >= created_at
    ),

    CHECK (
        persisted_at IS NULL
        OR (
            completed_at IS NOT NULL
            AND persisted_at >= created_at
        )
    )
);
CREATE TABLE IF NOT EXISTS agentsam_fs_merkle_edges (
    account_id TEXT NOT NULL,

    child_snapshot_id TEXT NOT NULL,
    parent_snapshot_id TEXT NOT NULL,

    edge_kind TEXT NOT NULL
        CHECK (edge_kind IN ('parent', 'merge_parent')),

    created_at INTEGER NOT NULL DEFAULT (unixepoch()),

    PRIMARY KEY (
        child_snapshot_id,
        parent_snapshot_id
    ),

    FOREIGN KEY (child_snapshot_id, account_id)
        REFERENCES agentsam_fs_merkle_snapshots(
            snapshot_id,
            account_id
        )
        ON DELETE CASCADE,

    FOREIGN KEY (parent_snapshot_id, account_id)
        REFERENCES agentsam_fs_merkle_snapshots(
            snapshot_id,
            account_id
        )
        ON DELETE RESTRICT,

    CHECK (child_snapshot_id <> parent_snapshot_id)
);
CREATE INDEX IF NOT EXISTS idx_fs_merkle_status
ON agentsam_fs_merkle_snapshots(
    account_id,
    status
);
CREATE INDEX IF NOT EXISTS idx_fs_merkle_edges_parent
ON agentsam_fs_merkle_edges(account_id, parent_snapshot_id);
CREATE INDEX IF NOT EXISTS idx_fs_merkle_edges_child
ON agentsam_fs_merkle_edges(account_id, child_snapshot_id);
CREATE TRIGGER trg_fs_merkle_immutable_identity
BEFORE UPDATE OF
    account_id,
    repository_id,
    root_hash,
    manifest_hash,
    merkle_spec,
    manifest_format,
    manifest_version,
    hash_algorithm,
    snapshot_kind,
    parent_snapshot_id,
    merge_parent_ids_json,
    git_object_format,
    git_native_commit_sha,
    git_native_tree_sha,
    branch_key,
    agent_run_id,
    execution_step_id,
    operation_id
ON agentsam_fs_merkle_snapshots
WHEN OLD.status = 'ready'
BEGIN
    SELECT RAISE(
        ABORT,
        'Completed Merkle snapshot identity is immutable'
    );
END;
