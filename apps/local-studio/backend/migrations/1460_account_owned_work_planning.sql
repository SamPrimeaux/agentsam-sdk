-- agentsam-engine: d1
-- 1458: make plans, tasks, tickets, project context, goals and runs account-owned.
-- Account is the sole ownership boundary. Workspace is optional organization metadata.
-- Repository/project associations are optional references, never prerequisites.
--
-- Historical tenant rows are used only as a one-time migration bridge. All records
-- receive account ownership before tenant_id is removed. Sam's email identities
-- resolve through the shared auth_users.person_uuid to the canonical account.

-- 1. Resolve Sam's aliases to the one canonical account without merging customer accounts.
UPDATE auth_users
SET default_account_id = 'au_871d920d1233cbd1',
    updated_at = datetime('now')
WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
  AND person_uuid IS NOT NULL;

INSERT INTO account_memberships (account_id, user_id, role, status)
SELECT 'au_871d920d1233cbd1', u.id, 'owner', 'active'
FROM auth_users u
WHERE u.person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
  AND u.person_uuid IS NOT NULL
ON CONFLICT(account_id, user_id) DO UPDATE SET
  role = 'owner',
  status = 'active',
  updated_at = unixepoch();

UPDATE tenants
SET owner_account_id = 'au_871d920d1233cbd1'
WHERE owner_account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

UPDATE projects
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

-- 2. Extend the existing canonical records. Do not create parallel registries.
ALTER TABLE agentsam_plans ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE agentsam_plans ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE agentsam_plans ADD COLUMN repository_id TEXT;
ALTER TABLE agentsam_plans ADD COLUMN goap_state_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE agentsam_plans ADD COLUMN goap_state_schema TEXT NOT NULL DEFAULT 'agentsam.blackboard.v1';
ALTER TABLE agentsam_plans ADD COLUMN goap_revision INTEGER NOT NULL DEFAULT 1 CHECK (goap_revision > 0);
ALTER TABLE agentsam_plans ADD COLUMN goap_current_goal_id TEXT;
ALTER TABLE agentsam_plans ADD COLUMN goap_locked_by TEXT;
ALTER TABLE agentsam_plans ADD COLUMN goap_lock_expires_at INTEGER;
ALTER TABLE agentsam_plans ADD COLUMN goap_checkpoint_sha TEXT;
ALTER TABLE agentsam_plans ADD COLUMN goap_last_action TEXT;
ALTER TABLE agentsam_plans ADD COLUMN goap_updated_at INTEGER;

ALTER TABLE agentsam_todo ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE agentsam_todo ADD COLUMN repository_id TEXT;

ALTER TABLE agentsam_plan_tasks ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE agentsam_plan_tasks ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE agentsam_plan_tasks ADD COLUMN repository_id TEXT;

ALTER TABLE agentsam_project_context ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE agentsam_project_context ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE agentsam_project_context ADD COLUMN repository_id TEXT;

ALTER TABLE agentsam_tickets ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE agentsam_tickets ADD COLUMN plan_id TEXT REFERENCES agentsam_plans(id) ON DELETE SET NULL;
ALTER TABLE agentsam_tickets ADD COLUMN goal_schema TEXT;
ALTER TABLE agentsam_tickets ADD COLUMN goal_spec_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE agentsam_ticket_events ADD COLUMN account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE agentsam_ticket_events ADD COLUMN repository_id TEXT;
ALTER TABLE agentsam_ticket_events ADD COLUMN project_id TEXT;
ALTER TABLE agentsam_ticket_events ADD COLUMN plan_id TEXT REFERENCES agentsam_plans(id) ON DELETE SET NULL;
ALTER TABLE agentsam_ticket_events ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE agentsam_ticket_events ADD COLUMN workflow_run_id TEXT;
ALTER TABLE agentsam_ticket_events ADD COLUMN execution_step_id TEXT;
ALTER TABLE agentsam_ticket_events ADD COLUMN schema_version TEXT;

ALTER TABLE user_goals ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE user_goals ADD COLUMN repository_id TEXT;

-- A run can optionally be attached to its plan and/or task. Neither is required.
ALTER TABLE agentsam_agent_run ADD COLUMN plan_id TEXT REFERENCES agentsam_plans(id) ON DELETE SET NULL;
ALTER TABLE agentsam_agent_run ADD COLUMN todo_id TEXT REFERENCES agentsam_todo(id) ON DELETE SET NULL;

