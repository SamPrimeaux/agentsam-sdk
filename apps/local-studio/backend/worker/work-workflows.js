import { workflowScope, canEditWorkflow, canRunWorkflow, canManageWorkflowGrants, WORKFLOW_ACCOUNT_HEADER } from './workflow-account.js';
import { getAccountProject, workflowProjectSettings } from './workflow-project-access.js';
import { handleWorkflowRuntimeRequest, isWorkflowRuntimeRequest } from './work-workflow-runtime.js';
import { listWorkflowActionCatalog } from './workflow-action-runtime.js';

const PATH = "/api/work/workflows";
const MAX_BODY_BYTES = 512 * 1024;
const WORKFLOW_ID = /^wf_[a-zA-Z0-9_-]{8,80}$/;
const NODE_KINDS = new Set(["action", "agent", "branch", "approval", "parallel", "join", "output"]);
const EDGE_CONDITIONS = new Set(["always", "status", "field", "branch"]);

class WorkflowRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clean(value) {
  return value == null ? "" : String(value).trim();
}

function jsonObject(value) {
  return isRecord(value) ? value : {};
}

function encode(value) {
  return JSON.stringify(value ?? {});
}

function decode(value, fallback = {}) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function decodeUi(value) {
  const parsed = decode(value);
  if (!isRecord(parsed)) return {};
  const { __write_token: _writeToken, ...ui } = parsed;
  return ui;
}

function fail(message = "Invalid workflow draft.") {
  throw new WorkflowRequestError(400, message);
}

function normalizeGraph(input) {
  if (!isRecord(input) || !WORKFLOW_ID.test(clean(input.id))) fail();
  if (!Number.isSafeInteger(input.revision) || input.revision < 0) fail();
  const displayName = clean(input.displayName);
  if (!displayName || displayName.length > 160) fail("Workflow names must be between 1 and 160 characters.");
  if (!Array.isArray(input.nodes) || input.nodes.length > 120 || !Array.isArray(input.edges) || input.edges.length > 400) fail();

  const nodeKeys = new Set();
  const nodes = input.nodes.map((value) => {
    if (!isRecord(value)) fail("A workflow node is invalid.");
    const nodeKey = clean(value.nodeKey);
    const title = clean(value.title);
    const kind = clean(value.kind);
    if (!nodeKey || nodeKey.length > 128 || nodeKeys.has(nodeKey) || !title || title.length > 160 || !NODE_KINDS.has(kind)) {
      fail("A workflow node has an invalid key, title, or kind.");
    }
    nodeKeys.add(nodeKey);

    const resolutionMode = clean(value.resolutionMode) || null;
    const capabilityKey = clean(value.capabilityKey) || null;
    const pinnedToolId = clean(value.pinnedToolId) || null;
    if (kind === "action") {
      const routed = resolutionMode === "routed" && Boolean(capabilityKey) && !pinnedToolId;
      const pinned = resolutionMode === "pinned" && Boolean(pinnedToolId);
      if (!routed && !pinned) fail("Action nodes need a valid routed capability or pinned tool.");
    } else if (resolutionMode || capabilityKey || pinnedToolId) {
      fail("Only action nodes can define capability or tool resolution.");
    }

    const timeoutMs = value.timeoutMs == null ? null : value.timeoutMs;
    if (timeoutMs !== null && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)) fail("Node timeouts must be positive integers.");
    const description = value.description == null ? null : String(value.description);
    if (description && description.length > 4000) fail("Workflow node descriptions are too long.");

    return {
      nodeKey, kind, title, description, resolutionMode, capabilityKey, pinnedToolId,
      agentProfileId: clean(value.agentProfileId) || null,
      config: jsonObject(value.config),
      inputSchema: jsonObject(value.inputSchema),
      outputSchema: jsonObject(value.outputSchema),
      retryPolicy: jsonObject(value.retryPolicy),
      timeoutMs,
      ui: jsonObject(value.ui),
    };
  });

  const entryNodeKey = clean(input.entryNodeKey) || null;
  if (entryNodeKey && !nodeKeys.has(entryNodeKey)) fail("The workflow entry node does not exist.");

  const edgeKeys = new Set();
  const edges = input.edges.map((value) => {
    if (!isRecord(value)) fail("A workflow connection is invalid.");
    const fromNodeKey = clean(value.fromNodeKey);
    const toNodeKey = clean(value.toNodeKey);
    const conditionType = clean(value.conditionType);
    const priority = value.priority == null ? 0 : value.priority;
    if (!nodeKeys.has(fromNodeKey) || !nodeKeys.has(toNodeKey) || fromNodeKey === toNodeKey
        || !EDGE_CONDITIONS.has(conditionType) || !Number.isSafeInteger(priority)) {
      fail("A workflow connection has invalid endpoints or conditions.");
    }
    const key = JSON.stringify([fromNodeKey, toNodeKey, conditionType, priority]);
    if (edgeKeys.has(key)) fail("Duplicate workflow connections are not allowed.");
    edgeKeys.add(key);
    return {
      fromNodeKey, toNodeKey, conditionType,
      condition: jsonObject(value.condition),
      priority,
      isFallback: Boolean(value.isFallback),
      ui: jsonObject(value.ui),
    };
  });

  const description = input.description == null ? null : String(input.description);
  if (description && description.length > 4000) fail("Workflow descriptions are too long.");
  if (input.projectId !== undefined && input.projectId !== null && typeof input.projectId !== "string") {
    fail("Choose a valid project for this workflow.");
  }
  const projectId = input.projectId === undefined ? undefined : input.projectId == null ? null : clean(input.projectId);
  if (projectId !== undefined && projectId !== null && (!projectId || projectId.length > 128)) {
    fail("Choose a valid project for this workflow.");
  }
  const workflowKey = clean(input.workflowKey) || clean(input.id);
  if (workflowKey.length > 160) fail("Workflow keys are too long.");

  return {
    id: clean(input.id), workflowKey, revision: input.revision, displayName, description, projectId,
    entryNodeKey,
    inputSchema: jsonObject(input.inputSchema),
    outputSchema: jsonObject(input.outputSchema),
    metadata: jsonObject(input.metadata),
    ui: jsonObject(input.ui),
    nodes, edges,
  };
}

