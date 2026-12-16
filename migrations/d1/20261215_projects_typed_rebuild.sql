-- Typed projects: real-world project_type + type-defined phase + universal lifecycle status.
-- Type/phase vocabularies live in packages/agentsam-work/src/contracts/project-types.ts, not in CHECKs.
-- Owner is accounts.id. Resources link by real provider ids in project_resources; domains via domains.project_id.
-- Existing deployments migrate data in place before applying this shape; fresh installs get it via ensureWorkSchema.
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  project_type TEXT NOT NULL DEFAULT 'software_app',
  phase TEXT NOT NULL DEFAULT 'discovery',
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','active','on_hold','closed')),
  target_at INTEGER, closed_at INTEGER,
  details_json TEXT NOT NULL DEFAULT '{}',
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_projects_account_updated_at ON projects(account_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_projects_account_status ON projects(account_id, status);
CREATE INDEX IF NOT EXISTS idx_projects_account_type ON projects(account_id, project_type);
CREATE TRIGGER IF NOT EXISTS trg_projects_touch AFTER UPDATE OF name, description, project_type, phase, status, target_at, closed_at, details_json, tags_json ON projects
BEGIN UPDATE projects SET updated_at = unixepoch() WHERE id = NEW.id; END;
CREATE TABLE IF NOT EXISTS project_resources (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (project_id, provider, resource_type, resource_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_project_resources_lookup ON project_resources(provider, resource_type, resource_id);
