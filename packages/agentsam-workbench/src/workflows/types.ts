/**
 * Workflow Studio presentation model.
 *
 * This is a UI projection of a host-owned, versioned workflow graph. It is not
 * a persistence adapter, execution engine, database schema, or route contract.
 * The host maps its authoritative records into this model and supplies every
 * operation through WorkflowStudioHost.
 */
export type WorkflowLifecycle = "draft" | "active" | "disabled" | "retired";
export type WorkflowScopeType = "platform" | "account";
export type WorkflowNodeKind =
  | "action"
  | "agent"
  | "branch"
  | "approval"
  | "parallel"
  | "join"
  | "output";
export type WorkflowResolutionMode = "routed" | "pinned";
export type WorkflowEdgeConditionType = "always" | "status" | "field" | "branch";

export type WorkflowNodeStatus =
  | "idle"
  | "pending"
  | "queued"
  | "running"
  | "waiting"
  | "success"
  | "completed"
  | "failed"
  | "skipped"
  | "approval_pending"
  | "timed_out"
  | "retrying"
  | "cancelled";

export type WorkflowRunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "paused"
  | "pausing"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out";

export type WorkflowNodeUi = {
  position?: { x?: number; y?: number };
  color?: string;
  collapsed?: boolean;
  [key: string]: unknown;
};

export type WorkflowEdgeUi = {
  label?: string;
  color?: string;
  [key: string]: unknown;
};

export type WorkflowGraphNode = {
  /** Host-assigned persisted ID; omitted for a newly added draft node. */
  id?: string;
  nodeKey: string;
  kind: WorkflowNodeKind;
  title: string;
  description?: string | null;
  resolutionMode?: WorkflowResolutionMode | null;
  capabilityKey?: string | null;
  pinnedToolId?: string | null;
  agentProfileId?: string | null;
  config?: Record<string, unknown>;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  retryPolicy?: Record<string, unknown>;
  timeoutMs?: number | null;
  ui?: WorkflowNodeUi;
};

export type WorkflowGraphEdge = {
  /** Host-assigned persisted ID; omitted for a newly added draft edge. */
  id?: string;
  fromNodeKey: string;
  toNodeKey: string;
  conditionType: WorkflowEdgeConditionType;
  condition?: Record<string, unknown>;
  priority?: number;
  isFallback?: boolean;
  ui?: WorkflowEdgeUi;
};

export type WorkflowGraph = {
  id: string;
  workflowKey: string;
  revision: number;
  scopeType: WorkflowScopeType;
  accountId?: string | null;
  /** Optional account-owned project this workflow belongs to. */
  projectId?: string | null;
  /** Host-maintained update timestamp, when returned by persistence. */
  updatedAt?: number | null;
  displayName: string;
  description?: string | null;
  lifecycle: WorkflowLifecycle;
  entryNodeKey?: string | null;
  /** Workflow-level input and output contracts persisted by the host runtime. */
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  nodes: WorkflowGraphNode[];
  edges: WorkflowGraphEdge[];
  ui?: Record<string, unknown>;
};

export type WorkflowCapabilityOption = {
  key: string;
  label: string;
  description?: string;
  ready?: boolean;
  toolCount?: number;
  isMutating?: boolean;
  operations?: string[];
};

export type WorkflowToolOption = {
  id: string;
  label: string;
  description?: string;
  ready?: boolean;
  capabilityKey?: string | null;
  toolKey?: string | null;
  handlerType?: string | null;
  dispatchTarget?: string | null;
  riskLevel?: string | null;
  requiresApproval?: boolean;
  availabilityReason?: string;
  operations?: string[];
};

export type WorkflowActionCatalog = {
  available: boolean;
  capabilities: WorkflowCapabilityOption[];
  tools: WorkflowToolOption[];
  error?: string | null;
  permissions?: {
    canEdit: boolean;
    canRun: boolean;
    canApprove: boolean;
    canManageGrants: boolean;
  };
};

export type WorkflowAgentProfileOption = {
  id: string;
  label: string;
  description?: string;
  profileKey?: string | null;
  modelKey?: string | null;
};

