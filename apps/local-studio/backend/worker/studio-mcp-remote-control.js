/**
 * Account-scoped read surface for AgentSam Remote Control MCP.
 *
 * This module deliberately exposes a compact set of domain tools rather than
 * mirroring every registered SDK tool into an MCP tools/list response.
 * Every query is scoped by the account resolved from the OAuth bearer token.
 * No credential material, private endpoint URLs, or raw vault references leave
 * this boundary.
 */

export const REMOTE_CONTROL_SCOPE_CATALOG = Object.freeze([
  {
    key: 'platform.read',
    label: 'Account and integration overview',
    description: 'Read account-level overview, installed integrations and the available tool catalog.',
    readOnly: true,
    defaultEnabled: true,
  },
  {
    key: 'platform.audit',
    label: 'Pending approvals',
    description: 'Read pending approval requests and their review status.',
    readOnly: true,
    defaultEnabled: true,
  },
  {
    key: 'agent.read',
    label: 'Agent activity',
    description: 'Read recent agent execution activity for this account.',
    readOnly: true,
    defaultEnabled: true,
  },
  {
    key: 'workflow.read',
    label: 'Workflows and run history',
    description: 'Read account-owned workflow definitions, graph structure and execution history.',
    readOnly: true,
    defaultEnabled: true,
  },
  {
    key: 'work.project.read',
    label: 'Projects',
    description: 'Read projects owned by this account.',
    readOnly: true,
    defaultEnabled: true,
  },
  {
    key: 'terminal.read',
    label: 'Connected machines',
    description: 'Read registered machine and connection status. This does not execute commands.',
    readOnly: true,
    defaultEnabled: true,
  },
  {
    key: 'mcp.servers.read',
    label: 'MCP connections',
    description: 'View this account’s connected MCP servers and their health.',
    readOnly: true,
    defaultEnabled: true,
  },
  {
    key: 'mcp.servers.write',
    label: 'Manage MCP connections',
    description: 'Add or remove MCP server connections for this account.',
    readOnly: false,
    defaultEnabled: false,
  },
]);

export const REMOTE_CONTROL_SCOPES = Object.freeze(
  REMOTE_CONTROL_SCOPE_CATALOG.map((scope) => scope.key),
);
export const REMOTE_CONTROL_READ_ONLY_SCOPES = Object.freeze(
  REMOTE_CONTROL_SCOPE_CATALOG.filter((scope) => scope.readOnly).map((scope) => scope.key),
);
export const REMOTE_CONTROL_DEFAULT_SCOPES = Object.freeze(
  REMOTE_CONTROL_SCOPE_CATALOG.filter((scope) => scope.defaultEnabled).map((scope) => scope.key),
);
export const REMOTE_CONTROL_WRITE_SCOPES = Object.freeze(
  REMOTE_CONTROL_SCOPE_CATALOG.filter((scope) => !scope.readOnly).map((scope) => scope.key),
);

const objectSchema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const limitSchema = {
  type: 'integer',
  description: 'Maximum number of records to return (1–100). Defaults to 20.',
};

