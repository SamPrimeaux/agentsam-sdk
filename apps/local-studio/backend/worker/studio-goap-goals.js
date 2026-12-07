import { TICKET_TO_GOAL_STATUS } from '@inneranimalmedia/agentsam-goap/contracts';

const CLI_SOURCE = 'agentsam_sdk';
const clean = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const validId = value => /^[a-zA-Z0-9_-]+$/.test(value || '');

function focusQuery(repositoryId = '', planId = '') {
  return `SELECT CASE WHEN e.event_type='goal_activated' THEN e.ticket_id ELSE NULL END AS ticket_id
    FROM agentsam_ticket_events e
    WHERE e.account_id=? AND (?='' OR e.repository_id=?) AND (?='' OR e.plan_id=?)
      AND e.event_type IN ('goal_activated','goal_released')
    ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1`;
}

/**
 * Account-owned GOAP goals are existing tickets. Repository is an optional
 * filter/association; ordinary plans and tasks remain useful without GitHub.
 */
export async function readStudioGoapGoals(db, accountId, repositoryId = '', limit = 50, planId = '') {
  const account = clean(accountId, 160);
  if (!account) return [];
  const repository = clean(repositoryId, 240);
  const plan = clean(planId, 160);
  const focusSql = focusQuery(repository,plan);
  const { results = [] } = await db.prepare(`WITH focus AS (
      ${focusSql}
    )
    SELECT t.id,t.title,t.description,t.status,t.project,t.project_id,t.subsystem,
      t.priority,t.repository_id,t.updated_at,t.linked_commit,
      CASE WHEN t.id=(SELECT ticket_id FROM focus)
        AND t.status NOT IN ('shipped','abandoned') THEN 1 ELSE 0 END focused
    FROM agentsam_tickets t
    WHERE t.account_id=? AND (?='' OR t.repository_id=?) AND (?='' OR t.plan_id=?)
    ORDER BY focused DESC,t.updated_at DESC,t.id LIMIT ?`)
    .bind(account,repository,repository,plan,plan,account,repository,repository,plan,plan,
      Math.max(1,Math.min(100,Number(limit)||50))).all();
  return results.map(row => ({
    ...row,
    focused: Boolean(row.focused),
    goal_status: TICKET_TO_GOAL_STATUS[row.status] || 'unknown',
  }));
}