export type WorkflowValidationIssue = {
  severity: "error" | "warning";
  code: string;
  message: string;
  nodeKey?: string;
  edgeIndex?: number;
};

export type WorkflowValidationResult = {
  ok: boolean;
  issues: WorkflowValidationIssue[];
  /** Optional host-owned receipt/reference for a real validation operation. */
  receiptId?: string | null;
};

export type WorkflowPendingApproval = {
  id: string;
  nodeKey: string;
  title: string;
  actionSummary: string;
  targetNodeKey?: string | null;
  toolId?: string | null;
  toolKey?: string | null;
  capabilityKey?: string | null;
  authorizedOperation?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  resourceRevision?: string | null;
  riskLevel?: string | null;
  revision?: number | null;
  createdAt?: number | null;
  expiresAt?: number | null;
};

export type WorkflowRunControl = "pause" | "resume" | "stop";

export type WorkflowRunSummary = {
  id: string;
  status: WorkflowRunStatus;
  projectId?: string | null;
  triggerKind?: string | null;
  waitingReason?: string | null;
  createdAt?: number | null;
  startedAt?: number | null;
  completedAt?: number | null;
  durationMs?: number | null;
  errorMessage?: string | null;
  error?: string | null;
  output?: Record<string, unknown>;
  pendingApproval?: WorkflowPendingApproval | null;
  approvalHistory?: Array<Record<string, unknown>>;
  steps?: WorkflowRunStep[];
};

export type WorkflowRunStep = {
  id: string;
  nodeKey: string;
  kind?: WorkflowNodeKind | string;
  stepType?: string | null;
  status: WorkflowNodeStatus;
  attempt?: number;
  startedAt?: number | null;
  completedAt?: number | null;
  latencyMs?: number | null;
  durationMs?: number | null;
  errorMessage?: string | null;
  outputSummary?: string | null;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  edgeTaken?: string | null;
  approvalId?: string | null;
  approvalStatus?: string | null;
  capabilityKey?: string | null;
  toolName?: string | null;
  toolKey?: string | null;
  workflowRevision?: number | null;
  authorizedOperation?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  resourceRevision?: string | null;
  approvedBy?: string | null;
  decisionReason?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
};

/** Host-owned actions. No URL, database, queue, or runtime is assumed here. */
export type WorkflowStudioHost = {
  saveDraft?: (graph: WorkflowGraph) => Promise<WorkflowGraph>;
  validate?: (graph: WorkflowGraph) => Promise<WorkflowValidationResult>;
  /** The host validates the saved revision, not the in-memory graph. */
  validationUsesSavedDraft?: boolean;
  activate?: (graph: WorkflowGraph) => Promise<WorkflowGraph>;
  run?: (graph: WorkflowGraph, input?: Record<string, unknown>) => Promise<WorkflowRunSummary>;
  getRun?: (graph: WorkflowGraph, runId: string) => Promise<WorkflowRunSummary>;
  controlRun?: (graph: WorkflowGraph, runId: string, control: WorkflowRunControl) => Promise<WorkflowRunSummary>;
  decideApproval?: (graph: WorkflowGraph, runId: string, approvalId: string, decision: "approved" | "rejected", note?: string) => Promise<WorkflowRunSummary>;
};

export type WorkflowStudioProps = {
  hideIdentity?: boolean;
  workflow: WorkflowGraph | null;
  host?: WorkflowStudioHost;
  loading?: boolean;
  error?: string | null;
  readOnly?: boolean;
  capabilities?: WorkflowCapabilityOption[];
  tools?: WorkflowToolOption[];
  /** Account role capabilities returned by the authenticated workflow context endpoint. */
  canRun?: boolean;
  canApprove?: boolean;
  /** Kept for host compatibility; this editor does not offer external agent profiles. */
  agentProfiles?: WorkflowAgentProfileOption[];
  run?: WorkflowRunSummary | null;
  runSteps?: WorkflowRunStep[];
  onChange?: (workflow: WorkflowGraph) => void;
  onRetry?: () => void;
  onClose?: () => void;
  onOpenTriggers?: () => void;
  onOpenRuns?: () => void;
};