export const REMOTE_CONTROL_TOOLS = Object.freeze([
  {
    name: 'get_account_overview',
    scope: 'platform.read',
    description: 'Summarize the authenticated AgentSam account: project, workflow, agent-run, machine, plugin and pending-approval counts.',
    inputSchema: objectSchema(),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_agent_runs',
    scope: 'agent.read',
    description: 'List recent AgentSam agent runs belonging to the authenticated account. Returns execution status and usage summaries, not private prompts or message content.',
    inputSchema: objectSchema({
      status: { type: 'string', enum: ['queued', 'running', 'completed', 'failed', 'partial', 'cancelled'] },
      limit: limitSchema,
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_projects',
    scope: 'work.project.read',
    description: 'List projects owned by the authenticated account. Project ownership is resolved by projects.account_id.',
    inputSchema: objectSchema({
      status: { type: 'string', enum: ['discovery', 'design', 'development', 'qa', 'staging', 'production', 'maintenance', 'archived'] },
      limit: limitSchema,
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_project',
    scope: 'work.project.read',
    description: 'Read one project owned by the authenticated account.',
    inputSchema: objectSchema({ project_id: { type: 'string' } }, ['project_id']),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_workflows',
    scope: 'workflow.read',
    description: 'List account-owned AgentSam workflows, including their lifecycle and revision.',
    inputSchema: objectSchema({
      lifecycle: { type: 'string', enum: ['draft', 'active', 'disabled', 'retired'] },
      limit: limitSchema,
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_workflow',
    scope: 'workflow.read',
    description: 'Read the safe structural outline of one account-owned workflow: steps, connections, capability references and schemas. Private node configuration and prompts are not returned.',
    inputSchema: objectSchema({ workflow_id: { type: 'string' } }, ['workflow_id']),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_workflow_runs',
    scope: 'workflow.read',
    description: 'List recent execution receipts for workflows owned by the authenticated account.',
    inputSchema: objectSchema({
      workflow_id: { type: 'string' },
      status: { type: 'string', enum: ['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'timed_out'] },
      limit: limitSchema,
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_machines',
    scope: 'terminal.read',
    description: 'List this account’s registered machines and safe connection-health metadata. Does not expose credentials, tunnel tokens, private endpoint URLs or execute shell commands.',
    inputSchema: objectSchema({ limit: limitSchema }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_pending_approvals',
    scope: 'platform.audit',
    description: 'List pending approval requests for this account. This tool cannot approve or reject them.',
    inputSchema: objectSchema({ limit: limitSchema }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_plugins',
    scope: 'platform.read',
    description: 'List this account’s installed integrations and their setup and health states, without returning stored credentials.',
    inputSchema: objectSchema({
      kind: { type: 'string', enum: ['mcp', 'api', 'oauth', 'native', 'webhook', 'database', 'storage', 'ai'] },
      limit: limitSchema,
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'search_tools',
    scope: 'platform.read',
    description: 'Search the account-visible AgentSam tool catalog by name, domain or description. Returns tool metadata only; it does not invoke tools.',
    inputSchema: objectSchema({
      query: { type: 'string', minLength: 2, maxLength: 100 },
      domain: { type: 'string', maxLength: 80 },
      limit: limitSchema,
    }, ['query']),
    annotations: { readOnlyHint: true },
  },
]);

export async function ensureRemoteControlCapabilities(db) {
  if (!db?.prepare) throw new Error('remote_control_capability_registry_unavailable');
  await db.prepare(`INSERT INTO agentsam_capabilities
    (capability_key,domain,verb,description,is_mutating,is_active)
    VALUES ('terminal.read','terminal','read','Read registered machine and terminal connection status.',0,1)
    ON CONFLICT(capability_key) DO UPDATE SET
      domain='terminal',verb='read',
      description='Read registered machine and terminal connection status.',
      is_mutating=0,is_active=1,updated_at=unixepoch()`).run();
}

function boundedLimit(value, fallback = 20) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(100, Math.max(1, parsed));
}

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function decodeJson(value, fallback = {}) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function requireAccount(accountId) {
  const value = clean(accountId, 128);
  if (!value) throw new Error('account_scope_required');
  return value;
}

export async function runRemoteControlTool(name, args = {}, env, accountId) {
  const db = env?.DB;
  if (!db?.prepare) throw new Error('database_unavailable');
  const owner = requireAccount(accountId);
  const limit = boundedLimit(args.limit);

  switch (name) {
    case 'get_account_overview': {
      const [projects, workflows, agentRuns, machines, plugins, approvals] = await Promise.all([
        db.prepare('SELECT COUNT(*) AS count FROM projects WHERE account_id=?').bind(owner).first(),
        db.prepare("SELECT COUNT(*) AS count FROM agentsam_workflows WHERE scope_type='account' AND account_id=?").bind(owner).first(),
        db.prepare('SELECT COUNT(*) AS count FROM agentsam_agent_run WHERE account_id=?').bind(owner).first(),
        db.prepare("SELECT COUNT(*) AS count FROM terminal_instances WHERE account_id=? AND status<>'deleting'").bind(owner).first(),
        db.prepare('SELECT COUNT(*) AS count FROM agentsam_plugin_installations WHERE account_id=? AND enabled=1').bind(owner).first(),
        db.prepare("SELECT COUNT(*) AS count FROM agentsam_approval_queue WHERE account_id=? AND status='pending'").bind(owner).first(),
      ]);
      return {
        account_id: owner,
        counts: {
          projects: Number(projects?.count || 0),
          workflows: Number(workflows?.count || 0),
          agent_runs: Number(agentRuns?.count || 0),
          machines: Number(machines?.count || 0),
          installed_plugins: Number(plugins?.count || 0),
          pending_approvals: Number(approvals?.count || 0),
        },
      };
    }
    case 'list_agent_runs': {
      const status = clean(args.status, 24);
      const allowed = new Set(['queued', 'running', 'completed', 'failed', 'partial', 'cancelled']);
      if (status && !allowed.has(status)) throw new Error('agent_run_status_invalid');
      const result = await db.prepare(`SELECT id,mode,status,source_client,surface,model_key,
          created_at_unix,started_at_unix,completed_at_unix,latency_ms,
          model_call_count,tool_call_count,input_tokens,output_tokens,cost_usd,error_code
        FROM agentsam_agent_run
        WHERE account_id=? AND (?='' OR status=?)
        ORDER BY created_at_unix DESC LIMIT ?`)
        .bind(owner, status, status, limit).all();
      return { runs: result?.results || [] };
    }
    case 'list_projects': {
      const status = clean(args.status, 24);
      const allowed = new Set(['discovery', 'design', 'development', 'qa', 'staging', 'production', 'maintenance', 'archived']);
      if (status && !allowed.has(status)) throw new Error('project_status_invalid');
      const result = await db.prepare(`SELECT id,name,description,project_type,status,priority,
          launch_date,created_at,updated_at
        FROM projects WHERE account_id=? AND (?='' OR status=?)
        ORDER BY updated_at DESC LIMIT ?`)
        .bind(owner, status, status, limit).all();
      return { projects: result?.results || [] };
    }
    case 'get_project': {
      const projectId = clean(args.project_id, 128);
      if (!projectId) throw new Error('project_id_required');
      const project = await db.prepare(`SELECT id,name,description,client_name,project_type,status,
          tech_stack,design_system_version,launch_date,priority,created_at,updated_at
        FROM projects WHERE id=? AND account_id=? LIMIT 1`)
        .bind(projectId, owner).first();
      if (!project) throw new Error('project_not_found');
      return { project };
    }
    case 'list_workflows': {
      const lifecycle = clean(args.lifecycle, 24);
      const allowed = new Set(['draft', 'active', 'disabled', 'retired']);
      if (lifecycle && !allowed.has(lifecycle)) throw new Error('workflow_lifecycle_invalid');
      const result = await db.prepare(`SELECT id,workflow_key,revision,display_name,description,
          lifecycle,project_id,created_at,updated_at
        FROM agentsam_workflows
        WHERE scope_type='account' AND account_id=? AND (?='' OR lifecycle=?)
        ORDER BY updated_at DESC LIMIT ?`)
        .bind(owner, lifecycle, lifecycle, limit).all();
      return { workflows: result?.results || [] };
    }
    case 'get_workflow': {
      const workflowId = clean(args.workflow_id, 128);
      if (!workflowId) throw new Error('workflow_id_required');
      const workflow = await db.prepare(`SELECT id,workflow_key,revision,display_name,description,
          lifecycle,project_id,entry_node_key,input_schema_json,output_schema_json,created_at,updated_at
        FROM agentsam_workflows
        WHERE id=? AND scope_type='account' AND account_id=? LIMIT 1`)
        .bind(workflowId, owner).first();
      if (!workflow) throw new Error('workflow_not_found');
      const [nodeResult, edgeResult] = await Promise.all([
        db.prepare(`SELECT node_key,node_kind,title,description,resolution_mode,capability_key,
            pinned_tool_id,timeout_ms
          FROM agentsam_workflow_nodes WHERE workflow_id=? ORDER BY rowid`).bind(workflowId).all(),
        db.prepare(`SELECT from_node_key,to_node_key,condition_type,priority,is_fallback
          FROM agentsam_workflow_edges WHERE workflow_id=? ORDER BY rowid`).bind(workflowId).all(),
      ]);
      return {
        workflow: {
          ...workflow,
          input_schema: decodeJson(workflow.input_schema_json),
          output_schema: decodeJson(workflow.output_schema_json),
          input_schema_json: undefined,
          output_schema_json: undefined,
          nodes: nodeResult?.results || [],
          connections: edgeResult?.results || [],
        },
      };
    }
    case 'list_workflow_runs': {
      const workflowId = clean(args.workflow_id, 128);
      const status = clean(args.status, 24);
      const allowed = new Set(['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'timed_out']);
      if (status && !allowed.has(status)) throw new Error('workflow_run_status_invalid');
      const result = await db.prepare(`SELECT r.id,r.workflow_id,w.display_name AS workflow_name,
          r.project_id,r.status,r.waiting_reason,r.trigger_kind,r.created_at,r.started_at,
          r.completed_at,json_extract(r.error_json,'$.code') AS error_code
        FROM agentsam_workflow_runs r
        JOIN agentsam_workflows w ON w.id=r.workflow_id AND w.scope_type='account' AND w.account_id=?
        WHERE r.account_id=? AND (?='' OR r.workflow_id=?) AND (?='' OR r.status=?)
        ORDER BY r.created_at DESC LIMIT ?`)
        .bind(owner, owner, workflowId, workflowId, status, status, limit).all();
      return { runs: result?.results || [] };
    }
    case 'list_machines': {
      const result = await db.prepare(`SELECT i.id,i.name,i.provider,i.substrate,i.provider_product,
          i.lifecycle,i.hostname,i.platform,i.arch,i.hw_model,i.status,i.expires_at,
          i.last_seen_at,i.created_at,i.updated_at,
          c.id AS connection_id,c.name AS connection_name,c.runtime_adapter,c.transport,
          c.auth_mode,c.is_default,c.health_status AS connection_health,c.health_checked_at
        FROM terminal_instances i
        LEFT JOIN terminal_connections c ON c.account_id=i.account_id AND c.instance_id=i.id AND c.is_active=1
        WHERE i.account_id=? ORDER BY i.updated_at DESC,c.priority ASC LIMIT ?`)
        .bind(owner, limit).all();
      return { machines: result?.results || [] };
    }
    case 'list_pending_approvals': {
      const result = await db.prepare(`SELECT id,approval_type,risk_level,status,action_summary,
          workflow_key,tool_name,tool_key,capability_key,workflow_run_id,created_at,expires_at
        FROM agentsam_approval_queue
        WHERE account_id=? AND status='pending'
        ORDER BY created_at DESC LIMIT ?`)
        .bind(owner, limit).all();
      return { approvals: result?.results || [] };
    }
    case 'list_plugins': {
      const kind = clean(args.kind, 24);
      const allowed = new Set(['mcp', 'api', 'oauth', 'native', 'webhook', 'database', 'storage', 'ai']);
      if (kind && !allowed.has(kind)) throw new Error('plugin_kind_invalid');
      const result = await db.prepare(`SELECT p.id AS plugin_id,p.plugin_key,p.display_name,p.provider_key,
          p.plugin_kind,p.category,p.endpoint_url,i.instance_key,i.enabled,i.setup_status,
          i.health_status,i.last_health_at,i.last_error_code
        FROM agentsam_plugin_installations i
        JOIN agentsam_plugins p ON p.id=i.plugin_id
        WHERE i.account_id=? AND (?='' OR p.plugin_kind=?)
        ORDER BY p.sort_priority,p.display_name LIMIT ?`)
        .bind(owner, kind, kind, limit).all();
      return { plugins: result?.results || [] };
    }
    case 'search_tools': {
      const query = clean(args.query, 100).toLowerCase();
      const domain = clean(args.domain, 80);
      if (query.length < 2) throw new Error('tool_search_query_too_short');
      const like = '%' + query.replace(/[\\%_]/g, '\\$&') + '%';
      const domainLike = domain ? domain : '';
      const result = await db.prepare(`SELECT tool_key,display_name,description,tool_category,domain,
          capability_key,risk_level,requires_approval,connector_access_class,dispatch_target
        FROM agentsam_tools
        WHERE is_active=1 AND is_degraded=0 AND oauth_visible=1
          AND (account_id IS NULL OR account_id=?)
          AND (?='' OR domain=?)
          AND (LOWER(tool_key) LIKE ? ESCAPE '\\' OR LOWER(display_name) LIKE ? ESCAPE '\\'
            OR LOWER(COALESCE(description,'')) LIKE ? ESCAPE '\\'
            OR LOWER(COALESCE(tool_category,'')) LIKE ? ESCAPE '\\')
        ORDER BY COALESCE(connector_priority,999),sort_priority,tool_key LIMIT ?`)
        .bind(owner, domainLike, domainLike, like, like, like, like, limit).all();
      return { tools: result?.results || [], invoked: false };
    }
    default:
      throw Object.assign(new Error('unknown_tool'), { rpc: -32602 });
  }
}
