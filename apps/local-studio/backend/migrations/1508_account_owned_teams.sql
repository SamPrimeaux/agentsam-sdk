-- agentsam-engine: d1
-- Contract migration. An account-aware reconciliation must resolve legacy tenant IDs
-- to accounts.id, duplicate slugs, orphan identities and related references before applying.
-- Do not assign unresolved teams to a default account or infer authority from a login.
CREATE TABLE teams_account_next (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT,
    team_type TEXT DEFAULT 'department' CHECK (team_type IN ('department', 'project', 'functional', 'cross-functional', 'external')),
    avatar_url TEXT,
    color TEXT,
    settings_json TEXT DEFAULT '{}',
    permissions_json TEXT DEFAULT '{}',
    is_active INTEGER DEFAULT 1,
    is_public INTEGER DEFAULT 0,
    member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
    created_by TEXT REFERENCES auth_users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE(account_id, slug),
    UNIQUE(account_id, id)
);

INSERT INTO teams_account_next (
    id, account_id, name, slug, description, team_type, avatar_url, color,
    settings_json, permissions_json, is_active, is_public, created_by, created_at, updated_at
)
SELECT id, tenant_id, name, slug, description, team_type, avatar_url, color,
       settings_json, permissions_json, is_active, is_public, created_by, created_at, updated_at
FROM teams;

CREATE TABLE team_members_account_next (
    id TEXT PRIMARY KEY NOT NULL,
    team_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'viewer', 'guest')),
    permissions_json TEXT DEFAULT '{}',
    joined_at INTEGER NOT NULL DEFAULT (unixepoch()),
    invited_by TEXT REFERENCES auth_users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'pending', 'removed')),
    UNIQUE(team_id, user_id),
    FOREIGN KEY (account_id, team_id) REFERENCES teams_account_next(account_id, id) ON DELETE CASCADE,
    FOREIGN KEY (account_id, user_id) REFERENCES account_memberships(account_id, user_id) ON DELETE CASCADE
);

INSERT INTO team_members_account_next
    (id, team_id, account_id, user_id, role, permissions_json, joined_at, invited_by, status)
SELECT m.id, m.team_id, t.account_id, m.user_id, m.role, m.permissions_json, m.joined_at, m.invited_by, m.status
FROM team_members m JOIN teams_account_next t ON t.id = m.team_id;

-- Preserve an explicit, valid historical team owner as a team membership.
-- No group id, default account, or inferred email can confer an owner role.
INSERT INTO team_members_account_next
    (id, team_id, account_id, user_id, role, status)
SELECT 'tm_' || lower(hex(randomblob(16))), t.id, t.account_id, old.owner_id, 'owner', 'active'
FROM teams_account_next t
JOIN teams old ON old.id = t.id
JOIN account_memberships a ON a.account_id = t.account_id AND a.user_id = old.owner_id
JOIN auth_users u ON u.id = a.user_id
WHERE a.status = 'active' AND a.role = 'owner' AND u.status = 'active'
AND NOT EXISTS (
    SELECT 1 FROM team_members_account_next m WHERE m.team_id = t.id AND m.user_id = old.owner_id
);

-- Copy child rows first; dropping the old parent must not cascade into the new table.
DROP TABLE team_members;
DROP TABLE teams;
ALTER TABLE teams_account_next RENAME TO teams;
ALTER TABLE team_members_account_next RENAME TO team_members;

CREATE INDEX idx_teams_account ON teams(account_id, is_active);
CREATE INDEX idx_teams_type ON teams(account_id, team_type, is_active);
CREATE INDEX idx_team_members_team ON team_members(team_id, status);
CREATE INDEX idx_team_members_user ON team_members(user_id, status);
CREATE INDEX idx_team_members_account ON team_members(account_id, user_id, status);

-- Keep the existing display count as a derived value, not an access decision.
UPDATE teams SET member_count = (
    SELECT count(*) FROM team_members WHERE team_id = teams.id AND status = 'active'
);
CREATE TRIGGER trg_team_members_count_insert AFTER INSERT ON team_members
BEGIN
    UPDATE teams SET member_count = (SELECT count(*) FROM team_members WHERE team_id = NEW.team_id AND status = 'active')
    WHERE id = NEW.team_id;
END;
CREATE TRIGGER trg_team_members_count_delete AFTER DELETE ON team_members
BEGIN
    UPDATE teams SET member_count = (SELECT count(*) FROM team_members WHERE team_id = OLD.team_id AND status = 'active')
    WHERE id = OLD.team_id;
END;
CREATE TRIGGER trg_team_members_count_update AFTER UPDATE OF team_id, status ON team_members
BEGIN
    UPDATE teams SET member_count = (SELECT count(*) FROM team_members WHERE team_id = OLD.team_id AND status = 'active')
    WHERE id = OLD.team_id;
    UPDATE teams SET member_count = (SELECT count(*) FROM team_members WHERE team_id = NEW.team_id AND status = 'active')
    WHERE id = NEW.team_id;
END;