async function readGraph(request) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > MAX_BODY_BYTES) throw new WorkflowRequestError(413, "Workflow draft is too large.");
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) throw new WorkflowRequestError(413, "Workflow draft is too large.");
  let input;
  try {
    input = JSON.parse(raw || "{}");
  } catch {
    throw new WorkflowRequestError(400, "Invalid workflow JSON.");
  }
  return normalizeGraph(input);
}

function mapNode(row) {
  return {
    id: row.id,
    nodeKey: row.node_key,
    kind: row.node_kind,
    title: row.title,
    description: row.description,
    resolutionMode: row.resolution_mode,
    capabilityKey: row.capability_key,
    pinnedToolId: row.pinned_tool_id,
    agentProfileId: row.agent_profile_id,
    config: decode(row.config_json),
    inputSchema: decode(row.input_schema_json),
    outputSchema: decode(row.output_schema_json),
    retryPolicy: decode(row.retry_policy_json),
    timeoutMs: row.timeout_ms == null ? null : Number(row.timeout_ms),
    ui: decode(row.ui_json),
  };
}

function mapEdge(row) {
  return {
    id: row.id,
    fromNodeKey: row.from_node_key,
    toNodeKey: row.to_node_key,
    conditionType: row.condition_type,
    condition: decode(row.condition_json),
    priority: Number(row.priority || 0),
    isFallback: Boolean(row.is_fallback),
    ui: decode(row.ui_json),
  };
}