CREATE TRIGGER trg_agentsam_agent_run_plan_owner_insert
BEFORE INSERT ON agentsam_agent_run
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id=NEW.plan_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_agent_run.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_agent_run_plan_owner_update
BEFORE UPDATE OF plan_id, account_id ON agentsam_agent_run
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id=NEW.plan_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_agent_run.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_agent_run_todo_owner_insert
BEFORE INSERT ON agentsam_agent_run
WHEN NEW.todo_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_todo t WHERE t.id=NEW.todo_id AND t.account_id=NEW.account_id
    AND (NEW.plan_id IS NULL OR t.plan_id=NEW.plan_id)
)
BEGIN SELECT RAISE(ABORT, 'agentsam_agent_run.todo_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_agent_run_todo_owner_update
BEFORE UPDATE OF todo_id, plan_id, account_id ON agentsam_agent_run
WHEN NEW.todo_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_todo t WHERE t.id=NEW.todo_id AND t.account_id=NEW.account_id
    AND (NEW.plan_id IS NULL OR t.plan_id=NEW.plan_id)
)
BEGIN SELECT RAISE(ABORT, 'agentsam_agent_run.todo_account_mismatch'); END;
ALTER TABLE agentsam_agent_run ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE agentsam_agent_run ADD COLUMN repository_id TEXT;
CREATE TRIGGER trg_agentsam_agent_run_project_owner_insert
BEFORE INSERT ON agentsam_agent_run
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_agent_run.project_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_agent_run_project_owner_update
BEFORE UPDATE OF project_id, account_id ON agentsam_agent_run
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_agent_run.project_account_mismatch'); END;

-- 3. Backfill plans and todos from their existing tenant owner. The only Sam
-- account owner is the canonical account above; Connor remains Connor.
UPDATE agentsam_plans
SET account_id = COALESCE(
  (
    SELECT CASE
      WHEN u.person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
        THEN 'au_871d920d1233cbd1'
      ELSE t.owner_account_id
    END
    FROM tenants t
    LEFT JOIN auth_users u ON u.id = t.owner_account_id
    WHERE t.id = agentsam_plans.tenant_id
  ),
  CASE WHEN tenant_id = 'tenant_inneranimalmedia' THEN 'au_871d920d1233cbd1' END
)
WHERE account_id IS NULL;

UPDATE agentsam_todo
SET account_id = COALESCE(
  (SELECT p.account_id FROM agentsam_plans p WHERE p.id = agentsam_todo.plan_id),
  (
    SELECT CASE
      WHEN u.person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
        THEN 'au_871d920d1233cbd1'
      ELSE t.owner_account_id
    END
    FROM tenants t
    LEFT JOIN auth_users u ON u.id = t.owner_account_id
    WHERE t.id = agentsam_todo.tenant_id
  ),
  CASE WHEN tenant_id = 'tenant_inneranimalmedia' THEN 'au_871d920d1233cbd1' END
)
WHERE account_id IS NULL;

UPDATE agentsam_plan_tasks
SET account_id = (SELECT p.account_id FROM agentsam_plans p WHERE p.id = agentsam_plan_tasks.plan_id)
WHERE account_id IS NULL;

UPDATE agentsam_plan_tasks
SET project_id = (SELECT p.project_id FROM agentsam_plans p WHERE p.id = agentsam_plan_tasks.plan_id)
WHERE project_id IS NULL;

-- Project context ownership is resolved to the real project/customer account
-- where one exists; Sam's own work contexts resolve to his canonical account.
UPDATE agentsam_project_context
SET account_id = COALESCE(
  (
    SELECT CASE
      WHEN u.person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
        THEN 'au_871d920d1233cbd1'
      ELSE t.owner_account_id
    END
    FROM tenants t
    LEFT JOIN auth_users u ON u.id = t.owner_account_id
    WHERE t.id = agentsam_project_context.tenant_id
  ),
  CASE tenant_id
    WHEN 'tenant_anythingfloorsandmore' THEN 'au_61e0dd61ed95a3fd'
    WHEN 'tenant_companionscpas' THEN 'au_871d920d1233cbd1'
    WHEN 'tenant_fuelnfreetime' THEN 'au_bf0f25e4afd68d7c'
    WHEN 'tenant_nicoc' THEN 'au_871d920d1233cbd1'
    WHEN 'tenant_nonprofit_organization' THEN 'au_871d920d1233cbd1'
    WHEN 'tenant_pelicanpeptides' THEN 'au_e435c673b33dc1c5'
    WHEN 'tenant_shinshusolutions' THEN 'au_9878d35b7e69647d'
    WHEN 'tenant_swampblood' THEN 'au_871d920d1233cbd1'
  END,
  CASE WHEN created_by IN ('sam_primeaux', 'au_871d920d1233cbd1')
    THEN 'au_871d920d1233cbd1' END
)
WHERE account_id IS NULL;