export async function updateStudioGoapGoal(db, accountId, repositoryId = '', input = {}) {
  const account = clean(accountId, 160);
  if (!account) return { error: 'account_required', status: 401 };
  const repositoryKey = clean(repositoryId, 240);
  let repository = null;
  if (repositoryKey) {
    if (!/^github:[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repositoryKey))
      return { error: 'invalid_repository_id', status: 400 };
    repository = await db.prepare(`SELECT id,name FROM code_repositories
      WHERE id=? AND account_id=? AND is_active=1`).bind(repositoryKey,account).first();
    if (!repository) return { error: 'repository_not_registered', status: 404 };
  }

  const action = input?.action;
  if (!['create','activate','close'].includes(action)) return { error: 'invalid_goap_action', status: 400 };
  const title = clean(input.title,240);
  const priority = clean(input.priority,8) || 'P2';
  if (action === 'create' && (!title || !/^P[0-3]$/.test(priority)))
    return { error: 'invalid_goap_goal', status: 400 };

  const planId = clean(input.planId || input.plan_id,160) || null;
  if (planId) {
    const plan = await db.prepare('SELECT id FROM agentsam_plans WHERE id=? AND account_id=?')
      .bind(planId,account).first();
    if (!plan) return { error: 'plan_not_found', status: 404 };
  }

  const status = action === 'close' ? (clean(input.status,24) || 'shipped') : 'active';
  if (action === 'close' && !['shipped','abandoned','blocked'].includes(status))
    return { error: 'invalid_goap_status', status: 400 };

  let id = clean(input.ticketId || input.ticket_id,100);
  if (action === 'create') id = 'tkt_' + crypto.randomUUID().replaceAll('-','').slice(0,16);
  if (action === 'close' && !id) {
    const goals = await readStudioGoapGoals(db,account,repositoryKey,100,planId);
    id = goals.find(goal => goal.focused)?.id || '';
  }
  if (!validId(id)) return { error: 'goap_ticket_required', status: 400 };

  let projectId = clean(input.projectId || input.project_id,160) || null;
  let projectName = clean(input.project,160);
  if (projectId) {
    const project = await db.prepare('SELECT id,name FROM projects WHERE id=? AND account_id=?')
      .bind(projectId,account).first();
    if (!project) return { error: 'project_not_found', status: 404 };
    projectName = project.name || projectName;
  }
  if (!projectName) projectName = 'General';
  const subsystem = clean(input.subsystem,80) || 'planning';
  const reason = clean(input.reason,1000) || null;
  const eventId = 'tke_' + crypto.randomUUID().replaceAll('-','');
  const statements = [];

  if (action === 'create') {
    statements.push(db.prepare(`INSERT INTO agentsam_tickets
      (id,title,description,status,project,project_id,plan_id,subsystem,priority,source,
       account_id,repository_id,created_at,updated_at)
      VALUES (?,?,?,'active',?,?,?,?,?,?,?,?,unixepoch(),unixepoch())`)
      .bind(id,title,clean(input.description,4000) || null,projectName,projectId,planId,
        subsystem,priority,CLI_SOURCE,account,repository?.id || null));
  }

  // Releasing focus is a separate event and only happens when the target is
  // actually focused. Closing a background goal cannot steal account focus.
  if (action === 'close') {
    statements.push(db.prepare(`INSERT INTO agentsam_ticket_events
      (id,ticket_id,event_type,from_status,to_status,detail,actor_type,actor_id,
       account_id,repository_id,plan_id,created_at)
      SELECT 'tke_' || lower(hex(randomblob(16))),t.id,'goal_released',t.status,?,?,'agentsam_sdk',?,
        t.account_id,t.repository_id,t.plan_id,unixepoch()
      FROM agentsam_tickets t
      WHERE t.id=? AND t.account_id=? AND (?='' OR t.repository_id=?) AND (?='' OR t.plan_id=?)
        AND t.id=(${focusQuery(repositoryKey,planId)})`)
      .bind(status,reason,account,id,account,repositoryKey,repositoryKey,planId || '',planId || '',
        account,repositoryKey,repositoryKey,planId || '',planId || ''));
  }

  const eventType = action === 'close' ? 'status_change' : 'goal_activated';
  statements.push(db.prepare(`INSERT INTO agentsam_ticket_events
    (id,ticket_id,event_type,from_status,to_status,detail,actor_type,actor_id,
     account_id,repository_id,plan_id,project_id,payload_json,schema_version,created_at)
    SELECT ?,t.id,?,CASE WHEN ?='create' THEN NULL ELSE t.status END,?,?,
      'agentsam_sdk',?,t.account_id,t.repository_id,t.plan_id,t.project_id,?,'agentsam.ticket-event.v1',unixepoch()
    FROM agentsam_tickets t
    WHERE t.id=? AND t.account_id=? AND (?='' OR t.repository_id=?) AND (?='' OR t.plan_id=?)`)
    .bind(eventId,eventType,action,status,reason,account,
      JSON.stringify({ source: CLI_SOURCE, action }),id,account,repositoryKey,repositoryKey,planId || '',planId || ''));

  statements.push(db.prepare(`UPDATE agentsam_tickets
    SET status=?,status_reason=?,
      closed_at=CASE WHEN ? IN ('shipped','abandoned') THEN unixepoch()
        WHEN ?='active' THEN NULL ELSE closed_at END,
      updated_at=unixepoch()
    WHERE id=? AND account_id=? AND (?='' OR repository_id=?) AND (?='' OR plan_id=?)`)
    .bind(status,reason,status,status,id,account,repositoryKey,repositoryKey,planId || '',planId || ''));

  const result = await db.batch(statements);
  if (!result.at(-1)?.meta?.changes) return { error: 'goap_ticket_not_found', status: 404 };
  return {
    ok: true,
    ticketId: id,
    status,
    repositoryId: repository?.id || null,
    projectId,
    planId,
    ...(action === 'create' ? { title, priority } : {}),
  };
}