async function listWorkflows(db, accountId, { all = false, id = null, projectId = null } = {}) {
  if (projectId && !(await getAccountProject(db, accountId, projectId))) {
    throw new WorkflowRequestError(404, "Project not found in this account.");
  }
  const result = await db.prepare(
    "SELECT * FROM agentsam_workflows WHERE scope_type='account' AND account_id=? AND (?=1 OR lifecycle='draft') AND (? IS NULL OR id=?) AND (? IS NULL OR project_id=?) ORDER BY updated_at DESC, rowid DESC",
  ).bind(accountId, all ? 1 : 0, id, id, projectId, projectId).all();
  const rows = result?.results || [];
  return Promise.all(rows.map(async (row) => {
    const [nodeResult, edgeResult] = await Promise.all([
      db.prepare("SELECT * FROM agentsam_workflow_nodes WHERE workflow_id=? ORDER BY rowid").bind(row.id).all(),
      db.prepare("SELECT * FROM agentsam_workflow_edges WHERE workflow_id=? ORDER BY rowid").bind(row.id).all(),
    ]);
    return {
      id: row.id,
      workflowKey: row.workflow_key,
      revision: Number(row.revision),
      scopeType: row.scope_type,
      accountId: row.account_id,
      projectId: row.project_id || null,
      displayName: row.display_name,
      description: row.description,
      lifecycle: row.lifecycle,
      updatedAt: Number(row.updated_at),
      entryNodeKey: row.entry_node_key,
      inputSchema: decode(row.input_schema_json),
      outputSchema: decode(row.output_schema_json),
      metadata: decode(row.metadata_json),
      ui: decodeUi(row.ui_json),
      nodes: (nodeResult?.results || []).map(mapNode),
      edges: (edgeResult?.results || []).map(mapEdge),
    };
  }));
}

export async function loadAccountWorkflow(db, accountId, id) {
  if (!accountId || !id) return null;
  return (await listWorkflows(db, accountId, { all: true, id }))[0] || null;
}

function newRowId(prefix) {
  return prefix + crypto.randomUUID().replaceAll("-", "");
}