-- Optional project links are populated only when the project belongs to the
-- same account. Existing descriptive project_key/project text remains intact.
UPDATE agentsam_project_context
SET project_id = (
  SELECT p.id FROM projects p
  WHERE p.account_id = agentsam_project_context.account_id
    AND (
      p.id = agentsam_project_context.project_key
      OR p.client_id = agentsam_project_context.client_id
      OR lower(trim(p.name)) = lower(trim(agentsam_project_context.project_name))
    )
  ORDER BY CASE WHEN p.id = agentsam_project_context.project_key THEN 0 ELSE 1 END
  LIMIT 1
)
WHERE project_id IS NULL;

UPDATE agentsam_tickets
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IS NULL;

UPDATE agentsam_tickets
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

-- Remove the old fake repository sentinel. Repository association is nullable.
UPDATE agentsam_tickets SET repository_id=NULL WHERE repository_id IN ('repo_unscoped','');

UPDATE agentsam_tickets
SET project_id = (
  SELECT p.id FROM projects p
  WHERE p.account_id = agentsam_tickets.account_id
    AND (
      p.id = agentsam_tickets.project
      OR lower(trim(p.name)) = lower(trim(agentsam_tickets.project))
      OR p.client_id = agentsam_tickets.client_id
    )
  ORDER BY CASE WHEN p.id = agentsam_tickets.project THEN 0 ELSE 1 END
  LIMIT 1
)
WHERE project_id IS NULL;

UPDATE agentsam_ticket_events
SET account_id = (SELECT t.account_id FROM agentsam_tickets t WHERE t.id = agentsam_ticket_events.ticket_id),
    repository_id = (SELECT t.repository_id FROM agentsam_tickets t WHERE t.id = agentsam_ticket_events.ticket_id),
    project_id = (SELECT t.project_id FROM agentsam_tickets t WHERE t.id = agentsam_ticket_events.ticket_id),
    plan_id = (SELECT t.plan_id FROM agentsam_tickets t WHERE t.id = agentsam_ticket_events.ticket_id)
WHERE account_id IS NULL;

-- This historical ticket was intentionally removed, but its five audit events
-- are still useful history. Preserve them under the account that authored them.
UPDATE agentsam_ticket_events
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IS NULL AND ticket_id = 'tkt_p0_infer_intent_heuristically';

UPDATE user_goals
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

UPDATE user_goals
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IS NULL
  AND (
    person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    OR user_id IN (
      SELECT id FROM auth_users
      WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    )
    OR tenant_id = 'tenant_sam_primeaux'
    OR id = 'default'
  );

UPDATE agentsam_agent_run
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

UPDATE user_goal_steps
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

UPDATE user_goal_activity
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

UPDATE user_goal_ticket_links
SET account_id = 'au_871d920d1233cbd1'
WHERE account_id IN (
  SELECT id FROM auth_users
  WHERE person_uuid = (SELECT person_uuid FROM auth_users WHERE id = 'au_871d920d1233cbd1')
    AND person_uuid IS NOT NULL
);

-- 4. Stop if any existing row could not be assigned. D1's SQL authorizer
-- rejects TEMP tables (SQLITE_AUTH), so use a short-lived ordinary guard table.
-- The DROP IF EXISTS makes a retry safe if the guard survived a failed attempt.
DROP TABLE IF EXISTS _agentsam_work_ownership_guard;
CREATE TABLE _agentsam_work_ownership_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _agentsam_work_ownership_guard
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM agentsam_plans WHERE account_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM agentsam_todo WHERE account_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM agentsam_plan_tasks WHERE account_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM agentsam_project_context WHERE account_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM agentsam_tickets WHERE account_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM agentsam_ticket_events WHERE account_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM user_goals WHERE account_id IS NULL)
THEN 1 ELSE 0 END;
DROP TABLE _agentsam_work_ownership_guard;

