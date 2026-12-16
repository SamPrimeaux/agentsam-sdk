-- agentsam-engine: d1
-- Canonical memory schema (PR1b): agentsam_memory_records +
-- agentsam_memory_projections, replacing the drifted legacy pair
-- (agentsam_memory / agentsam_memory_outbox) as the SDK-canonical shape.
--
-- Non-destructive by default: this migration only creates the new tables.
-- Existing legacy rows are NOT carried, renamed, or dropped here. The
-- worker probes the installed schema per request and prefers the
-- canonical tables once they exist, so code and migration can land in
-- either order. Archiving the legacy tables is a separate, explicit,
-- owner-run step after cutover (see docs/tools/memory.md); nothing in
-- code paths drops production data silently.
--
-- Design: account-owned throughout (account_id is the authority;
-- repository/project are optional semantic scope, never authorization),
-- first-class hash_version, pluggable projection_target (no CHECK
-- pinning one lane), sensitivity/status/type CHECKs as the contract.
-- This DDL is mirrored in src/memory/commit.js MEMORY_SCHEMA_SQL; keep
-- the two in sync.

CREATE TABLE IF NOT EXISTS agentsam_memory_records (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  memory_type TEXT NOT NULL
    CHECK (memory_type IN ('fact','preference','decision','policy','state','procedure')),
  title TEXT,
  content TEXT NOT NULL,
  summary TEXT,
  importance INTEGER NOT NULL DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','archived','deleted')),
  is_pinned INTEGER NOT NULL DEFAULT 0,
  sensitivity TEXT NOT NULL DEFAULT 'normal'
    CHECK (sensitivity IN ('normal','internal','confidential','secret')),
  content_hash TEXT NOT NULL,
  semantic_hash TEXT NOT NULL,
  hash_version INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  source TEXT,
  source_ref TEXT,
  supersedes_id TEXT,
  expires_at INTEGER,
  repository_id TEXT,
  project_id TEXT,
  idempotency_key TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id, memory_key)
);
CREATE INDEX IF NOT EXISTS idx_agentsam_memory_records_account
  ON agentsam_memory_records(account_id, status, is_pinned DESC, importance DESC, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_memory_records_idempotency
  ON agentsam_memory_records(account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
CREATE TABLE IF NOT EXISTS agentsam_memory_projections (
  id TEXT PRIMARY KEY NOT NULL,
  memory_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  semantic_hash TEXT NOT NULL,
  hash_version INTEGER NOT NULL,
  operation TEXT NOT NULL DEFAULT 'upsert'
    CHECK (operation IN ('upsert','deactivate','delete')),
  projection_target TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  locked_at INTEGER,
  claim_token TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(memory_id, revision, operation, projection_target)
);
CREATE INDEX IF NOT EXISTS idx_agentsam_memory_projections_pending
  ON agentsam_memory_projections(status, projection_target, next_attempt_at)
  WHERE status IN ('pending','failed','processing');