async function saveWorkflow(db, accountId, graph) {
  const current = await db.prepare(
    "SELECT revision, scope_type, account_id, lifecycle, project_id FROM agentsam_workflows WHERE id=?",
  ).bind(graph.id).first();
  const projectId = graph.projectId === undefined ? (current?.project_id || null) : graph.projectId;
  if (projectId && !(await getAccountProject(db, accountId, projectId))) {
    throw new WorkflowRequestError(404, "Project not found in this account.");
  }

  if (current) {
    if (current.scope_type !== "account" || current.account_id !== accountId
        || current.lifecycle !== "draft" || Number(current.revision) !== graph.revision) {
      throw new WorkflowRequestError(409, "This draft changed in another window. Reload before saving.");
    }
  } else if (graph.revision !== 0) {
    throw new WorkflowRequestError(409, "This workflow draft no longer exists. Reload before saving.");
  }

  const [oldNodeResult, oldEdgeResult] = current ? await Promise.all([
    db.prepare(
      "SELECT n.id, n.node_key FROM agentsam_workflow_nodes n JOIN agentsam_workflows w ON w.id=n.workflow_id WHERE n.workflow_id=? AND w.scope_type='account' AND w.account_id=? AND w.lifecycle='draft'",
    ).bind(graph.id, accountId).all(),
    db.prepare(
      "SELECT e.id, e.from_node_key, e.to_node_key, e.condition_type, e.priority FROM agentsam_workflow_edges e JOIN agentsam_workflows w ON w.id=e.workflow_id WHERE e.workflow_id=? AND w.scope_type='account' AND w.account_id=? AND w.lifecycle='draft'",
    ).bind(graph.id, accountId).all(),
  ]) : [{ results: [] }, { results: [] }];

  const oldNodeIds = new Map((oldNodeResult?.results || []).map((row) => [row.node_key, row.id]));
  const oldEdgeIds = new Map((oldEdgeResult?.results || []).map((row) => [
    JSON.stringify([row.from_node_key, row.to_node_key, row.condition_type, Number(row.priority || 0)]),
    row.id,
  ]));

  const nodes = graph.nodes.map((node) => ({
    ...node,
    id: oldNodeIds.get(node.nodeKey) || newRowId("wnode_"),
  }));
  const edges = graph.edges.map((edge) => ({
    ...edge,
    id: oldEdgeIds.get(JSON.stringify([edge.fromNodeKey, edge.toNodeKey, edge.conditionType, edge.priority])) || newRowId("wedge_"),
  }));
  const revision = current ? graph.revision + 1 : 1;
  const writeToken = crypto.randomUUID();
  const storedUi = { ...graph.ui, __write_token: writeToken };
  const gate = "EXISTS (SELECT 1 FROM agentsam_workflows WHERE id=? AND scope_type='account' AND account_id=? AND lifecycle='draft' AND revision=? AND json_extract(ui_json,'$.__write_token')=?)";

  const header = db.prepare(
    "INSERT INTO agentsam_workflows (id, workflow_key, revision, scope_type, account_id, project_id, display_name, description, entry_node_key, lifecycle, input_schema_json, output_schema_json, metadata_json, ui_json) " +
    "VALUES (?, ?, 1, 'account', ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET workflow_key=excluded.workflow_key, revision=agentsam_workflows.revision+1, project_id=excluded.project_id, display_name=excluded.display_name, description=excluded.description, entry_node_key=excluded.entry_node_key, input_schema_json=excluded.input_schema_json, output_schema_json=excluded.output_schema_json, metadata_json=excluded.metadata_json, ui_json=excluded.ui_json, updated_at=unixepoch() " +
    "WHERE agentsam_workflows.scope_type='account' AND agentsam_workflows.account_id=excluded.account_id AND agentsam_workflows.lifecycle='draft' AND agentsam_workflows.revision=?",
  ).bind(
    graph.id,
    graph.workflowKey,
    accountId,
    projectId,
    graph.displayName,
    graph.description,
    graph.entryNodeKey,
    encode(graph.inputSchema),
    encode(graph.outputSchema),
    encode(graph.metadata),
    encode(storedUi),
    graph.revision,
  );

  const nodeRows = nodes.map((node) => [
    node.id, graph.id, node.nodeKey, node.kind, node.title, node.description,
    node.resolutionMode, node.capabilityKey, node.pinnedToolId, node.agentProfileId,
    encode(node.config), encode(node.inputSchema), encode(node.outputSchema),
    encode(node.retryPolicy), node.timeoutMs, encode(node.ui),
  ]);
  const edgeRows = edges.map((edge) => [
    edge.id, graph.id, edge.fromNodeKey, edge.toNodeKey, edge.conditionType,
    encode(edge.condition), edge.priority, edge.isFallback ? 1 : 0, encode(edge.ui),
  ]);

  const nodeInsert = db.prepare(
    "INSERT INTO agentsam_workflow_nodes (id, workflow_id, node_key, node_kind, title, description, resolution_mode, capability_key, pinned_tool_id, agent_profile_id, config_json, input_schema_json, output_schema_json, retry_policy_json, timeout_ms, ui_json) " +
    "SELECT json_extract(item.value,'$[0]'), json_extract(item.value,'$[1]'), json_extract(item.value,'$[2]'), json_extract(item.value,'$[3]'), json_extract(item.value,'$[4]'), json_extract(item.value,'$[5]'), json_extract(item.value,'$[6]'), json_extract(item.value,'$[7]'), json_extract(item.value,'$[8]'), json_extract(item.value,'$[9]'), json_extract(item.value,'$[10]'), json_extract(item.value,'$[11]'), json_extract(item.value,'$[12]'), json_extract(item.value,'$[13]'), json_extract(item.value,'$[14]'), json_extract(item.value,'$[15]') " +
    "FROM json_each(?) AS item WHERE " + gate,
  ).bind(JSON.stringify(nodeRows), graph.id, accountId, revision, writeToken);

  const edgeInsert = db.prepare(
    "INSERT INTO agentsam_workflow_edges (id, workflow_id, from_node_key, to_node_key, condition_type, condition_json, priority, is_fallback, ui_json) " +
    "SELECT json_extract(item.value,'$[0]'), json_extract(item.value,'$[1]'), json_extract(item.value,'$[2]'), json_extract(item.value,'$[3]'), json_extract(item.value,'$[4]'), json_extract(item.value,'$[5]'), json_extract(item.value,'$[6]'), json_extract(item.value,'$[7]'), json_extract(item.value,'$[8]') " +
    "FROM json_each(?) AS item WHERE " + gate,
  ).bind(JSON.stringify(edgeRows), graph.id, accountId, revision, writeToken);

  const results = await db.batch([
    header,
    db.prepare("DELETE FROM agentsam_workflow_edges WHERE workflow_id=? AND " + gate).bind(graph.id, graph.id, accountId, revision, writeToken),
    db.prepare("DELETE FROM agentsam_workflow_nodes WHERE workflow_id=? AND " + gate).bind(graph.id, graph.id, accountId, revision, writeToken),
    nodeInsert,
    edgeInsert,
    db.prepare("UPDATE agentsam_workflows SET ui_json=? WHERE id=? AND scope_type='account' AND account_id=? AND lifecycle='draft' AND revision=? AND json_extract(ui_json,'$.__write_token')=?").bind(encode(graph.ui), graph.id, accountId, revision, writeToken),
  ]);

  if (Number(results?.[0]?.meta?.changes || 0) !== 1) {
    throw new WorkflowRequestError(409, "This draft changed in another window. Reload before saving.");
  }

  return {
    ...graph,
    revision,
    scopeType: "account",
    accountId,
    projectId,
    lifecycle: "draft",
    nodes,
    edges,
  };
}