-- 5. Remove legacy tenant columns after every row has canonical account ownership.
DROP INDEX IF EXISTS idx_agentsam_plans_scope_status;
DROP INDEX IF EXISTS idx_todo_tenant_status;
ALTER TABLE agentsam_plans DROP COLUMN tenant_id;
ALTER TABLE agentsam_todo DROP COLUMN tenant_id;
ALTER TABLE agentsam_plan_tasks DROP COLUMN tenant_id;
ALTER TABLE agentsam_project_context DROP COLUMN tenant_id;
ALTER TABLE user_goals DROP COLUMN tenant_id;

-- 6. Enforce account ownership and same-account relationships on new CRUD.
CREATE TRIGGER trg_agentsam_plans_account_required_insert
BEFORE INSERT ON agentsam_plans
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_plans.account_id_required'); END;
CREATE TRIGGER trg_agentsam_plans_account_required_update
BEFORE UPDATE OF account_id ON agentsam_plans
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_plans.account_id_required'); END;
CREATE TRIGGER trg_agentsam_plans_project_owner_insert
BEFORE INSERT ON agentsam_plans
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plans.project_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_plans_project_owner_update
BEFORE UPDATE OF project_id, account_id ON agentsam_plans
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plans.project_account_mismatch'); END;

CREATE TRIGGER trg_agentsam_todo_account_required_insert
BEFORE INSERT ON agentsam_todo
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_todo.account_id_required'); END;
CREATE TRIGGER trg_agentsam_todo_account_required_update
BEFORE UPDATE OF account_id ON agentsam_todo
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_todo.account_id_required'); END;
CREATE TRIGGER trg_agentsam_todo_plan_owner_insert
BEFORE INSERT ON agentsam_todo
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_todo.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_todo_plan_owner_update
BEFORE UPDATE OF plan_id, account_id ON agentsam_todo
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_todo.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_todo_project_owner_insert
BEFORE INSERT ON agentsam_todo
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_todo.project_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_todo_project_owner_update
BEFORE UPDATE OF project_id, account_id ON agentsam_todo
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_todo.project_account_mismatch'); END;

CREATE TRIGGER trg_agentsam_plan_tasks_account_required_insert
BEFORE INSERT ON agentsam_plan_tasks
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.account_id_required'); END;
CREATE TRIGGER trg_agentsam_plan_tasks_account_required_update
BEFORE UPDATE OF account_id ON agentsam_plan_tasks
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.account_id_required'); END;
CREATE TRIGGER trg_agentsam_plan_tasks_plan_owner_insert
BEFORE INSERT ON agentsam_plan_tasks
WHEN NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_plan_tasks_plan_owner_update
BEFORE UPDATE OF plan_id, account_id ON agentsam_plan_tasks
WHEN NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_plan_tasks_todo_owner_insert
BEFORE INSERT ON agentsam_plan_tasks
WHEN NEW.todo_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_todo t WHERE t.id = NEW.todo_id AND t.account_id = NEW.account_id
    AND (t.plan_id IS NULL OR t.plan_id = NEW.plan_id)
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.todo_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_plan_tasks_todo_owner_update
BEFORE UPDATE OF todo_id, plan_id, account_id ON agentsam_plan_tasks
WHEN NEW.todo_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_todo t WHERE t.id = NEW.todo_id AND t.account_id = NEW.account_id
    AND (t.plan_id IS NULL OR t.plan_id = NEW.plan_id)
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.todo_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_plan_tasks_project_owner_insert
BEFORE INSERT ON agentsam_plan_tasks
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.project_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_plan_tasks_project_owner_update
BEFORE UPDATE OF project_id, account_id ON agentsam_plan_tasks
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.account_id=NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_plan_tasks.project_account_mismatch'); END;

CREATE TRIGGER trg_agentsam_project_context_account_required_insert
BEFORE INSERT ON agentsam_project_context
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_project_context.account_id_required'); END;
CREATE TRIGGER trg_agentsam_project_context_account_required_update
BEFORE UPDATE OF account_id ON agentsam_project_context
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'agentsam_project_context.account_id_required'); END;
CREATE TRIGGER trg_agentsam_project_context_plan_owner_insert
BEFORE INSERT ON agentsam_project_context
WHEN NEW.linked_plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.linked_plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_project_context.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_project_context_plan_owner_update
BEFORE UPDATE OF linked_plan_id, account_id ON agentsam_project_context
WHEN NEW.linked_plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.linked_plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_project_context.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_project_context_project_owner_insert
BEFORE INSERT ON agentsam_project_context
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_project_context.project_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_project_context_project_owner_update
BEFORE UPDATE OF project_id, account_id ON agentsam_project_context
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_project_context.project_account_mismatch'); END;

