import { accountPolicyFor, evaluateAccountToolPolicy, getAccountToolGrants, routineRead } from './account-policy.js';
import { canManageWorkflowGrants, canRunWorkflow, workflowMembership } from './workflow-account.js';

const TOOL_ID = 'ast_work_project_context_read';
const TOOL = 'work_project_context_read';
const CAPABILITY = 'work.project.read';
const MANAGED = 'workflow-project-access-v1';
export const isProjectCatchUp = graph => graph.workflowKey === 'project.catch_up' || graph.metadata?.templateId === 'project-catch-up';
const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

export class WorkflowProjectError extends Error {
  constructor(message, status = 403) { super(message); this.status = status; }
}

async function toolDefinition(db) {
  return db.prepare(`SELECT t.id,t.tool_key,p.risk_level,p.connector_access_class,
      max(t.requires_approval,p.requires_approval) AS requires_approval,
      max(t.requires_confirmation,p.requires_confirmation) AS requires_confirmation,
      coalesce(p.max_calls_per_session,t.max_calls_per_session) AS max_calls_per_session
    FROM agentsam_tools t JOIN agentsam_tool_policy p ON p.tool_id=t.id
    JOIN agentsam_tool_capabilities m ON m.tool_id=t.id AND m.is_primary=1 AND m.requirement_type='required'
    JOIN agentsam_capabilities c ON c.capability_key=m.capability_key
    WHERE t.id=? AND t.tool_key=? AND t.handler_key=? AND t.capability_key=?
      AND t.handler_type='workflow' AND t.account_id IS NULL AND t.plugin_id IS NULL AND t.plugin_key IS NULL
      AND t.is_active=1 AND t.is_degraded=0 AND t.risk_level='low' AND t.connector_access_class='read'
      AND t.dispatch_target='internal' AND p.dispatch_target='internal'
      AND t.oauth_visible=0 AND p.oauth_visible=0 AND t.connector_visible=0 AND p.connector_visible=0
      AND c.capability_key=? AND c.is_active=1 AND c.is_mutating=0
      AND (SELECT count(*) FROM agentsam_tool_capabilities r WHERE r.tool_id=t.id)=1`)
    .bind(TOOL_ID,TOOL,TOOL,CAPABILITY,CAPABILITY).first();
}

async function projectAccess(db, accountId) {
  const [tool, policy, grants] = await Promise.all([
    toolDefinition(db), accountPolicyFor(db, accountId), getAccountToolGrants(db, accountId, TOOL),
  ]);
  const ready = routineRead(tool) && tool.max_calls_per_session == null && Boolean(policy);
  const decision = ready ? evaluateAccountToolPolicy(policy,tool,grants) : null;
  const safeGrant = grants.length === 1 && grants[0].is_allowed === 1 && grants[0].preference === 'allow'
    && !grants[0].agent_id && !grants[0].requires_approval
    && grants[0].max_calls_per_day == null && !grants[0].risk_level_override;
  // This initial lane has no spend reservation system. Do not bypass an
  // account's explicit caps or call the model when network policy denies it.
  const policyAllowsRun = decision?.allowed === true && policy.network_enabled === 1
    && policy.max_cost_per_call_usd == null && policy.max_cost_per_session_usd == null;
  return { ready, trusted: safeGrant, canRun: policyAllowsRun && !decision.needsApproval && safeGrant,
    canGrant: ready && policy.approval_mode === 'auto',
    blockedReason: !ready ? 'Project-read catalog or account policy unavailable.' :
      !policyAllowsRun ? 'Account policy blocks this action.' :
      policy.approval_mode !== 'auto' ? 'This account requires per-run approval, which Canvas does not yet support.' : null };
}

// New rows require explicit account ownership. A legacy bridge is only safe
// for a personal account with no competing tenant ownership.
const OWNER = `(p.owner_account_id=? OR (p.owner_account_id IS NULL AND ?='human'
  AND p.owner_user_id=? AND (p.tenant_id IS NULL OR EXISTS (
    SELECT 1 FROM tenants scope WHERE scope.id=p.tenant_id
    AND (scope.owner_account_id IS NULL OR scope.owner_account_id=?)
  ))))`;
const binds = account => [account.accountId, account.accountType, account.accountId, account.accountId];