function isConstraintError(error) {
  return /constraint failed|foreign key|unique constraint|check constraint|not null constraint/i.test(String(error?.message || error));
}

export function isWorkflowCanvasRequest(pathname) {
  return pathname === PATH || pathname === `${PATH}/runs` || pathname === PATH + "/context" || pathname === PATH + "/project-access" || isWorkflowRuntimeRequest(pathname);
}

function mapRun(row) {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowName: row.display_name || null,
    projectId: row.project_id || null,
    status: row.status,
    waitingReason: row.waiting_reason,
    triggerKind: row.trigger_kind,
    error: decode(row.error_json),
    createdAt: Number(row.created_at),
    startedAt: row.started_at == null ? null : Number(row.started_at),
    completedAt: row.completed_at == null ? null : Number(row.completed_at),
    durationMs: row.started_at != null && row.completed_at != null
      ? Math.max(0, (Number(row.completed_at) - Number(row.started_at)) * 1000) : null,
  };
}

/** Recent runs for this account, newest first; optionally one workflow. */
async function listRuns(db, accountId, url) {
  const workflowId = clean(url.searchParams.get("workflow_id"));
  const projectId = clean(url.searchParams.get("project_id"));
  if (workflowId && !WORKFLOW_ID.test(workflowId)) throw new WorkflowRequestError(400, "Invalid workflow id.");
  if (projectId && !(await getAccountProject(db, accountId, projectId))) {
    throw new WorkflowRequestError(404, "Project not found in this account.");
  }
  const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
  const result = await db.prepare(
    "SELECT r.*, w.display_name FROM agentsam_workflow_runs r JOIN agentsam_workflows w ON w.id=r.workflow_id " +
    "WHERE r.account_id=? AND (?='' OR r.workflow_id=?) AND (?='' OR r.project_id=?) ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?",
  ).bind(accountId, workflowId, workflowId, projectId, projectId, limit).all();
  return (result?.results || []).map(mapRun);
}