CREATE TRIGGER trg_agentsam_tickets_account_required_insert
BEFORE INSERT ON agentsam_tickets
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
  OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'agentsam_tickets.account_id_required'); END;
CREATE TRIGGER trg_agentsam_tickets_account_required_update
BEFORE UPDATE OF account_id ON agentsam_tickets
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
  OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'agentsam_tickets.account_id_required'); END;
CREATE TRIGGER trg_agentsam_tickets_project_owner_insert
BEFORE INSERT ON agentsam_tickets
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_tickets.project_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_tickets_project_owner_update
BEFORE UPDATE OF project_id, account_id ON agentsam_tickets
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_tickets.project_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_tickets_plan_owner_insert
BEFORE INSERT ON agentsam_tickets
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_tickets.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_tickets_plan_owner_update
BEFORE UPDATE OF plan_id, account_id ON agentsam_tickets
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_plans p WHERE p.id = NEW.plan_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_tickets.plan_account_mismatch'); END;

-- Existing event writers may omit the denormalized scope. Resolve it from the
-- ticket automatically; an event can never choose a different account owner.
CREATE TRIGGER trg_agentsam_ticket_events_fill_owner
AFTER INSERT ON agentsam_ticket_events
WHEN NEW.account_id IS NULL
BEGIN
  UPDATE agentsam_ticket_events
  SET account_id = (SELECT t.account_id FROM agentsam_tickets t WHERE t.id = NEW.ticket_id),
      repository_id = COALESCE(NEW.repository_id, (SELECT t.repository_id FROM agentsam_tickets t WHERE t.id = NEW.ticket_id)),
      project_id = COALESCE(NEW.project_id, (SELECT t.project_id FROM agentsam_tickets t WHERE t.id = NEW.ticket_id)),
      plan_id = COALESCE(NEW.plan_id, (SELECT t.plan_id FROM agentsam_tickets t WHERE t.id = NEW.ticket_id))
  WHERE id = NEW.id;
END;
CREATE TRIGGER trg_agentsam_ticket_events_owner_insert
BEFORE INSERT ON agentsam_ticket_events
WHEN NEW.account_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_tickets t WHERE t.id = NEW.ticket_id AND t.account_id = NEW.account_id
    AND (NEW.repository_id IS NULL OR NEW.repository_id = t.repository_id)
    AND (NEW.project_id IS NULL OR NEW.project_id = t.project_id)
)
BEGIN SELECT RAISE(ABORT, 'agentsam_ticket_events.account_mismatch'); END;
CREATE TRIGGER trg_agentsam_ticket_events_owner_update
BEFORE UPDATE OF ticket_id, account_id, repository_id, project_id ON agentsam_ticket_events
WHEN NEW.account_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM agentsam_tickets t WHERE t.id = NEW.ticket_id AND t.account_id = NEW.account_id
    AND (NEW.repository_id IS NULL OR NEW.repository_id = t.repository_id)
    AND (NEW.project_id IS NULL OR NEW.project_id = t.project_id)
)
BEGIN SELECT RAISE(ABORT, 'agentsam_ticket_events.account_mismatch'); END;
CREATE TRIGGER trg_agentsam_ticket_events_plan_owner_insert
BEFORE INSERT ON agentsam_ticket_events
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_tickets t WHERE t.id = NEW.ticket_id
    AND t.account_id = NEW.account_id AND t.plan_id = NEW.plan_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_ticket_events.plan_account_mismatch'); END;
CREATE TRIGGER trg_agentsam_ticket_events_plan_owner_update
BEFORE UPDATE OF plan_id, ticket_id, account_id ON agentsam_ticket_events
WHEN NEW.plan_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agentsam_tickets t WHERE t.id=NEW.ticket_id
    AND t.account_id=NEW.account_id AND t.plan_id=NEW.plan_id
)
BEGIN SELECT RAISE(ABORT, 'agentsam_ticket_events.plan_account_mismatch'); END;