export async function workflowProjectSettings(request, db, account, actorId) {
  const { accountId, role } = account;
  if (request.method === 'PUT') {
    const origin = request.headers.get('origin');
    if (!origin || origin !== new URL(request.url).origin) return json({ error:'Same-origin request required.' },403);
    const body = await request.json().catch(()=>null);
    if (typeof body?.trusted !== 'boolean') return json({ error:'Choose whether to trust the project reader.' },400);
    const access = await projectAccess(db,accountId);
    if (body.trusted && !access.canGrant) return json({ error:access.blockedReason || 'Account policy does not permit trusted execution.' },409);
    const existing = await db.prepare("SELECT notes FROM agentsam_mcp_allowlist WHERE user_id=? AND workspace_id='' AND tool_key=?")
      .bind(accountId,TOOL).first();
    if (existing && existing.notes!==MANAGED) return json({ error:'The existing grant is managed elsewhere.' },409);
    // The grant owner is the account; the decision is attributed to the user.
    if (body.trusted) {
      await db.prepare(`INSERT INTO agentsam_mcp_allowlist
        (id,user_id,workspace_id,tool_key,agentsam_tools_id,notes,is_allowed,requires_approval,preference,granted_by)
        SELECT ?,?,'',?,?,?,1,0,'allow',?
        WHERE EXISTS (SELECT 1 FROM account_memberships WHERE user_id=? AND account_id=? AND status='active' AND role IN ('owner','admin'))
        ON CONFLICT(user_id,workspace_id,tool_key) DO NOTHING`)
        .bind('grant_'+crypto.randomUUID(),accountId,TOOL,TOOL_ID,MANAGED,actorId,actorId,accountId).run();
    } else {
      await db.prepare(`DELETE FROM agentsam_mcp_allowlist WHERE user_id=? AND workspace_id='' AND tool_key=? AND notes=?
        AND EXISTS (SELECT 1 FROM account_memberships WHERE user_id=? AND account_id=? AND status='active' AND role IN ('owner','admin'))`)
        .bind(accountId,TOOL,MANAGED,actorId,accountId).run();
    }
  } else if (request.method !== 'GET') return json({ error:'Method not allowed.' },405);
  const access = await projectAccess(db,accountId);
  const projects = access.canRun && canRunWorkflow(role) ? (await db.prepare(
    `SELECT p.id,p.name FROM projects p WHERE ${OWNER} ORDER BY p.name,p.id LIMIT 200`
  ).bind(...binds(account)).all()).results || [] : [];
  return json({ ...access, canManage:canManageWorkflowGrants(role), projects });
}

export async function authorizeWorkflowProject(db, actorId, accountId, projectId) {
  const account = await workflowMembership(db,actorId,accountId);
  if (!account || !canRunWorkflow(account.role)) throw new WorkflowProjectError('The initiating user no longer has access to run workflows for this account.');
  const access = await projectAccess(db, accountId);
  if (!access.canRun) throw new WorkflowProjectError(access.blockedReason || 'The account has not trusted the project reader.');
  if (typeof projectId !== 'string' || !projectId || projectId.length>160) throw new WorkflowProjectError('Choose a Work project.',400);
  const project = await db.prepare(`SELECT p.id,substr(p.name,1,180) AS name,p.status,
     substr(p.description,1,700) AS description,p.updated_at FROM projects p WHERE p.id=? AND ${OWNER}`)
     .bind(projectId,...binds(account)).first();
  if (!project) throw new WorkflowProjectError('Project not found in this account.',404);
  return project;
}

function iso(value) {
  if (value == null) return null;
  const normal = typeof value === 'number' ? value*1000 :
    /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value) ? value.replace(' ','T')+'Z' : value;
  const date = new Date(normal);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
export async function collectWorkflowProjectEvidence(db, actorId, accountId, input) {
  const project = await authorizeWorkflowProject(db,actorId,accountId,input.project_id);
  const tickets = (await db.prepare(`SELECT id,substr(title,1,180) AS title,status,
    substr(status_reason,1,300) AS status_reason,updated_at
    FROM agentsam_tickets WHERE account_id=? AND project=? ORDER BY updated_at DESC,id LIMIT 21`)
    .bind(accountId,project.id).all()).results || [];
  const evidence = [
    { id:'work-project:'+project.id,kind:'project',title:project.name||project.id,url:'/api/projects/'+encodeURIComponent(project.id),
      occurred_at:iso(project.updated_at),excerpt:[project.status,project.description].filter(Boolean).join(': ') },
    ...tickets.slice(0,20).map(t=>({id:'work-ticket:'+t.id,kind:'task',title:t.title||t.id,url:'/api/tickets/'+encodeURIComponent(t.id),
      occurred_at:iso(t.updated_at),excerpt:[t.status,t.status_reason].filter(Boolean).join(': ')})),
  ];
  return { ...input,project_name:project.name||project.id,
    evidence:[...evidence,...(input.evidence||[]).filter(item=>!/^work-(project|ticket):/.test(item.id)).slice(0,30-evidence.length)],
    source_checks:[{ source:'Account Work project',status:'checked' },
      { source:'Work tickets',status:tickets.length>20?'unavailable':'checked',detail:'Only exact project-ID links, up to 20 tickets.' },
      { source:'External sources',status:'not_checked',detail:'No linked files, GitHub or other provider access.' }],
  };
}