export async function handleWorkflowCanvasRequest(request, env, actorId, workflowActionOptions = {}) {
  if (!actorId) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env?.DB?.prepare || typeof env.DB.batch !== "function") {
    return json({ ok: false, error: "workflow_storage_unavailable" }, 503);
  }

  const path = new URL(request.url).pathname;
  let scope;
  try { scope = await workflowScope(env.DB, actorId, request.headers.get(WORKFLOW_ACCOUNT_HEADER)); }
  catch { return json({ ok: false, error: "Workflow account membership is unavailable." }, 503); }
  if (scope.error) return json({ ok: false, error: scope.error }, scope.status);
  if (path === PATH + "/context") {
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    let actionCatalog = { available: false, tools: [], capabilities: [] };
    if (scope.account?.accountId) {
      try { actionCatalog = await listWorkflowActionCatalog(env, scope.account.accountId, workflowActionOptions); }
      catch { actionCatalog = { available: false, tools: [], capabilities: [], error: 'The account tool registry is unavailable.' }; }
    }
    return json({ accounts: scope.accounts, accountId: scope.account?.accountId || null, permissions: scope.account ? { canEdit: canEditWorkflow(scope.account.role), canRun: canRunWorkflow(scope.account.role), canApprove: canManageWorkflowGrants(scope.account.role), canManageGrants: canManageWorkflowGrants(scope.account.role) } : { canEdit: false, canRun: false, canApprove: false, canManageGrants: false }, actionCatalog });
  }
  if (!scope.account) return json({ ok: false, error: "Choose an account to continue." }, 409);
  const { accountId, role } = scope.account;
  if (path === PATH + "/project-access") {
    if (request.method === "PUT" && !canManageWorkflowGrants(role)) return json({ ok: false, error: "Only account owners and admins can change workflow access." }, 403);
    try { return await workflowProjectSettings(request, env.DB, scope.account, actorId); }
    catch { return json({ ok: false, error: "Workflow project permissions are unavailable." }, 503); }
  }
  if (isWorkflowRuntimeRequest(path)) {
    try {
      if (request.method === "POST" && path.endsWith("/publish") && !canEditWorkflow(role)) return json({ ok: false, error: "You cannot publish workflows for this account." }, 403);
      const approvalDecision = /\/runs\/wrun_(?:[a-f0-9]{16}|[a-f0-9]{32})\/approvals\/appr_[a-f0-9]{32}$/.test(path);
      if (request.method === "POST" && approvalDecision && !canManageWorkflowGrants(role)) return json({ ok: false, error: "Only account owners and admins can approve workflow actions." }, 403);
      if (request.method === "POST" && !path.endsWith("/publish") && !path.endsWith("/analyze") && !canRunWorkflow(role)) return json({ ok: false, error: "You cannot control workflow runs for this account." }, 403);
      return await handleWorkflowRuntimeRequest(request, env, accountId, id => loadAccountWorkflow(env.DB, accountId, id), actorId, workflowActionOptions);
    } catch {
      return json({ ok: false, error: "Workflow storage is unavailable." }, 503);
    }
  }
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  if (url.pathname === `${PATH}/runs`) {
    if (method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    try {
      return json(await listRuns(env.DB, accountId, url));
    } catch (error) {
      if (error instanceof WorkflowRequestError) return json({ ok: false, error: error.message }, error.status);
      return json({ ok: false, error: "workflow_storage_unavailable" }, 503);
    }
  }
  if (method === "GET") {
    try {
      const workflowId = clean(url.searchParams.get("workflow_id"));
      if (workflowId && !WORKFLOW_ID.test(workflowId)) throw new WorkflowRequestError(400, "Invalid workflow id.");
      const projectId = clean(url.searchParams.get("project_id")) || null;
      return json(await listWorkflows(env.DB, accountId, {
        all: url.searchParams.get("lifecycle") === "all",
        id: workflowId || null,
        projectId,
      }));
    } catch (error) {
      if (error instanceof WorkflowRequestError) return json({ ok: false, error: error.message }, error.status);
      return json({ ok: false, error: "workflow_storage_unavailable" }, 503);
    }
  }
  if (method !== "PUT") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  if (!canEditWorkflow(role)) return json({ ok: false, error: "You cannot edit workflows for this account." }, 403);
  try {
    const graph = await readGraph(request);
    return json(await saveWorkflow(env.DB, accountId, graph));
  } catch (error) {
    if (error instanceof WorkflowRequestError) return json({ ok: false, error: error.message }, error.status);
    if (isConstraintError(error)) return json({ ok: false, error: "The workflow graph has invalid nodes or connections." }, 422);
    return json({ ok: false, error: "workflow_storage_unavailable" }, 503);
  }
}