CREATE TRIGGER trg_user_goals_account_required_insert
BEFORE INSERT ON user_goals
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'user_goals.account_id_required'); END;
CREATE TRIGGER trg_user_goals_account_required_update
BEFORE UPDATE OF account_id ON user_goals
WHEN NEW.account_id IS NULL OR trim(NEW.account_id) = ''
BEGIN SELECT RAISE(ABORT, 'user_goals.account_id_required'); END;
CREATE TRIGGER trg_user_goals_project_owner_insert
BEFORE INSERT ON user_goals
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'user_goals.project_account_mismatch'); END;
CREATE TRIGGER trg_user_goals_project_owner_update
BEFORE UPDATE OF project_id, account_id ON user_goals
WHEN NEW.project_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.project_id AND p.account_id = NEW.account_id
)
BEGIN SELECT RAISE(ABORT, 'user_goals.project_account_mismatch'); END;

CREATE TRIGGER trg_user_goal_ticket_links_owner_insert
BEFORE INSERT ON user_goal_ticket_links
WHEN NOT EXISTS (SELECT 1 FROM user_goals g WHERE g.id = NEW.goal_id AND g.account_id = NEW.account_id)
  OR NOT EXISTS (SELECT 1 FROM agentsam_tickets t WHERE t.id = NEW.ticket_id AND t.account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'user_goal_ticket_links.account_mismatch'); END;
CREATE TRIGGER trg_user_goal_ticket_links_owner_update
BEFORE UPDATE OF goal_id, ticket_id, account_id ON user_goal_ticket_links
WHEN NOT EXISTS (SELECT 1 FROM user_goals g WHERE g.id = NEW.goal_id AND g.account_id = NEW.account_id)
  OR NOT EXISTS (SELECT 1 FROM agentsam_tickets t WHERE t.id = NEW.ticket_id AND t.account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'user_goal_ticket_links.account_mismatch'); END;

CREATE TRIGGER trg_user_goal_steps_owner_insert
BEFORE INSERT ON user_goal_steps
WHEN NOT EXISTS (SELECT 1 FROM user_goals g WHERE g.id = NEW.goal_id AND g.account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'user_goal_steps.account_mismatch'); END;
CREATE TRIGGER trg_user_goal_steps_owner_update
BEFORE UPDATE OF goal_id, account_id ON user_goal_steps
WHEN NOT EXISTS (SELECT 1 FROM user_goals g WHERE g.id = NEW.goal_id AND g.account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'user_goal_steps.account_mismatch'); END;

CREATE TRIGGER trg_user_goal_activity_owner_insert
BEFORE INSERT ON user_goal_activity
WHEN NOT EXISTS (SELECT 1 FROM user_goals g WHERE g.id = NEW.goal_id AND g.account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'user_goal_activity.account_mismatch'); END;
CREATE TRIGGER trg_user_goal_activity_owner_update
BEFORE UPDATE OF goal_id, account_id ON user_goal_activity
WHEN NOT EXISTS (SELECT 1 FROM user_goals g WHERE g.id = NEW.goal_id AND g.account_id = NEW.account_id)
BEGIN SELECT RAISE(ABORT, 'user_goal_activity.account_mismatch'); END;

-- 7. Account-first indexes. Repo filters are secondary and nullable.
CREATE INDEX idx_agentsam_plans_account_status
  ON agentsam_plans(account_id, status, plan_date, updated_at DESC);
CREATE INDEX idx_agentsam_todo_account_status
  ON agentsam_todo(account_id, status, priority, updated_at DESC);
CREATE INDEX idx_agentsam_plan_tasks_account_plan
  ON agentsam_plan_tasks(account_id, plan_id, order_index);
CREATE INDEX idx_agentsam_project_context_account_project
  ON agentsam_project_context(account_id, project_key, status);
CREATE INDEX idx_agentsam_tickets_account_status
  ON agentsam_tickets(account_id, status, updated_at DESC);
CREATE INDEX idx_agentsam_ticket_events_account_ticket
  ON agentsam_ticket_events(account_id, ticket_id, created_at);
CREATE INDEX idx_user_goals_account_status
  ON user_goals(account_id, status, priority, updated_at);
CREATE INDEX idx_agentsam_agent_run_account_plan
  ON agentsam_agent_run(account_id, plan_id, todo_id, created_at_unix DESC);
