import { accountPolicyFor, evaluateAccountToolPolicy } from './account-policy.js';
import { canRunWorkflow, workflowMembership } from './workflow-account.js';

const TOOL_ID = 'ast_work_project_context_read';
const TOOL = 'work_project_context_read';
const CAPABILITY = 'work.project.read';
export const isProjectCatchUp = graph => graph.workflowKey === 'project.catch_up' || graph.metadata?.templateId === 'project-catch-up';
const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

export class WorkflowProjectError extends Error {
  constructor(message, status = 403) { super(message); this.status = status; }
}

async function toolDefinition(db) {
  return db.prepare(
    "SELECT t.id,t.tool_key,p.risk_level,p.connector_access_class " +
    "FROM agentsam_tools t JOIN agentsam_tool_policy p ON p.tool_id=t.id " +
    "JOIN agentsam_tool_capabilities m ON m.tool_id=t.id AND m.is_primary=1 AND m.requirement_type='required' " +
    "JOIN agentsam_capabilities c ON c.capability_key=m.capability_key " +
    "WHERE t.id=? AND t.tool_key=? AND t.handler_key=? AND t.capability_key=? " +
    "AND t.handler_type='workflow' AND t.account_id IS NULL AND t.plugin_id IS NULL AND t.plugin_key IS NULL " +
    "AND t.is_active=1 AND t.is_degraded=0 AND t.risk_level='low' AND p.risk_level='low' AND p.connector_access_class='read' " +
    "AND t.dispatch_target='internal' AND p.dispatch_target='internal' " +
    "AND t.oauth_visible=0 AND p.oauth_visible=0 AND t.connector_visible=0 AND p.connector_visible=0 " +
    "AND c.capability_key=? AND c.is_active=1 AND c.is_mutating=0 " +
    "AND (SELECT count(*) FROM agentsam_tool_capabilities r WHERE r.tool_id=t.id)=1"
  ).bind(TOOL_ID, TOOL, TOOL, CAPABILITY, CAPABILITY).first();
}

async function projectAccess(db, accountId) {
  const [tool, policy] = await Promise.all([
    toolDefinition(db),
    accountPolicyFor(db, accountId),
  ]);
  const ready = Boolean(tool && tool.risk_level === 'low' && tool.connector_access_class === 'read' && policy);
  const decision = ready ? evaluateAccountToolPolicy(policy, tool) : null;
  // Project ownership/membership and account policy are the authority. No
  // per-tool trust row or second allowlist is needed for this read-only action.
  const policyAllowsRun = decision?.allowed === true
    && Number(policy.network_enabled) !== 0
    && policy.max_cost_per_call_usd == null
    && policy.max_cost_per_session_usd == null;
  const canRun = policyAllowsRun && !decision.needsApproval;
  return {
    ready,
    canRun,
    blockedReason: !ready ? 'Project-read catalog or account policy unavailable.'
      : !policyAllowsRun ? 'Account policy blocks this action.'
      : decision.needsApproval ? 'Account approval mode is set to ask; switch it to automatic to run this workflow.'
      : null,
  };
}

// Project ownership is canonical on projects.account_id. Membership is checked
// separately by workflowScope; legacy user/tenant fields are never auth fallbacks.
export async function listAccountProjects(db, accountId) {
  const result = await db.prepare(
    'SELECT p.id,p.name FROM projects p WHERE p.account_id=? ORDER BY p.name,p.id LIMIT 200'
  ).bind(accountId).all();
  return result?.results || [];
}

export async function getAccountProject(db, accountId, projectId) {
  return db.prepare(
    'SELECT p.id,substr(p.name,1,180) AS name,p.status,substr(p.description,1,700) AS description,p.updated_at ' +
    'FROM projects p WHERE p.id=? AND p.account_id=?'
  ).bind(projectId, accountId).first();
}

export async function workflowProjectSettings(request, db, account) {
  const { accountId, role } = account;
  if (request.method !== 'GET') {
    return json({ error: 'Per-tool trust settings are retired; access follows account policy and project ownership.' }, 405);
  }
  const access = await projectAccess(db, accountId);
  const projects = access.canRun && canRunWorkflow(role) ? await listAccountProjects(db, accountId) : [];
  return json({ ...access, projects });
}

export async function authorizeWorkflowProject(db, actorId, accountId, projectId) {
  const account = await workflowMembership(db, actorId, accountId);
  if (!account || !canRunWorkflow(account.role)) {
    throw new WorkflowProjectError('The initiating user no longer has access to run workflows for this account.');
  }
  const access = await projectAccess(db, accountId);
  if (!access.canRun) throw new WorkflowProjectError(access.blockedReason || 'Account policy does not permit project context reads.');
  if (typeof projectId !== 'string' || !projectId || projectId.length > 160) {
    throw new WorkflowProjectError('Choose a Work project.', 400);
  }
  const project = await getAccountProject(db, accountId, projectId);
  if (!project) throw new WorkflowProjectError('Project not found in this account.', 404);
  return project;
}

function iso(value) {
  if (value == null) return null;
  const isSqlTimestamp = typeof value === 'string' && value.length === 19 && value[4] === '-' && value[7] === '-' && value[10] === ' ';
  const normal = typeof value === 'number' ? value * 1000
    : isSqlTimestamp ? value.replace(' ', 'T') + 'Z' : value;
  const date = new Date(normal);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export async function collectWorkflowProjectEvidence(db, actorId, accountId, input) {
  const project = await authorizeWorkflowProject(db, actorId, accountId, input.project_id);
  const tickets = (await db.prepare(
    "SELECT id,substr(title,1,180) AS title,status,substr(status_reason,1,300) AS status_reason,updated_at " +
    "FROM agentsam_tickets WHERE account_id=? AND project=? ORDER BY updated_at DESC,id LIMIT 21"
  ).bind(accountId, project.id).all()).results || [];
  const evidence = [
    {
      id: 'work-project:' + project.id, kind: 'project', title: project.name || project.id,
      url: '/api/projects/' + encodeURIComponent(project.id), occurred_at: iso(project.updated_at),
      excerpt: [project.status, project.description].filter(Boolean).join(': '),
    },
    ...tickets.slice(0, 20).map(t => ({
      id: 'work-ticket:' + t.id, kind: 'task', title: t.title || t.id,
      url: '/api/tickets/' + encodeURIComponent(t.id), occurred_at: iso(t.updated_at),
      excerpt: [t.status, t.status_reason].filter(Boolean).join(': '),
    })),
  ];
  return {
    ...input,
    project_name: project.name || project.id,
    evidence: [
      ...evidence,
      ...(input.evidence || []).filter(item => !/^work-(project|ticket):/.test(item.id)).slice(0, 30 - evidence.length),
    ],
    source_checks: [
      { source: 'Account Work project', status: 'checked' },
      { source: 'Work tickets', status: tickets.length > 20 ? 'unavailable' : 'checked', detail: 'Only exact project-ID links, up to 20 tickets.' },
      { source: 'External sources', status: 'not_checked', detail: 'No linked files, GitHub or other provider access.' },
    ],
  };
}
