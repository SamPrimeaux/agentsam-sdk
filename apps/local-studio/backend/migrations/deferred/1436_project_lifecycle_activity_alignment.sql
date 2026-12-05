-- agentsam-engine: d1
-- Project lifecycle, activity timestamps, and durable project/ticket identity.
-- projects.account_id remains the authorization authority. Legacy client,
-- tenant, workspace, and user columns are not used for authorization.

ALTER TABLE projects ADD COLUMN last_activity_at INTEGER;
ALTER TABLE projects ADD COLUMN instructions_markdown TEXT NOT NULL DEFAULT '';

-- Ticket.project remains as a compatibility/display snapshot. project_id is the
-- durable relationship used for project membership and deletion.
ALTER TABLE agentsam_tickets
  ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE;

UPDATE agentsam_tickets
SET project_id = (
  SELECT p.id
  FROM projects p
  WHERE p.account_id = agentsam_tickets.account_id
    AND (
      p.id = agentsam_tickets.project
      OR p.name = agentsam_tickets.project COLLATE NOCASE
    )
  ORDER BY CASE WHEN p.id = agentsam_tickets.project THEN 0 ELSE 1 END
  LIMIT 1
)
WHERE project_id IS NULL
  AND account_id IS NOT NULL
  AND project IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_projects_account_activity
  ON projects(account_id, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS idx_agentsam_tickets_account_project_updated
  ON agentsam_tickets(account_id, project_id, updated_at DESC);

-- Seed existing projects from their most recent known activity. Integer
-- timestamps are already Unix seconds; legacy text timestamps are normalized.
UPDATE projects AS p
SET last_activity_at = MAX(
  COALESCE((SELECT MAX(updated_at) FROM agentsam_chat_sessions
    WHERE project_id = p.id AND account_id = p.account_id), 0),
  COALESCE((SELECT MAX(updated_at) FROM agentsam_tickets
    WHERE project_id = p.id AND account_id = p.account_id), 0),
  COALESCE((SELECT MAX(updated_at) FROM agentsam_memory
    WHERE project_id = p.id AND account_id = p.account_id), 0),
  COALESCE((SELECT MAX(updated_at) FROM agentsam_workflows
    WHERE project_id = p.id AND account_id = p.account_id), 0),
  COALESCE((SELECT MAX(updated_at) FROM agentsam_workflow_runs
    WHERE project_id = p.id AND account_id = p.account_id), 0),
  COALESCE((SELECT MAX(CAST(strftime('%s', updated_at) AS INTEGER)) FROM agentsam_todo
    WHERE project_id = p.id), 0),
  COALESCE((SELECT MAX(CAST(strftime('%s', created_at) AS INTEGER)) FROM project_links
    WHERE project_id = p.id), 0),
  COALESCE((SELECT MAX(CAST(strftime('%s', updated_at) AS INTEGER)) FROM calendar_events
    WHERE project_id = p.id), 0),
  COALESCE(CAST(strftime('%s', p.updated_at) AS INTEGER), CAST(p.updated_at AS INTEGER), 0),
  unixepoch()
)
WHERE p.last_activity_at IS NULL;

-- Keep the existing update_project_timestamp trigger intact. Activity writes
-- continue to use the established project updated_at behavior.

-- Project activity is driven by actual project use and resource changes.
-- These triggers set last_activity_at; the existing project timestamp trigger
-- continues to maintain updated_at for every project-row change.
CREATE TRIGGER IF NOT EXISTS projects_activity_chat_insert
AFTER INSERT ON agentsam_chat_sessions
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_chat_update
AFTER UPDATE OF project_id, updated_at ON agentsam_chat_sessions
WHEN NEW.project_id IS NOT NULL
  AND (NEW.project_id IS NOT OLD.project_id OR NEW.updated_at IS NOT OLD.updated_at)
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;

CREATE TRIGGER IF NOT EXISTS projects_activity_ticket_insert
AFTER INSERT ON agentsam_tickets
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_ticket_update
AFTER UPDATE OF project_id, updated_at ON agentsam_tickets
WHEN NEW.project_id IS NOT NULL
  AND (NEW.project_id IS NOT OLD.project_id OR NEW.updated_at IS NOT OLD.updated_at)
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;

CREATE TRIGGER IF NOT EXISTS projects_activity_todo_insert
AFTER INSERT ON agentsam_todo
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_todo_update
AFTER UPDATE OF project_id, updated_at ON agentsam_todo
WHEN NEW.project_id IS NOT NULL
  AND (NEW.project_id IS NOT OLD.project_id OR NEW.updated_at IS NOT OLD.updated_at)
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id;
END;

CREATE TRIGGER IF NOT EXISTS projects_activity_memory_insert
AFTER INSERT ON agentsam_memory
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_memory_update
AFTER UPDATE OF project_id, updated_at, content ON agentsam_memory
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;

CREATE TRIGGER IF NOT EXISTS projects_activity_link_insert
AFTER INSERT ON project_links
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_link_update
AFTER UPDATE ON project_links
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id;
END;

CREATE TRIGGER IF NOT EXISTS projects_activity_calendar_insert
AFTER INSERT ON calendar_events
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_calendar_update
AFTER UPDATE OF project_id, updated_at ON calendar_events
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id;
END;

CREATE TRIGGER IF NOT EXISTS projects_activity_workflow_insert
AFTER INSERT ON agentsam_workflows
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_workflow_update
AFTER UPDATE OF project_id, updated_at, metadata_json, lifecycle ON agentsam_workflows
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_workflow_run_insert
AFTER INSERT ON agentsam_workflow_runs
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;
CREATE TRIGGER IF NOT EXISTS projects_activity_workflow_run_update
AFTER UPDATE OF status, updated_at, project_id ON agentsam_workflow_runs
WHEN NEW.project_id IS NOT NULL
BEGIN
  UPDATE projects SET last_activity_at = unixepoch()
  WHERE id = NEW.project_id AND account_id = NEW.account_id;
END;

-- A ticket's event history is owned by that ticket, not an independent record.
CREATE TRIGGER IF NOT EXISTS agentsam_tickets_cleanup_events
AFTER DELETE ON agentsam_tickets
BEGIN
  DELETE FROM agentsam_ticket_events WHERE ticket_id = OLD.id;
END;

-- Permanent project deletion is one database operation with one consistent
-- ownership policy. Project-owned work is deleted; durable account history and
-- external/customer resources are preserved and deliberately detached.
DROP TRIGGER IF EXISTS projects_before_delete_cleanup;
CREATE TRIGGER projects_before_delete_cleanup
BEFORE DELETE ON projects
BEGIN
  -- Stop active project workflows before removing their project context.
  UPDATE agentsam_workflow_runs
  SET status = 'cancelled', waiting_reason = NULL,
      completed_at = unixepoch(), updated_at = unixepoch()
  WHERE project_id = OLD.id
    AND account_id = OLD.account_id
    AND status IN ('queued', 'running', 'waiting');

  UPDATE agentsam_workflows
  SET lifecycle = 'disabled',
      metadata_json = CASE WHEN json_valid(metadata_json)
        THEN json_remove(metadata_json, '$.schedule') ELSE '{}' END,
      project_id = NULL,
      updated_at = unixepoch()
  WHERE project_id = OLD.id
    AND account_id = OLD.account_id
    AND lifecycle = 'active';
  UPDATE agentsam_workflows
  SET project_id = NULL
  WHERE project_id = OLD.id AND account_id = OLD.account_id;
  UPDATE agentsam_workflow_runs
  SET project_id = NULL
  WHERE project_id = OLD.id AND account_id = OLD.account_id;

  -- Delete project tickets and their activity. The ticket-delete trigger also
  -- removes each ticket's event history; goal-ticket links cascade by FK.
  DELETE FROM agentsam_tickets
  WHERE project_id = OLD.id AND account_id = OLD.account_id;

  -- Plans can span projects. Remove this project's associations and task IDs
  -- without deleting plans or tasks belonging to other linked projects.
  UPDATE agentsam_plans
  SET linked_project_keys = (
        SELECT COALESCE(json_group_array(value), '[]')
        FROM json_each(CASE WHEN json_valid(agentsam_plans.linked_project_keys)
          THEN agentsam_plans.linked_project_keys ELSE '[]' END)
        WHERE value <> OLD.id
      ),
      linked_todo_ids = (
        SELECT COALESCE(json_group_array(value), '[]')
        FROM json_each(CASE WHEN json_valid(agentsam_plans.linked_todo_ids)
          THEN agentsam_plans.linked_todo_ids ELSE '[]' END)
        WHERE value NOT IN (
          SELECT id FROM agentsam_todo WHERE project_id = OLD.id
        )
      )
  WHERE EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(agentsam_plans.linked_project_keys)
        THEN agentsam_plans.linked_project_keys ELSE '[]' END)
      WHERE value = OLD.id
    )
    OR EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(agentsam_plans.linked_todo_ids)
        THEN agentsam_plans.linked_todo_ids ELSE '[]' END)
      WHERE value IN (SELECT id FROM agentsam_todo WHERE project_id = OLD.id)
    );


  -- Delete project tasks and their comments, attachments, and activity records.
  DELETE FROM task_activity
  WHERE (task_source = 'agentsam_todo' AND task_id IN (
      SELECT id FROM agentsam_todo WHERE project_id = OLD.id
    ))
    OR (task_source = 'kanban_tasks' AND task_id IN (
      SELECT id FROM kanban_tasks
      WHERE project_id = OLD.id
        OR board_id IN (SELECT id FROM kanban_boards WHERE project_id = OLD.id)
    ));
  DELETE FROM task_comments
  WHERE (task_source = 'agentsam_todo' AND task_id IN (
      SELECT id FROM agentsam_todo WHERE project_id = OLD.id
    ))
    OR (task_source = 'kanban_tasks' AND task_id IN (
      SELECT id FROM kanban_tasks
      WHERE project_id = OLD.id
        OR board_id IN (SELECT id FROM kanban_boards WHERE project_id = OLD.id)
    ));
  DELETE FROM task_attachments
  WHERE (task_source = 'agentsam_todo' AND task_id IN (
      SELECT id FROM agentsam_todo WHERE project_id = OLD.id
    ))
    OR (task_source = 'kanban_tasks' AND task_id IN (
      SELECT id FROM kanban_tasks
      WHERE project_id = OLD.id
        OR board_id IN (SELECT id FROM kanban_boards WHERE project_id = OLD.id)
    ));
  DELETE FROM agentsam_todo WHERE project_id = OLD.id;
  DELETE FROM kanban_tasks
  WHERE project_id = OLD.id
     OR board_id IN (SELECT id FROM kanban_boards WHERE project_id = OLD.id);
  DELETE FROM kanban_boards WHERE project_id = OLD.id;

  -- Project-owned context links, issues, drawings, collaborators and derived
  -- project costs do not survive a permanent project deletion.
  DELETE FROM project_links WHERE project_id = OLD.id;
  DELETE FROM project_issues WHERE project_id = OLD.id;
  DELETE FROM project_draws WHERE project_id = OLD.id;
  DELETE FROM project_collaborators WHERE project_id = OLD.id;
  DELETE FROM project_costs WHERE CAST(project_id AS TEXT) = OLD.id;

  -- Remove project-scoped memory and queue vector-projection deletion before
  -- deleting the source rows. Account-wide memory (project_id IS NULL) remains.
  INSERT OR IGNORE INTO agentsam_memory_outbox (
    id, memory_id, account_id, revision, content_hash, semantic_hash,
    operation, projection_target, payload_json, status, created_at, updated_at
  )
  SELECT 'memdel_' || lower(hex(randomblob(12))), id, account_id,
         revision + 1, content_hash, COALESCE(semantic_hash, content_hash),
         'delete', 'node_api_pgvector',
         json_object('memoryId', id, 'accountId', account_id, 'projectId', project_id),
         'pending', unixepoch(), unixepoch()
  FROM agentsam_memory
  WHERE account_id = OLD.account_id AND project_id = OLD.id;
  DELETE FROM agentsam_memory
  WHERE account_id = OLD.account_id AND project_id = OLD.id;

  -- Conversations remain in account chat history; only their project binding
  -- is removed. Calendar events remain in the user's calendar and are detached.
  UPDATE agentsam_chat_sessions
  SET project_id = NULL
  WHERE account_id = OLD.account_id AND project_id = OLD.id;
  UPDATE calendar_events SET project_id = NULL WHERE project_id = OLD.id;

  -- These records belong to customer apps, infrastructure, or work ledgers.
  -- Preserve them, but clear the optional project association.
  UPDATE moviemode_projects SET project_id = NULL WHERE project_id = OLD.id;
  UPDATE client_projects SET project_id = NULL WHERE project_id = OLD.id;
  UPDATE client_apps SET project_id = NULL WHERE project_id = OLD.id;
  UPDATE client_workflows SET project_id = NULL WHERE project_id = OLD.id;
  UPDATE time_entries SET project_id = NULL
  WHERE account_id = OLD.account_id AND project_id = OLD.id;
  UPDATE r2_object_inventory SET project_id = NULL WHERE project_id = OLD.id;
  UPDATE project_storage SET project_id = NULL WHERE project_id = OLD.id;


  -- agentsam_project_context is intentionally not deleted here: its current
  -- rows describe operational CMS site bindings, not Work project notes.
END;

-- Record the source migration in the application's existing D1 ledger.
INSERT OR IGNORE INTO d1_migrations (name)
VALUES ('1436_project_lifecycle_activity_alignment.sql');
