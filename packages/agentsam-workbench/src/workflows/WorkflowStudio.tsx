import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  Bot,
  Check,
  CheckCircle2,
  CalendarClock,
  ChevronDown,
  CircleDot,
  GitBranch,
  Grip,
  Layers3,
  Maximize2,
  Merge,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  RefreshCw,
  Search,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Workflow as WorkflowIcon,
  X,
  ZoomIn,
  ZoomOut,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useId, type PointerEvent as ReactPointerEvent } from "react";
import {
  autoLayoutWorkflowNodes,
  createWorkflowNodeKey,
  resolveWorkflowNodePositions,
  validateWorkflowGraph,
  workflowEdgeKey,
  WORKFLOW_GRID_SIZE,
  WORKFLOW_NODE_SIZE,
} from "./model";
import type {
  WorkflowCapabilityOption,
  WorkflowGraph,
  WorkflowGraphEdge,
  WorkflowGraphNode,
  WorkflowNodeKind,
  WorkflowNodeStatus,
  WorkflowRunControl,
  WorkflowRunStep,
  WorkflowRunSummary,
  WorkflowStudioProps,
  WorkflowToolOption,
  WorkflowValidationResult,
} from "./types";

const NODE_META: Record<WorkflowNodeKind, { label: string; description: string; Icon: typeof Zap }> = {
  action: { label: "Action", description: "Do something in a connected app or service", Icon: Zap },
  agent: { label: "Agent", description: "Run a bounded prompt and return structured JSON", Icon: Bot },
  branch: { label: "Branch", description: "Choose the next path based on a result", Icon: GitBranch },
  approval: { label: "Approval", description: "Pause so an account owner or admin can review", Icon: ShieldCheck },
  parallel: { label: "Parallel", description: "Run two or more paths at the same time", Icon: Layers3 },
  join: { label: "Join", description: "Continue once every path has finished", Icon: Merge },
  output: { label: "Result", description: "Return the result of this workflow", Icon: CircleDot },
};

const NODE_KINDS: WorkflowNodeKind[] = ["action", "agent", "branch", "approval", "parallel", "join", "output"];
const STEP_GROUPS: Array<{ label: string; kinds: WorkflowNodeKind[] }> = [
  { label: "Do the work", kinds: ["agent", "action"] },
  { label: "Control the flow", kinds: ["branch", "approval", "parallel", "join"] },
  { label: "Finish", kinds: ["output"] },
];
const STATUS_LABEL: Record<WorkflowNodeStatus, string> = {
  idle: "Idle", pending: "Pending", queued: "Queued", running: "Running", waiting: "Waiting",
  success: "Succeeded", completed: "Completed", failed: "Failed", skipped: "Skipped",
  approval_pending: "Approval needed", timed_out: "Timed out", retrying: "Retrying", cancelled: "Cancelled",
};

function statusTone(status?: WorkflowNodeStatus | WorkflowRunSummary["status"]): string {
  if (status === "success" || status === "completed") return "success";
  if (status === "failed" || status === "timed_out") return "danger";
  if (status === "cancelled") return "neutral";
  if (status === "waiting" || status === "approval_pending") return "warning";
  if (status === "running" || status === "retrying") return "active";
  return "neutral";
}

function displayStatus(status?: WorkflowNodeStatus | WorkflowRunSummary["status"]): string {
  if (!status) return "";
  return STATUS_LABEL[status as WorkflowNodeStatus] ?? status.replaceAll("_", " ");
}

function formatDuration(ms?: number | null): string | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function nodeSubtitle(node: WorkflowGraphNode): string {
  if (node.description?.trim()) return node.description.trim();
  if (node.kind === "action") return node.capabilityKey || node.pinnedToolId ? "Connected action" : "Choose an action to run";
  if (node.kind === "agent") return "Write the task instructions";
  if (node.kind === "approval") return "Wait for an account review";
  if (node.kind === "branch") return "Choose a path from the result";
  if (node.kind === "output") return "Return a workflow result";
  return NODE_META[node.kind].description;
}

function nodeStatusByKey(steps: WorkflowRunStep[] = []): Record<string, WorkflowNodeStatus> {
  const result: Record<string, WorkflowNodeStatus> = {};
  for (const step of steps) result[step.nodeKey] = step.status;
  return result;
}

function updateNodeInGraph(
  graph: WorkflowGraph,
  nodeKey: string,
  patch: Partial<WorkflowGraphNode>,
): WorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => node.nodeKey === nodeKey ? { ...node, ...patch } : node),
  };
}

function updateEdgeInGraph(
  graph: WorkflowGraph,
  index: number,
  patch: Partial<WorkflowGraphEdge>,
): WorkflowGraph {
  return {
    ...graph,
    edges: graph.edges.map((edge, edgeIndex) => edgeIndex === index ? { ...edge, ...patch } : edge),
  };
}

function newNode(kind: WorkflowNodeKind, graph: WorkflowGraph, anchorNodeKey?: string): WorkflowGraphNode {
  const nodeKey = createWorkflowNodeKey(kind, graph.nodes.map((node) => node.nodeKey));
  const node: WorkflowGraphNode = {
    nodeKey,
    kind,
    title: NODE_META[kind].label,
    description: "",
    ui: {},
  };
  if (kind === "action") {
    node.resolutionMode = "routed";
    node.capabilityKey = null;
  }

  // Preserve saved positions. New steps are placed beside the selected step
  // (or the rightmost step), instead of recalculating the entire graph.
  const positions = resolveWorkflowNodePositions(graph.nodes, graph.edges);
  const anchor = anchorNodeKey ? positions[anchorNodeKey] : null;
  const rightmost = Object.entries(positions).sort((a, b) =>
    b[1].x - a[1].x || a[1].y - b[1].y,
  )[0]?.[1];
  const origin = anchor || rightmost;
  const siblings = anchor ? graph.edges.filter((edge) => edge.fromNodeKey === anchorNodeKey).length : 0;
  node.ui = {
    position: origin
      ? { x: origin.x + WORKFLOW_NODE_SIZE.width + 84, y: origin.y + siblings * (WORKFLOW_NODE_SIZE.height + 32) }
      : { x: 72, y: 72 },
  };
  return node;
}

function WorkflowStepPalette({
  search,
  onSearch,
  canEdit,
  capabilities,
  tools,
  insertMode,
  onAdd,
  onClose,
}: {
  search: string;
  onSearch: (value: string) => void;
  canEdit: boolean;
  capabilities: WorkflowCapabilityOption[];
  tools: WorkflowToolOption[];
  insertMode: boolean;
  onAdd: (kind: WorkflowNodeKind) => void;
  onClose: () => void;
}) {
  const query = search.trim().toLowerCase();
  const groups = STEP_GROUPS.map((group) => ({
    ...group,
    kinds: group.kinds.filter((kind) =>
      (NODE_META[kind].label + " " + NODE_META[kind].description).toLowerCase().includes(query),
    ),
  })).filter((group) => group.kinds.length > 0);

  return (
    <aside id="as-wf-step-library" className="as-wf-step-library" aria-label="Workflow step library">
      <header className="as-wf-step-library__header">
        <div>
          <strong>{insertMode ? "Insert a step" : "Add a step"}</strong>
          <small>{insertMode ? "This step will be placed into the selected connection." : "Choose what should happen next."}</small>
        </div>
        <button type="button" className="as-wf-icon-button" aria-label="Close step library" onClick={onClose}><X size={15} /></button>
      </header>
      <label className="as-wf-step-library__search">
        <Search size={15} />
        <input autoFocus aria-label="Search available steps" placeholder="Search steps…" value={search} onChange={(event) => onSearch(event.target.value)} />
        {search ? <button type="button" aria-label="Clear step search" onClick={() => onSearch("")}><X size={13} /></button> : null}
      </label>
      <div className="as-wf-step-library__items">
        {groups.map((group) => (
          <section className="as-wf-step-library__group" key={group.label}>
            <h3>{group.label}</h3>
            {group.kinds.map((kind) => {
              const Icon = NODE_META[kind].Icon;
              const unavailable = kind === "action" && !capabilities.length && !tools.length;
              return (
                <button
                  type="button"
                  className="as-wf-step-library__item"
                  key={kind}
                  disabled={!canEdit || unavailable}
                  onClick={() => onAdd(kind)}
                >
                  <span className={"as-wf-step-library__icon as-wf-step-library__icon--" + kind}><Icon size={17} /></span>
                  <span className="as-wf-step-library__copy">
                    <strong>{NODE_META[kind].label}</strong>
                    <small>{unavailable ? "No connected actions are available to this account." : NODE_META[kind].description}</small>
                  </span>
                  <Plus size={15} />
                </button>
              );
            })}
          </section>
        ))}
        {!groups.length ? <p className="as-wf-step-library__empty">No steps match “{search}”. Try another search.</p> : null}
      </div>
      <footer className="as-wf-step-library__footer">
        <span>{NODE_KINDS.length} step types</span>
        <span>Save the draft to keep your changes</span>
      </footer>
    </aside>
  );
}

function statusFromIssueCount(result: WorkflowValidationResult): string {
  const errors = result.issues.filter((issue) => issue.severity === "error").length;
  const warnings = result.issues.filter((issue) => issue.severity === "warning").length;
  if (!errors && !warnings) return "No structural issues found";
  return `${errors} error${errors === 1 ? "" : "s"}${warnings ? ` · ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}`;
}

function ValidationPanel({ result, hostChecked }: { result: WorkflowValidationResult; hostChecked: boolean }) {
  return (
    <section className="as-wf-validation" aria-live="polite">
      <div className="as-wf-validation__head">
        {result.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
        <strong>{statusFromIssueCount(result)}</strong>
        <span>{hostChecked ? "Host validation included" : "Local structure check only"}</span>
      </div>
      {result.issues.length ? (
        <ul>
          {result.issues.map((issue, index) => (
            <li key={`${issue.code}:${issue.nodeKey ?? issue.edgeIndex ?? index}`} data-severity={issue.severity}>
              <span>{issue.severity === "error" ? "Error" : "Warning"}</span>
              <p>{issue.message}</p>
              {issue.nodeKey ? <code>{issue.nodeKey}</code> : null}
            </li>
          ))}
        </ul>
      ) : <p className="as-wf-validation__empty">The graph passes the local structural checks.</p>}
    </section>
  );
}

function RunPanel({
  run,
  steps = [],
  busy = false,
  canApprove = false,
  onRefresh,
  onControl,
  onDecision,
}: {
  run: WorkflowRunSummary;
  steps?: WorkflowRunStep[];
  busy?: boolean;
  canApprove?: boolean;
  onRefresh?: () => void;
  onControl?: (control: WorkflowRunControl) => void;
  onDecision?: (decision: "approved" | "rejected") => void;
}) {
  const visibleSteps = steps.length ? steps : run.steps ?? [];
  const pending = run.pendingApproval;
  const canStop = ["queued", "running", "waiting", "paused", "pausing"].includes(run.status);
  return (
    <section className="as-wf-run-panel">
      <div className="as-wf-run-panel__head">
        <div>
          <span className="as-wf-eyebrow">Latest execution</span>
          <strong>{run.id}</strong>
        </div>
        <div className="as-wf-run-panel__head-actions">
          <span className={`as-wf-status as-wf-status--${statusTone(run.status)}`}>{displayStatus(run.status)}</span>
          {onRefresh ? <button type="button" className="as-wf-run-action" disabled={busy} onClick={onRefresh}><RefreshCw size={13} />Refresh</button> : null}
        </div>
      </div>
      <div className="as-wf-run-meta">
        {run.triggerKind ? <span>Trigger · {run.triggerKind.replaceAll("_", " ")}</span> : null}
        {run.waitingReason ? <span>Waiting · {run.waitingReason.replaceAll("_", " ")}</span> : null}
        {formatDuration(run.durationMs) ? <span>{formatDuration(run.durationMs)}</span> : null}
      </div>
      {run.errorMessage ? <p className="as-wf-run-error">{run.errorMessage}</p> : null}
      {pending ? (
        <section className="as-wf-run-approval" aria-label="Pending workflow approval">
          <div>
            <span className="as-wf-eyebrow">Human approval required</span>
            <strong>{pending.title}</strong>
            <p>{pending.actionSummary}</p>
            {pending.toolKey ? <small>{pending.toolKey}{pending.authorizedOperation ? ` · ${pending.authorizedOperation}` : ""}</small> : null}
            {pending.resourceType ? <small>{pending.resourceType}/{pending.resourceId}{pending.resourceRevision ? ` · revision ${pending.resourceRevision}` : ""}</small> : null}
            {pending.expiresAt ? <small>Expires {new Date(pending.expiresAt).toLocaleString()}</small> : null}
          </div>
          {canApprove && onDecision ? (
            <div className="as-wf-run-approval__actions">
              <button type="button" className="as-wf-run-action as-wf-run-action--approve" disabled={busy} onClick={() => onDecision("approved")}><Check size={13} />Approve</button>
              <button type="button" className="as-wf-run-action as-wf-run-action--reject" disabled={busy} onClick={() => onDecision("rejected")}><X size={13} />Reject</button>
            </div>
          ) : <small>Only an account owner or admin can decide this approval.</small>}
        </section>
      ) : null}
      {onControl && canStop ? (
        <div className="as-wf-run-panel__controls">
          {run.status === "running" || run.status === "queued" ? <button type="button" className="as-wf-run-action" disabled={busy} onClick={() => onControl("pause")}>Pause</button> : null}
          {run.status === "paused" ? <button type="button" className="as-wf-run-action" disabled={busy} onClick={() => onControl("resume")}>Resume</button> : null}
          <button type="button" className="as-wf-run-action as-wf-run-action--reject" disabled={busy} onClick={() => onControl("stop")}>Stop run</button>
        </div>
      ) : null}
      {run.output ? <details className="as-wf-run-output"><summary>Workflow result</summary><pre>{JSON.stringify(run.output, null, 2)}</pre></details> : null}
      {visibleSteps.length ? (
        <ol className="as-wf-run-steps">
          {visibleSteps.map((step) => (
            <li key={step.id}>
              <span className={`as-wf-step-dot as-wf-step-dot--${statusTone(step.status)}`} />
              <span className="as-wf-run-steps__name">{step.nodeKey}</span>
              <span className="as-wf-run-steps__status">{step.kind ? `${step.kind} · ` : ""}{displayStatus(step.status)}</span>
              {step.toolName || step.toolKey ? <small>{step.toolName || step.toolKey}{step.capabilityKey ? ` · ${step.capabilityKey}` : ""}</small> : null}
              {step.authorizedOperation ? <small>{step.authorizedOperation}</small> : null}
              {step.resourceType ? <small>{step.resourceType}/{step.resourceId}{step.resourceRevision ? ` · revision ${step.resourceRevision}` : ""}</small> : null}
              {step.approvalId ? <small>Approval {step.approvalId}</small> : null}
              {step.edgeTaken ? <small>Continued to {step.edgeTaken}</small> : null}
              {step.attempt && step.attempt > 1 ? <small>Attempt {step.attempt}</small> : null}
              {formatDuration(step.latencyMs ?? step.durationMs) ? <small>{formatDuration(step.latencyMs ?? step.durationMs)}</small> : null}
              {step.errorMessage || step.error?.message ? <p className="as-wf-run-steps__error">{step.errorMessage || String(step.error?.message)}</p> : null}
            </li>
          ))}
        </ol>
      ) : <p className="as-wf-run-empty">No execution steps have been recorded yet. Refresh after the runner starts.</p>}
    </section>
  );
}

type WorkflowCanvasProps = {
  graph: WorkflowGraph;
  selectedNodeKey: string | null;
  selectedEdgeIndex: number | null;
  connectMode: boolean;
  connectFrom: string | null;
  readOnly: boolean;
  statuses: Record<string, WorkflowNodeStatus>;
  onSelectNode: (key: string | null) => void;
  onSelectEdge: (index: number | null) => void;
  onConnectNode: (key: string) => void;
  onPositionsChange: (positions: Record<string, { x: number; y: number }>) => void;
  onAutoLayout: () => void;
  onInsertEdge?: (index: number) => void;
  onOpenTriggers?: () => void;
  onOpenRuns?: () => void;
  onAddFirstStep?: () => void;
};

type CanvasDrag =
  | { kind: "node"; nodeKey: string; offsetX: number; offsetY: number; pointerId: number }
  | { kind: "pan"; startX: number; startY: number; originX: number; originY: number; pointerId: number };

function edgePath(from: { x: number; y: number }, to: { x: number; y: number }): string {
  if (Math.abs(from.x - to.x) < WORKFLOW_NODE_SIZE.width / 2 && from.y + WORKFLOW_NODE_SIZE.height < to.y) {
    const startX = from.x + WORKFLOW_NODE_SIZE.width / 2;
    const endX = to.x + WORKFLOW_NODE_SIZE.width / 2;
    const startY = from.y + WORKFLOW_NODE_SIZE.height;
    const midY = (startY + to.y) / 2;
    return `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${to.y}`;
  }
  const forward = from.x <= to.x;
  const sx = from.x + (forward ? WORKFLOW_NODE_SIZE.width : 0);
  const tx = to.x + (forward ? 0 : WORKFLOW_NODE_SIZE.width);
  const sy = from.y + WORKFLOW_NODE_SIZE.height / 2;
  const ty = to.y + WORKFLOW_NODE_SIZE.height / 2;
  const curve = Math.max(56, Math.abs(tx - sx) * 0.42);
  const direction = forward ? 1 : -1;
  return `M ${sx} ${sy} C ${sx + curve * direction} ${sy}, ${tx - curve * direction} ${ty}, ${tx} ${ty}`;
}

function WorkflowCanvas({
  graph,
  selectedNodeKey,
  selectedEdgeIndex,
  connectMode,
  connectFrom,
  readOnly,
  statuses,
  onSelectNode,
  onSelectEdge,
  onConnectNode,
  onPositionsChange,
  onAutoLayout,
  onInsertEdge,
  onOpenTriggers,
  onOpenRuns,
  onAddFirstStep,
}: WorkflowCanvasProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<CanvasDrag | null>(null);
  const positionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>(() => resolveWorkflowNodePositions(graph.nodes, graph.edges));
  const [pan, setPan] = useState({ x: 42, y: 38 });
  const [zoom, setZoom] = useState(0.9);
  const [snap, setSnap] = useState(true);
  const markerId = `as-wf-arrow-${useId().replace(/:/g, "")}`;

  useEffect(() => {
    const next = resolveWorkflowNodePositions(graph.nodes, graph.edges);
    positionsRef.current = next;
    setPositions(next);
  }, [graph.id, graph.revision, graph.nodes]);

  const toWorld = useCallback((clientX: number, clientY: number) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  }, [pan, zoom]);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("[data-workflow-node]")) return;
    onSelectNode(null);
    onSelectEdge(null);
    rootRef.current?.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      kind: "pan",
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
      pointerId: event.pointerId,
    };
  }, [onSelectEdge, onSelectNode, pan, readOnly]);

  const handleNodePointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>, nodeKey: string) => {
    event.stopPropagation();
    onSelectEdge(null);
    onSelectNode(nodeKey);
    if (connectMode) return;
    if (readOnly || event.button !== 0) return;
    rootRef.current?.setPointerCapture?.(event.pointerId);
    const world = toWorld(event.clientX, event.clientY);
    const current = positionsRef.current[nodeKey] ?? { x: 0, y: 0 };
    dragRef.current = {
      kind: "node",
      nodeKey,
      offsetX: world.x - current.x,
      offsetY: world.y - current.y,
      pointerId: event.pointerId,
    };
  }, [connectMode, onConnectNode, onSelectEdge, onSelectNode, readOnly, toWorld]);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.kind === "pan") {
      setPan({
        x: drag.originX + event.clientX - drag.startX,
        y: drag.originY + event.clientY - drag.startY,
      });
      return;
    }
    const world = toWorld(event.clientX, event.clientY);
    let x = world.x - drag.offsetX;
    let y = world.y - drag.offsetY;
    if (snap) {
      x = Math.round(x / WORKFLOW_GRID_SIZE) * WORKFLOW_GRID_SIZE;
      y = Math.round(y / WORKFLOW_GRID_SIZE) * WORKFLOW_GRID_SIZE;
    }
    setPositions((current) => {
      const next = { ...current, [drag.nodeKey]: { x, y } };
      positionsRef.current = next;
      return next;
    });
  }, [snap, toWorld]);

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.kind === "node") onPositionsChange(positionsRef.current);
    dragRef.current = null;
    rootRef.current?.releasePointerCapture?.(event.pointerId);
  }, [onPositionsChange]);

  const handleWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    setZoom((current) => Math.max(0.35, Math.min(1.65, current * (event.deltaY < 0 ? 1.08 : 0.92))));
  }, []);

  const fitGraph = useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    const points = Object.values(positionsRef.current);
    if (!rect || !points.length) {
      setPan({ x: 42, y: 38 });
      setZoom(0.9);
      return;
    }
    const minX = Math.min(...points.map((point) => point.x));
    const minY = Math.min(...points.map((point) => point.y));
    const maxX = Math.max(...points.map((point) => point.x + WORKFLOW_NODE_SIZE.width));
    const maxY = Math.max(...points.map((point) => point.y + WORKFLOW_NODE_SIZE.height));
    const graphWidth = Math.max(1, maxX - minX + 96);
    const graphHeight = Math.max(1, maxY - minY + 96);
    const nextZoom = Math.max(0.35, Math.min(1.45, Math.min((rect.width - 48) / graphWidth, (rect.height - 48) / graphHeight)));
    setZoom(nextZoom);
    setPan({
      x: (rect.width - graphWidth * nextZoom) / 2 - (minX - 48) * nextZoom,
      y: (rect.height - graphHeight * nextZoom) / 2 - (minY - 48) * nextZoom,
    });
  }, []);

  useEffect(() => {
    const area = rootRef.current;
    if (!area) return;
    const observer = new ResizeObserver(() => { if (area.clientWidth && area.clientHeight) fitGraph(); });
    observer.observe(area);
    return () => observer.disconnect();
  }, [fitGraph, graph.id]);

  const orderedNodes = useMemo(() => [...graph.nodes].sort((a, b) => {
    const pa = positions[a.nodeKey] ?? { x: 0, y: 0 };
    const pb = positions[b.nodeKey] ?? { x: 0, y: 0 };
    return pa.x - pb.x || pa.y - pb.y || a.nodeKey.localeCompare(b.nodeKey);
  }), [graph.nodes, positions]);

  const nodeByKey = useMemo(() => new Map(graph.nodes.map((node) => [node.nodeKey, node])), [graph.nodes]);

  return (
    <section className="as-wf-canvas-shell">
      <div className="as-wf-canvas-toolbar">
        <div className="as-wf-canvas-toolbar__group">
          <button type="button" onClick={() => setZoom((value) => Math.max(0.35, value - 0.1))} aria-label="Zoom out"><ZoomOut size={15} /></button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => setZoom((value) => Math.min(1.65, value + 0.1))} aria-label="Zoom in"><ZoomIn size={15} /></button>
          <button type="button" onClick={fitGraph} aria-label="Fit graph to canvas"><Maximize2 size={15} /></button>
        </div>
        <div className="as-wf-canvas-toolbar__group">
          <button type="button" data-active={snap} aria-pressed={snap} onClick={() => setSnap((value) => !value)} title="Snap steps to grid"><Grip size={15} /><span>Snap</span></button>
          {!readOnly ? <button type="button" onClick={onAutoLayout} title="Auto arrange steps"><Sparkles size={15} /><span>Auto arrange</span></button> : null}
        </div>
        <span className="as-wf-canvas-hint">{connectMode ? (connectFrom ? "Choose the next step" : "Choose the starting step") : "Drag steps · drag the canvas to pan · scroll to zoom"}</span>
      </div>

      <div
        ref={rootRef}
        className="as-wf-canvas"
        data-connect-mode={connectMode}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onClick={(event) => {
          if ((event.target as HTMLElement).dataset.canvasBackground === "true") {
            onSelectNode(null);
            onSelectEdge(null);
          }
        }}
      >
        {graph.nodes.length ? (
          <div className="as-wf-canvas-world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
            <svg className="as-wf-edges" width="5000" height="5000" aria-label="Workflow connections">
              <defs>
                <marker id={markerId} markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto" markerUnits="strokeWidth">
                  <path d="M0,0 L0,6 L6,3 z" />
                </marker>
              </defs>
              {graph.edges.map((edge, index) => {
                const from = positions[edge.fromNodeKey];
                const to = positions[edge.toNodeKey];
                if (!from || !to) return null;
                const selected = selectedEdgeIndex === index;
                const label = edge.ui?.label || (edge.conditionType === "always" ? "" : edge.conditionType);
                const x = (from.x + WORKFLOW_NODE_SIZE.width + to.x) / 2;
                const y = (from.y + WORKFLOW_NODE_SIZE.height / 2 + to.y + WORKFLOW_NODE_SIZE.height / 2) / 2 - 8;
                return (
                  <g key={workflowEdgeKey(edge, index)} className="as-wf-edge-group" data-selected={selected}>
                    <path
                      className="as-wf-edge-hit"
                      d={edgePath(from, to)}
                      onClick={(event) => { event.stopPropagation(); onSelectNode(null); onSelectEdge(index); }}
                    />
                    <path className="as-wf-edge-line" d={edgePath(from, to)} markerEnd={`url(#${markerId})`} />
                    {label ? <text x={x} y={y} className="as-wf-edge-label">{label}</text> : null}
                  </g>
                );
              })}
            </svg>
            {!readOnly&&onInsertEdge&&graph.edges.map((edge,index)=>{
              const from=positions[edge.fromNodeKey],to=positions[edge.toNodeKey];
              if(!from||!to)return null;
              const vertical=Math.abs(from.x-to.x)<8&&to.y>from.y+WORKFLOW_NODE_SIZE.height+24;
              const horizontal=Math.abs(from.y-to.y)<8&&Math.abs(to.x-from.x)>WORKFLOW_NODE_SIZE.width+24;
              if(!vertical&&!horizontal)return null;
              const left=vertical?from.x+WORKFLOW_NODE_SIZE.width/2:(from.x+WORKFLOW_NODE_SIZE.width+to.x)/2;
              const top=vertical?(from.y+WORKFLOW_NODE_SIZE.height+to.y)/2:from.y+WORKFLOW_NODE_SIZE.height/2;
              return <button key={'insert-'+index} type="button" className="as-wf-edge-insert" data-orientation={horizontal?'horizontal':'vertical'} style={{left,top}} aria-label={'Insert step between '+(nodeByKey.get(edge.fromNodeKey)?.title||'step')+' and '+(nodeByKey.get(edge.toNodeKey)?.title||'next step')} onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();onInsertEdge(index)}}><Plus size={14}/></button>;
            })}
            {orderedNodes.map((node, nodeIndex) => {
              const position = positions[node.nodeKey] ?? { x: 0, y: 0 };
              const Icon = NODE_META[node.kind].Icon;
              const status = statuses[node.nodeKey] ?? "idle";
              return (
                <button
                  type="button"
                  key={node.nodeKey}
                  className="as-wf-node"
                  data-workflow-node="true"
                  data-kind={node.kind}
                  data-selected={selectedNodeKey === node.nodeKey}
                  data-connect-source={connectFrom === node.nodeKey}
                  data-status={statusTone(status)}
                  style={{ left: position.x, top: position.y }}
                  onPointerDown={(event) => handleNodePointerDown(event, node.nodeKey)}
                  onClick={() => { if (connectMode) onConnectNode(node.nodeKey); else onSelectNode(node.nodeKey); }}
                  aria-pressed={selectedNodeKey === node.nodeKey}
                  aria-label={`${node.title}, ${NODE_META[node.kind].label}`}
                >
                  <span className="as-wf-node__icon"><Icon size={18} /></span>
                  <span className="as-wf-node__body">
                    <span className="as-wf-node__step">STEP {String(nodeIndex + 1).padStart(2, "0")}</span>
                    <strong>{node.title}</strong>
                    <small>{nodeSubtitle(node)}</small>
                    <span className="as-wf-node__meta">
                      <span>{NODE_META[node.kind].label}</span>
                      {node.kind === "action" && node.resolutionMode ? <span>{node.resolutionMode}</span> : null}
                    </span>
                    {status !== "idle" ? <span className={`as-wf-node__status as-wf-node__status--${statusTone(status)}`}>{displayStatus(status)}</span> : null}
                  </span>
                  <span className="as-wf-node__ports" aria-hidden="true"><i /><i /></span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="as-wf-canvas-empty" data-canvas-background="true">
            <div className="as-wf-empty-flow" data-canvas-background="true">
              <span className="as-wf-empty-eyebrow">WORKFLOW START</span>
              <div className="as-wf-empty-trigger">
                <span className="as-wf-empty-trigger__icon"><Play size={18}/></span>
                <span><strong>Start manually</strong><small>Run this workflow from AgentSam whenever you need it.</small></span>
                <span className="as-wf-empty-default">Default</span>
              </div>
              <div className="as-wf-empty-actions">
                {onOpenTriggers&&<button type="button" onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();onOpenTriggers();}}><Zap size={15}/><span><strong>Workflow events</strong><small>Start when another workflow runs</small></span><ChevronDown size={14}/></button>}
                {onOpenRuns&&<button type="button" onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();onOpenRuns();}}><CalendarClock size={15}/><span><strong>Schedule a run</strong><small>Choose a one-time date and time</small></span><ChevronDown size={14}/></button>}
              </div>
              <button type="button" className="as-wf-empty-add" onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();onAddFirstStep?.();}}><Plus size={16}/> Add your first step</button>
              <p>More external start methods will appear when their event and webhook runtimes are connected.</p>
            </div>
          </div>
        )}
      </div>

      <div className="as-wf-mobile-flow">
        {orderedNodes.map((node) => {
          const Icon = NODE_META[node.kind].Icon;
          const status = statuses[node.nodeKey] ?? "idle";
          const selected = selectedNodeKey === node.nodeKey;
          const outgoing = graph.edges.filter((edge) => edge.fromNodeKey === node.nodeKey);
          return (
            <div className="as-wf-mobile-flow__item" key={node.nodeKey}>
              <button
                type="button"
                className="as-wf-mobile-node"
                data-selected={selected}
                onClick={() => {
                  onSelectEdge(null);
                  if (connectMode) onConnectNode(node.nodeKey);
                  else onSelectNode(node.nodeKey);
                }}
              >
                <span className="as-wf-mobile-node__icon" data-kind={node.kind}><Icon size={17} /></span>
                <span className="as-wf-mobile-node__body"><strong>{node.title}</strong><small>{nodeSubtitle(node)}</small></span>
                <span className={`as-wf-status as-wf-status--${statusTone(status)}`}>{displayStatus(status || "idle")}</span>
              </button>
              {outgoing.map(edge=><div className="as-wf-mobile-branches" key={workflowEdgeKey(edge,graph.edges.indexOf(edge))}>{!readOnly&&onInsertEdge?<button className="as-wf-mobile-insert" type="button" aria-label={'Insert step after '+node.title} onClick={()=>onInsertEdge(graph.edges.indexOf(edge))}><Plus size={14}/></button>:<ArrowDownRight size={14}/>}<span>{outgoing.length>1||edge.conditionType!=='always'?(edge.ui?.label||edge.conditionType)+' · ':''}{nodeByKey.get(edge.toNodeKey)?.title||edge.toNodeKey}</span></div>)}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function WorkflowInspector({
  graph,
  selectedNode,
  selectedEdge,
  selectedEdgeIndex,
  canEdit,
  capabilities,
  tools,
  onGraphChange,
  onDeleteNode,
  onDeleteEdge,
}: {
  graph: WorkflowGraph;
  selectedNode: WorkflowGraphNode | null;
  selectedEdge: WorkflowGraphEdge | null;
  selectedEdgeIndex: number | null;
  canEdit: boolean;
  capabilities: WorkflowCapabilityOption[];
  tools: WorkflowToolOption[];
  onGraphChange: (next: WorkflowGraph) => void;
  onDeleteNode: (nodeKey: string) => void;
  onDeleteEdge: (index: number) => void;
}) {
  if (selectedNode) {
    const patch = (next: Partial<WorkflowGraphNode>) => onGraphChange(updateNodeInGraph(graph, selectedNode.nodeKey, next));
    const patchConfig = (key: string, value: unknown) => patch({
      config: { ...(selectedNode.config ?? {}), [key]: value },
    });
    const selectedActionTool = selectedNode.kind === 'action' ? tools.find(option => option.id === selectedNode.pinnedToolId) : null;
    const selectedActionCapability = selectedNode.kind === 'action' ? capabilities.find(option => option.key === selectedNode.capabilityKey) : null;
    const actionOperations = selectedNode.kind === 'action'
      ? (selectedNode.resolutionMode === 'pinned' ? selectedActionTool?.operations : selectedActionCapability?.operations) || []
      : [];
    return (
      <div className="as-wf-inspector-content">
        <div className="as-wf-inspector-identity">
          <span className={`as-wf-kind-icon as-wf-kind-icon--${selectedNode.kind}`}><span>{NODE_META[selectedNode.kind].label}</span></span>
        </div>
        <label className="as-wf-field"><span>Step name</span><input value={selectedNode.title} disabled={!canEdit} onChange={(event) => patch({ title: event.target.value })} /></label>
        <label className="as-wf-field"><span>Description</span><textarea rows={3} value={selectedNode.description ?? ""} disabled={!canEdit} onChange={(event) => patch({ description: event.target.value })} placeholder="What does this step do?" /></label>

        {selectedNode.kind === "action" ? (
          <>
          <section className="as-wf-inspector-section">
            <h4>Choose an action</h4>
            <label className="as-wf-field"><span>How should AgentSam choose it?</span><select value={selectedNode.resolutionMode ?? ""} disabled={!canEdit} onChange={(event) => patch({ resolutionMode: event.target.value as "routed" | "pinned", capabilityKey: null, pinnedToolId: null })}><option value="" disabled>Choose resolution</option><option value="routed">Match an available action</option><option value="pinned">Choose a specific tool</option></select></label>
            {selectedNode.resolutionMode === "routed" ? (
              capabilities.length ? <label className="as-wf-field"><span>Action type</span><select value={selectedNode.capabilityKey ?? ""} disabled={!canEdit} onChange={(event) => patch({ capabilityKey: event.target.value || null })}><option value="">Choose a capability</option>{capabilities.map((option) => <option key={option.key} value={option.key} disabled={option.ready === false}>{option.label}{option.ready === false ? " · unavailable" : ""}</option>)}</select><small>{selectedActionCapability?.description || 'Only actions available to this account can be selected.'}{selectedActionCapability?.toolCount && selectedActionCapability.toolCount > 1 ? ' Multiple tools provide this capability; choose an exact operation or pin one tool.' : ''}</small></label> : <div className="as-wf-notice"><AlertCircle size={15} /> No executable capabilities are available to this account.</div>
            ) : null}
            {selectedNode.resolutionMode === "pinned" ? (
              tools.length ? <label className="as-wf-field"><span>Specific tool</span><select value={selectedNode.pinnedToolId ?? ""} disabled={!canEdit} onChange={(event) => {
                const option = tools.find((candidate) => candidate.id === event.target.value);
                patch({ pinnedToolId: event.target.value || null, capabilityKey: option?.capabilityKey ?? null });
              }}><option value="">Choose a tool</option>{tools.map((option) => <option key={option.id} value={option.id} disabled={option.ready === false || !option.capabilityKey}>{option.label}{option.ready === false || !option.capabilityKey ? " · unavailable" : ""}</option>)}</select><small>{selectedActionTool?.availabilityReason || selectedActionTool?.description || 'The pinned tool is rechecked against account policy and capability grants when the run executes.'}</small></label> : <div className="as-wf-notice"><AlertCircle size={15} /> No registered tools are available to this account.</div>
            ) : null}
          </section>
          <details className="as-wf-advanced"><summary>Advanced action settings</summary><section className="as-wf-inspector-section"><h4>Operation and resource details</h4>
            {actionOperations.length ? <label className="as-wf-field"><span>Registered operation</span><select value={String(selectedNode.config?.authorized_operation ?? selectedNode.config?.operation ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("authorized_operation", event.target.value)}><option value="">Choose operation</option>{actionOperations.map(operation => <option key={operation} value={operation}>{operation}</option>)}</select></label> :
              <label className="as-wf-field"><span>Operation key</span><input value={String(selectedNode.config?.authorized_operation ?? selectedNode.config?.operation ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("authorized_operation", event.target.value)} placeholder="Registered operation key (optional)" /></label>}
            <label className="as-wf-field"><span>Resource type</span><input value={String(selectedNode.config?.resource_type ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("resource_type", event.target.value)} placeholder="e.g. marketing.campaign" /></label>
            <label className="as-wf-field"><span>Resource ID path</span><input value={String(selectedNode.config?.resource_id_path ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("resource_id_path", event.target.value)} placeholder="e.g. campaign.id" /></label>
            <label className="as-wf-field"><span>Resource revision path</span><input value={String(selectedNode.config?.resource_revision_path ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("resource_revision_path", event.target.value)} placeholder="e.g. campaign.revision" /></label>
            <label className="as-wf-field"><span>What should the reviewer check?</span><input value={String(selectedNode.config?.action_summary ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("action_summary", event.target.value)} placeholder="Describe the exact change this action will make" /></label>
            <label className="as-wf-field"><span>Approval expires after <small>(seconds)</small></span><input type="number" min="60" max="86400" step="60" value={Number(selectedNode.config?.approval_ttl_sec ?? 86400)} disabled={!canEdit} onChange={(event) => patchConfig("approval_ttl_sec", Math.max(60, Math.min(86400, Number(event.target.value) || 86400)))} /></label>
            <label className="as-wf-checkbox"><input type="checkbox" checked={selectedNode.config?.requires_approval === true} disabled={!canEdit} onChange={(event) => patchConfig("requires_approval", event.target.checked)} /><span>Also require human approval</span></label>
            <small>Previous step output is checked against the selected action's registered input. Account policy can require approval even when the optional review setting is off. Provider credentials are resolved by AgentSam at run time; secrets are never stored in the workflow.</small>
          </section></details>
          </>
        ) : null}

        {selectedNode.kind === "approval" ? (
          <section className="as-wf-inspector-section">
            <h4>Review before continuing</h4>
            <label className="as-wf-field"><span>Action this review covers (optional)</span><select value={String(selectedNode.config?.target_node_key ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("target_node_key", event.target.value)}><option value="">Choose a connected action</option>{graph.nodes.filter((candidate) => candidate.kind === "action").map((candidate) => <option key={candidate.nodeKey} value={candidate.nodeKey}>{candidate.title} · {candidate.nodeKey}</option>)}</select></label>
            <label className="as-wf-field"><span>Approval summary</span><input value={String(selectedNode.config?.action_summary ?? "")} disabled={!canEdit} onChange={(event) => patchConfig("action_summary", event.target.value)} placeholder="What will this approval authorize?" /></label>
            <label className="as-wf-field"><span>Risk level</span><select value={String(selectedNode.config?.risk_level ?? "high")} disabled={!canEdit} onChange={(event) => patchConfig("risk_level", event.target.value)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label>
            <details className="as-wf-advanced"><summary>Advanced review settings</summary>
              <label className="as-wf-field"><span>Request expires after <small>(seconds)</small></span><input type="number" min="60" max="86400" step="60" value={Number(selectedNode.config?.ttl_sec ?? 3600)} disabled={!canEdit} onChange={(event) => patchConfig("ttl_sec", Math.max(60, Math.min(86400, Number(event.target.value) || 3600)))} /></label>
            </details>
            <small>This step pauses the run until an authorized account reviewer responds. Approval is limited to the configured action and published revision.</small>
          </section>
        ) : null}

        {selectedNode.kind === "agent" ? (
          <section className="as-wf-inspector-section">
            <h4>Agent instructions</h4>
            <label className="as-wf-field"><span>What should this step produce?</span><textarea value={String(selectedNode.config?.system_prompt ?? "")} maxLength={12000} disabled={!canEdit} onChange={(event) => patchConfig("system_prompt", event.target.value)} placeholder="Describe the JSON result this step should return." /></label>
            <div className="as-wf-notice">This step runs a bounded prompt through the workflow's Workers AI runtime. It returns structured JSON and does not have tool access. Account-model routing and AgentSam subagent profiles are not connected to this runtime yet.</div>
            {selectedNode.agentProfileId ? (
              <div className="as-wf-notice" role="alert">
                This saved agent profile is not supported by the current workflow runtime.
                {canEdit ? <button type="button" className="as-wf-inline-action" onClick={() => patch({ agentProfileId: null })}>Clear profile and use workflow runtime</button> : null}
              </div>
            ) : null}
          </section>
        ) : null}

        <details className="as-wf-advanced">
          <summary>Advanced execution settings</summary>
          <section className="as-wf-inspector-section">
            <label className="as-wf-field"><span>Step time limit <small>(milliseconds)</small></span><input type="number" min="1" step="1000" value={selectedNode.timeoutMs ?? ""} disabled={!canEdit} placeholder="Use the workflow default" onChange={(event) => patch({ timeoutMs: event.target.value ? Math.max(1, Number(event.target.value)) : null })} /></label>
          </section>
        </details>
        {canEdit ? <button type="button" className="as-wf-danger-button" onClick={() => onDeleteNode(selectedNode.nodeKey)}><Trash2 size={15} /> Remove step</button> : null}
      </div>
    );
  }

  if (selectedEdge && selectedEdgeIndex != null) {
    const patch = (next: Partial<WorkflowGraphEdge>) => onGraphChange(updateEdgeInGraph(graph, selectedEdgeIndex, next));
    const condition = selectedEdge.condition ?? {};
    const patchCondition = (next: Record<string, unknown>) => patch({ condition: { ...condition, ...next } });
    const operator = String(condition.operator || 'eq');
    const value = condition.value;
    const valueType = typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string';
    return (
      <div className="as-wf-inspector-content">
        <div className="as-wf-inspector-heading"><strong>When to continue</strong><span>{graph.nodes.find(node=>node.nodeKey===selectedEdge.fromNodeKey)?.title||'Previous step'} → {graph.nodes.find(node=>node.nodeKey===selectedEdge.toNodeKey)?.title||'Next step'}</span></div>
        <label className="as-wf-field"><span>Continue when</span><select value={selectedEdge.conditionType} disabled={!canEdit} onChange={(event) => {
          const type = event.target.value as WorkflowGraphEdge["conditionType"];
          patch({ conditionType: type, condition: type === 'status' ? { from_status: 'success' } : type === 'field' ? { path: '', operator: 'eq', value: true } : type === 'branch' ? { operator: 'eq', value: true } : {} });
        }}><option value="always">Always</option><option value="status">The previous step has a status</option><option value="field">A result field matches</option><option value="branch">A branch condition matches</option></select></label>
        {selectedEdge.conditionType === 'status' ? <label className="as-wf-field"><span>Continue when the previous step</span><select value={String(condition.from_status || 'success')} disabled={!canEdit} onChange={(event) => patchCondition({ from_status: event.target.value })}><option value="success">Succeeds</option><option value="failed">Fails</option><option value="rejected">Is rejected</option><option value="skipped">Is skipped</option></select></label> : null}
        {selectedEdge.conditionType === 'field' || selectedEdge.conditionType === 'branch' ? <>
          <label className="as-wf-field"><span>Result field</span><input value={String(condition.path || '')} disabled={!canEdit} onChange={(event) => patchCondition({ path: event.target.value })} placeholder="result.status or prior_outputs.plan.ready" /></label>
          <label className="as-wf-field"><span>Comparison</span><select value={operator} disabled={!canEdit} onChange={(event) => patchCondition({ operator: event.target.value })}><option value="eq">Equals</option><option value="neq">Does not equal</option><option value="gt">Greater than</option><option value="gte">At least</option><option value="lt">Less than</option><option value="lte">At most</option><option value="contains">Contains</option><option value="exists">Exists</option><option value="truthy">Is true</option></select></label>
          {!['exists','truthy'].includes(operator) ? <>
            <label className="as-wf-field"><span>Value type</span><select value={valueType} disabled={!canEdit} onChange={(event) => patchCondition({ value: event.target.value === 'boolean' ? true : event.target.value === 'number' ? 0 : '' })}><option value="string">Text</option><option value="number">Number</option><option value="boolean">True / false</option></select></label>
            {valueType === 'boolean' ? <label className="as-wf-field"><span>Value</span><select value={String(value ?? true)} disabled={!canEdit} onChange={(event) => patchCondition({ value: event.target.value === 'true' })}><option value="true">True</option><option value="false">False</option></select></label> :
              <label className="as-wf-field"><span>Value</span><input type={valueType === 'number' ? 'number' : 'text'} value={value == null ? '' : String(value)} disabled={!canEdit} onChange={(event) => patchCondition({ value: valueType === 'number' ? Number(event.target.value) : event.target.value })} /></label>}
          </> : null}
        </> : null}
        <details className="as-wf-advanced"><summary>Advanced connection settings</summary>
          <label className="as-wf-field"><span>Connection priority</span><input type="number" value={selectedEdge.priority ?? 0} disabled={!canEdit} onChange={(event) => patch({ priority: Number(event.target.value) || 0 })} /></label>
          <label className="as-wf-field"><span>Label on canvas</span><input value={selectedEdge.ui?.label ?? ""} disabled={!canEdit} onChange={(event) => patch({ ui: { ...selectedEdge.ui, label: event.target.value } })} placeholder="Optional label" /></label>
          <label className="as-wf-checkbox"><input type="checkbox" checked={Boolean(selectedEdge.isFallback)} disabled={!canEdit || selectedEdge.conditionType !== 'always'} onChange={(event) => patch({ isFallback: event.target.checked })} /><span>Use as fallback path</span></label>
        </details>
        {canEdit ? <button type="button" className="as-wf-danger-button" onClick={() => onDeleteEdge(selectedEdgeIndex)}><Trash2 size={15} /> Remove connection</button> : null}
      </div>
    );
  }

  return (
    <div className="as-wf-inspector-content">
      <div className="as-wf-inspector-heading"><strong>Workflow settings</strong><span>Revision {graph.revision}</span></div>
      <label className="as-wf-field"><span>Name</span><input value={graph.displayName} disabled={!canEdit} onChange={(event) => onGraphChange({ ...graph, displayName: event.target.value })} /></label>
      <label className="as-wf-field"><span>Description</span><textarea rows={4} value={graph.description ?? ""} disabled={!canEdit} onChange={(event) => onGraphChange({ ...graph, description: event.target.value })} placeholder="What should this workflow accomplish?" /></label>
      <label className="as-wf-field"><span>First step</span><select value={graph.entryNodeKey ?? ""} disabled={!canEdit} onChange={(event) => onGraphChange({ ...graph, entryNodeKey: event.target.value || null })}><option value="">Choose a starting step</option>{graph.nodes.map((node) => <option key={node.nodeKey} value={node.nodeKey}>{node.title}</option>)}</select><small>Choose the first step AgentSam should run. Publishing requires a first step.</small></label>
      <div className="as-wf-settings-facts"><div><span>Scope</span><strong>{graph.scopeType === "account" ? "Account" : "Platform"}</strong></div><div><span>Lifecycle</span><strong>{graph.lifecycle}</strong></div><div><span>Steps</span><strong>{graph.nodes.length}</strong></div><div><span>Connections</span><strong>{graph.edges.length}</strong></div></div>
      <p className="as-wf-inspector-footnote">Workflow identity, revisioning and persistence remain host-owned.</p>
    </div>
  );
}

export function WorkflowStudio({
  workflow,
  hideIdentity = false,
  host,
  loading = false,
  error = null,
  readOnly = false,
  capabilities = [],
  tools = [],
  run = null,
  runSteps = [],
  onChange,
  onRetry,
  onClose,
  onOpenTriggers,
  onOpenRuns,
  canRun: canRunPermission = true,
  canApprove = false,
}: WorkflowStudioProps) {
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [selectedEdgeIndex, setSelectedEdgeIndex] = useState<number | null>(null);
  const [connectMode, setConnectMode] = useState(false);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [nodeSearch, setNodeSearch] = useState("");
  const [insertEdgeIndex,setInsertEdgeIndex]=useState<number|null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [validation, setValidation] = useState<WorkflowValidationResult | null>(null);
  const [validationHostChecked, setValidationHostChecked] = useState(false);
  const [latestRun, setLatestRun] = useState<WorkflowRunSummary | null>(run);
  const [runActionBusy, setRunActionBusy] = useState(false);
  const [busy, setBusy] = useState<"save" | "validate" | "activate" | "run" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedSignature, setSavedSignature] = useState("");

  useEffect(() => {
    setSelectedNodeKey(null);
    setSelectedEdgeIndex(null);
    setConnectMode(false);
    setConnectFrom(null);
    setValidation(null);
    setLatestRun(run);
    setSavedSignature(workflow ? JSON.stringify(workflow) : "");
  }, [workflow?.id, workflow?.revision]);

  useEffect(() => {
    if (run) setLatestRun(run);
  }, [run]);

  const canEdit = Boolean(!readOnly && workflow && onChange && host?.saveDraft);
  const dirty = Boolean(workflow && savedSignature && JSON.stringify(workflow) !== savedSignature);
  const canValidateSavedDraft = !host?.validationUsesSavedDraft || !dirty;
  const selectedNode = workflow?.nodes.find((node) => node.nodeKey === selectedNodeKey) ?? null;
  const selectedEdge = workflow && selectedEdgeIndex != null ? workflow.edges[selectedEdgeIndex] ?? null : null;
  const statuses = useMemo(() => nodeStatusByKey(runSteps), [runSteps]);

  const emitChange = useCallback((next: WorkflowGraph) => {
    if (!canEdit || !onChange) return;
    onChange(next);
    setValidation(null);
    setActionError(null);
  }, [canEdit, onChange]);

  const addNode = useCallback((kind: WorkflowNodeKind) => {
    if (!workflow || !canEdit) return;
    if (kind === "action" && !capabilities.length && !tools.length) return;

    const edge = insertEdgeIndex === null ? undefined : workflow.edges[insertEdgeIndex];
    const selectedExists = Boolean(selectedNodeKey && workflow.nodes.some((item) => item.nodeKey === selectedNodeKey));
    const terminalNodes = workflow.nodes.filter((item) =>
      !workflow.edges.some((connection) => connection.fromNodeKey === item.nodeKey),
    );
    const sourceNodeKey = edge?.fromNodeKey || (selectedExists
      ? selectedNodeKey
      : terminalNodes.length === 1 ? terminalNodes[0].nodeKey : null);
    const node = newNode(kind, workflow, sourceNodeKey || undefined);

    if (edge && insertEdgeIndex !== null) {
      const edges = workflow.edges.flatMap((item, index) => index === insertEdgeIndex
        ? [{ ...item, toNodeKey: node.nodeKey }, { fromNodeKey: node.nodeKey, toNodeKey: item.toNodeKey, conditionType: "always" as const }]
        : [item]);
      const existing = resolveWorkflowNodePositions(workflow.nodes, workflow.edges);
      const from = existing[edge.fromNodeKey], to = existing[edge.toNodeKey];
      const vertical = Boolean(from && to && Math.abs(from.x - to.x) < 8 && to.y > from.y + WORKFLOW_NODE_SIZE.height);
      const horizontal = Boolean(from && to && Math.abs(from.y - to.y) < 8 && to.x > from.x + WORKFLOW_NODE_SIZE.width);
      const nodes = workflow.nodes.map((item) => {
        const point = existing[item.nodeKey];
        if (vertical && point.y >= to!.y) return { ...item, ui: { ...item.ui, position: { x: point.x, y: point.y + WORKFLOW_NODE_SIZE.height + 64 } } };
        if (horizontal && point.x >= to!.x) return { ...item, ui: { ...item.ui, position: { x: point.x + WORKFLOW_NODE_SIZE.width + 84, y: point.y } } };
        return item;
      });
      const position = vertical
        ? { x: from!.x, y: from!.y + WORKFLOW_NODE_SIZE.height + 64 }
        : horizontal ? { x: from!.x + WORKFLOW_NODE_SIZE.width + 84, y: from!.y } : undefined;
      emitChange({ ...workflow, nodes: [...nodes, { ...node, ui: { ...node.ui, ...(position ? { position } : {}) } }], edges });
    } else {
      const siblingEdges = sourceNodeKey ? workflow.edges.filter((item) => item.fromNodeKey === sourceNodeKey) : [];
      const nextEdges = sourceNodeKey ? [...workflow.edges, {
        fromNodeKey: sourceNodeKey,
        toNodeKey: node.nodeKey,
        conditionType: "always" as const,
        priority: siblingEdges.length ? Math.max(...siblingEdges.map((item) => Number(item.priority || 0))) + 1 : 0,
        isFallback: false,
        ui: {},
      }] : workflow.edges;
      emitChange({
        ...workflow,
        nodes: [...workflow.nodes, node],
        edges: nextEdges,
        entryNodeKey: workflow.entryNodeKey || (!workflow.nodes.length ? node.nodeKey : undefined),
      });
    }

    setInsertEdgeIndex(null);
    setSelectedNodeKey(node.nodeKey);
    setSelectedEdgeIndex(null);
    setInspectorOpen(true);
    setPaletteOpen(false);
    setNodeSearch("");
  }, [capabilities.length, canEdit, emitChange, tools.length, workflow, insertEdgeIndex, selectedNodeKey]);

  const deleteNode = useCallback((nodeKey: string) => {
    if (!workflow || !canEdit) return;
    const nodes = workflow.nodes.filter((node) => node.nodeKey !== nodeKey);
    emitChange({
      ...workflow,
      nodes,
      edges: workflow.edges.filter((edge) => edge.fromNodeKey !== nodeKey && edge.toNodeKey !== nodeKey),
      entryNodeKey: workflow.entryNodeKey === nodeKey ? nodes[0]?.nodeKey ?? null : workflow.entryNodeKey,
    });
    setSelectedNodeKey(null);
  }, [canEdit, emitChange, workflow]);

  const deleteEdge = useCallback((index: number) => {
    if (!workflow || !canEdit) return;
    emitChange({ ...workflow, edges: workflow.edges.filter((_, edgeIndex) => edgeIndex !== index) });
    setSelectedEdgeIndex(null);
  }, [canEdit, emitChange, workflow]);

  const connectNode = useCallback((nodeKey: string) => {
    if (!workflow || !canEdit) return;
    if (!connectFrom) {
      setConnectFrom(nodeKey);
      setSelectedNodeKey(nodeKey);
      return;
    }
    if (connectFrom === nodeKey) {
      setConnectFrom(null);
      return;
    }
    const siblings = workflow.edges.filter((edge) => edge.fromNodeKey === connectFrom);
    const priority = siblings.length ? Math.max(...siblings.map(edge => Number(edge.priority || 0))) + 1 : 0;
    const duplicate = siblings.some((edge) => edge.toNodeKey === nodeKey && edge.conditionType === "always");
    if (!duplicate) {
      emitChange({
        ...workflow,
        edges: [...workflow.edges, {
          fromNodeKey: connectFrom,
          toNodeKey: nodeKey,
          conditionType: "always",
          priority,
          isFallback: false,
          ui: {},
        }],
      });
    }
    setConnectFrom(null);
    setConnectMode(false);
    setSelectedNodeKey(null);
  }, [canEdit, connectFrom, emitChange, workflow]);

  const updatePositions = useCallback((positions: Record<string, { x: number; y: number }>) => {
    if (!workflow || !canEdit) return;
    emitChange({
      ...workflow,
      nodes: workflow.nodes.map((node) => ({
        ...node,
        ui: { ...node.ui, position: positions[node.nodeKey] ?? node.ui?.position },
      })),
    });
  }, [canEdit, emitChange, workflow]);

  const autoLayout = useCallback(() => {
    if (!workflow || !canEdit) return;
    updatePositions(autoLayoutWorkflowNodes(workflow.nodes, workflow.edges));
  }, [canEdit, updatePositions, workflow]);

  const handleSave = useCallback(async () => {
    if (!workflow || !host?.saveDraft || !canEdit) return;
    setBusy("save");
    setActionError(null);
    try {
      const saved = await host.saveDraft(workflow);
      onChange?.(saved);
      setSavedSignature(JSON.stringify(saved));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not save this workflow draft.");
    } finally {
      setBusy(null);
    }
  }, [canEdit, host, onChange, workflow]);

  const handleValidate = useCallback(async () => {
    if (!workflow) return;
    setBusy("validate");
    setActionError(null);
    const local = validateWorkflowGraph(workflow);
    setValidationHostChecked(false);
    try {
      if (host?.validate && canValidateSavedDraft) {
        const remote = await host.validate(workflow);
        setValidation({
          ok: local.ok && remote.ok,
          issues: [...local.issues, ...remote.issues],
          receiptId: remote.receiptId,
        });
        setValidationHostChecked(true);
      } else {
        setValidation(local);
      }
    } catch (cause) {
      setValidation(local);
      setActionError(cause instanceof Error ? cause.message : "Host validation could not be completed.");
    } finally {
      setBusy(null);
    }
  }, [canValidateSavedDraft, host, workflow]);

  const handleActivate = useCallback(async () => {
    if (!workflow || !host?.activate) return;
    const local = validateWorkflowGraph(workflow, { forActivation: true });
    setValidation(local);
    setValidationHostChecked(false);
    if (!local.ok) return;
    setBusy("activate");
    setActionError(null);
    try {
      if (host.validate && canValidateSavedDraft) {
        const remote = await host.validate(workflow);
        const combined = {
          ok: local.ok && remote.ok,
          issues: [...local.issues, ...remote.issues],
          receiptId: remote.receiptId,
        };
        setValidation(combined);
        setValidationHostChecked(true);
        if (!combined.ok) return;
      }
      const activated = await host.activate(workflow);
      onChange?.(activated);
      setSavedSignature(JSON.stringify(activated));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "The host could not publish this workflow.");
    } finally {
      setBusy(null);
    }
  }, [canValidateSavedDraft, host, onChange, workflow]);

  const handleRun = useCallback(async () => {
    if (!workflow || !canRunPermission || !host?.run || workflow.lifecycle !== "active") return;
    setBusy("run");
    setActionError(null);
    try {
      const started = await host.run(workflow);
      const detail = host.getRun
        ? await host.getRun(workflow, started.id).catch(() => started)
        : started;
      setLatestRun(detail);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "The host could not start this workflow.");
    } finally {
      setBusy(null);
    }
  }, [canRunPermission, host, workflow]);

  const handleRefreshRun = useCallback(async () => {
    if (!workflow || !latestRun || !host?.getRun) return;
    setRunActionBusy(true);
    setActionError(null);
    try {
      setLatestRun(await host.getRun(workflow, latestRun.id));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not refresh workflow execution.");
    } finally {
      setRunActionBusy(false);
    }
  }, [host, latestRun, workflow]);

  const handleRunControl = useCallback(async (control: WorkflowRunControl) => {
    if (!workflow || !latestRun || !host?.controlRun) return;
    setRunActionBusy(true);
    setActionError(null);
    try {
      const updated = await host.controlRun(workflow, latestRun.id, control);
      setLatestRun(host.getRun ? await host.getRun(workflow, latestRun.id).catch(() => updated) : updated);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not control this workflow run.");
    } finally {
      setRunActionBusy(false);
    }
  }, [host, latestRun, workflow]);

  const handleApprovalDecision = useCallback(async (decision: "approved" | "rejected") => {
    const approvalId = latestRun?.pendingApproval?.id;
    if (!workflow || !latestRun || !approvalId || !canApprove || !host?.decideApproval) return;
    setRunActionBusy(true);
    setActionError(null);
    try {
      const updated = await host.decideApproval(workflow, latestRun.id, approvalId, decision);
      setLatestRun(host.getRun ? await host.getRun(workflow, latestRun.id).catch(() => updated) : updated);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not submit the approval decision.");
    } finally {
      setRunActionBusy(false);
    }
  }, [canApprove, host, latestRun, workflow]);

  if (loading) {
    return <div className="as-workflow-studio as-workflow-studio--loading"><div className="as-wf-skeleton as-wf-skeleton--header" /><div className="as-wf-skeleton as-wf-skeleton--body" /><span>Loading workflow…</span></div>;
  }
  if (error) {
    return <div className="as-workflow-studio as-workflow-studio--message"><AlertCircle size={22} /><strong>Workflow could not be loaded</strong><p>{error}</p>{onRetry ? <button type="button" className="as-wf-button as-wf-button--primary" onClick={onRetry}><RefreshCw size={15} /> Try again</button> : null}</div>;
  }
  if (!workflow) {
    return <div className="as-workflow-studio as-workflow-studio--message"><WorkflowIcon size={24} /><strong>No workflow selected</strong><p>Choose a workflow from its host-provided library.</p></div>;
  }

  const canActivate = Boolean(host?.activate && workflow.lifecycle === "draft");
  const canRun = Boolean(canRunPermission && (host?.run || onOpenRuns) && workflow.lifecycle === "active");
  const issueCount = validation?.issues.length ?? 0;

  return (
    <div className="as-workflow-studio">
      <header className="as-wf-header">
        {!hideIdentity&&<div className="as-wf-header__identity">
          {onClose ? <button type="button" className="as-wf-icon-button" onClick={onClose} aria-label="Close workflow editor"><X size={17} /></button> : null}
          <div className="as-wf-header__title">
            <div>{canEdit?<input className="as-wf-title-input" aria-label="Workflow title" maxLength={160} key={workflow.id+workflow.displayName} defaultValue={workflow.displayName} onFocus={event=>event.currentTarget.select()} onBlur={event=>{const title=event.currentTarget.value.trim();if(title&&title!==workflow.displayName)emitChange({...workflow,displayName:title});else event.currentTarget.value=workflow.displayName;}} onKeyDown={event=>{if(event.key==='Escape')event.currentTarget.value=workflow.displayName;if(event.key==='Enter'||event.key==='Escape')event.currentTarget.blur();}}/>:<strong>{workflow.displayName}</strong>}<span className={`as-wf-status as-wf-status--${workflow.lifecycle}`}>{workflow.lifecycle}</span></div>
            <p><code>{workflow.workflowKey}</code><span>Revision {workflow.revision}</span><span>{workflow.scopeType === "account" ? "Account workflow" : "Platform workflow"}</span></p>
          </div>
        </div>}
        <div className="as-wf-header__actions">
          <button type="button" className="as-wf-button" onClick={() => void handleValidate()} disabled={busy !== null}><CheckCircle2 size={15} />{host?.validate && canValidateSavedDraft ? "Validate" : "Check structure"}</button>
          {canActivate ? <button type="button" className="as-wf-button" onClick={() => void handleActivate()} disabled={busy !== null || !validateWorkflowGraph(workflow, { forActivation: true }).ok}><Check size={15} />{busy === "activate" ? "Publishing…" : "Publish"}</button> : null}
          {canRun ? <button type="button" className="as-wf-button as-wf-button--primary" onClick={() => host?.run ? void handleRun() : onOpenRuns?.()} disabled={busy !== null}><Play size={15} />{busy === "run" ? "Starting…" : "Run"}</button> : null}
          {canEdit ? <button type="button" className="as-wf-button as-wf-button--primary" onClick={() => void handleSave()} disabled={busy !== null || !dirty}><Save size={15} />{busy === "save" ? "Saving…" : dirty ? "Save draft" : "Saved"}</button> : <span className="as-wf-readonly"><ShieldCheck size={14} />View only</span>}
        </div>
      </header>

      {actionError ? <div className="as-wf-action-error" role="alert"><AlertCircle size={15} />{actionError}<button type="button" onClick={() => setActionError(null)} aria-label="Dismiss error"><X size={14} /></button></div> : null}

      <div className="as-wf-studio-body" data-inspector-open={inspectorOpen} data-palette-open={paletteOpen}>
        {paletteOpen ? <WorkflowStepPalette
          search={nodeSearch}
          onSearch={setNodeSearch}
          canEdit={canEdit}
          capabilities={capabilities}
          tools={tools}
          insertMode={insertEdgeIndex !== null}
          onAdd={addNode}
          onClose={() => { setPaletteOpen(false); setInsertEdgeIndex(null); }}
        /> : null}
        <section className="as-wf-editor-main">
          <div className="as-wf-editor-toolbar">
            <div className="as-wf-editor-toolbar__left">
              {canEdit ? (
                <button
                  type="button"
                  className={"as-wf-button" + (paletteOpen ? " as-wf-button--selected" : "")}
                  aria-expanded={paletteOpen}
                  aria-controls="as-wf-step-library"
                  onClick={() => { setInsertEdgeIndex(null); setPaletteOpen((value) => !value); setNodeSearch(""); }}
                >
                  {paletteOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
                  {paletteOpen ? "Hide steps" : "Add step"}
                </button>
              ) : null}
              <button type="button" className={`as-wf-button${connectMode ? " as-wf-button--selected" : ""}`} disabled={!canEdit || workflow.nodes.length < 2} aria-pressed={connectMode} onClick={() => { setConnectMode((value) => !value); setConnectFrom(null); setSelectedNodeKey(null); setSelectedEdgeIndex(null); }}><GitBranch size={15} />{connectMode ? "Cancel connection" : "Connect steps"}</button>
              {connectMode ? <span className="as-wf-connect-hint" aria-live="polite">{connectFrom
                ? "From " + (workflow.nodes.find((node) => node.nodeKey === connectFrom)?.title || "step") + " · choose the next step"
                : "Choose the starting step"}</span> : null}
            </div>
            <div className="as-wf-editor-toolbar__right">
              <span>{workflow.nodes.length} {workflow.nodes.length === 1 ? "step" : "steps"}</span><span>{workflow.edges.length} {workflow.edges.length === 1 ? "connection" : "connections"}</span>
              <button type="button" className="as-wf-icon-button" onClick={() => setInspectorOpen((value) => !value)} aria-label={inspectorOpen ? "Hide inspector" : "Show inspector"}>{inspectorOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}</button>
            </div>
          </div>

          <WorkflowCanvas
            graph={workflow}
            selectedNodeKey={selectedNodeKey}
            selectedEdgeIndex={selectedEdgeIndex}
            connectMode={connectMode}
            connectFrom={connectFrom}
            readOnly={!canEdit}
            statuses={statuses}
            onSelectNode={(key) => { setSelectedNodeKey(key); if (key) { setSelectedEdgeIndex(null); setInspectorOpen(true); } }}
            onSelectEdge={(index) => { setSelectedEdgeIndex(index); if (index != null) setSelectedNodeKey(null); }}
            onConnectNode={connectNode}
            onPositionsChange={updatePositions}
            onAutoLayout={autoLayout}
            onInsertEdge={index=>{setInsertEdgeIndex(index);setPaletteOpen(true);setNodeSearch("")}}
            onOpenTriggers={()=>{setInspectorOpen(false);onOpenTriggers?.();}}
            onOpenRuns={()=>{setInspectorOpen(false);onOpenRuns?.();}}
            onAddFirstStep={()=>{setInsertEdgeIndex(null);setPaletteOpen(true);setNodeSearch("")}}
          />

          {validation ? <ValidationPanel result={validation} hostChecked={validationHostChecked} /> : null}
          {latestRun ? <RunPanel run={latestRun} steps={runSteps} busy={runActionBusy} canApprove={canApprove} onRefresh={host?.getRun ? handleRefreshRun : undefined} onControl={host?.controlRun ? handleRunControl : undefined} onDecision={canApprove && host?.decideApproval ? handleApprovalDecision : undefined} /> : null}
        </section>

        {inspectorOpen ? (
          <aside className="as-wf-inspector">
            <div className="as-wf-inspector-header"><strong>{selectedNode ? "Step settings" : selectedEdge ? "Connection settings" : "Workflow settings"}</strong><button type="button" className="as-wf-icon-button" aria-label="Close properties" onClick={()=>setInspectorOpen(false)}><X size={16}/></button></div>
            <WorkflowInspector
              graph={workflow}
              selectedNode={selectedNode}
              selectedEdge={selectedEdge}
              selectedEdgeIndex={selectedEdgeIndex}
              canEdit={canEdit}
              capabilities={capabilities}
              tools={tools}
              onGraphChange={emitChange}
              onDeleteNode={deleteNode}
              onDeleteEdge={deleteEdge}
            />
          </aside>
        ) : null}
      </div>
      <footer className="as-wf-footer">
        <span><Activity size={13} />{canEdit ? "Draft editing is enabled by the host" : "Read-only · host save capability not supplied"}</span>
        <span>{issueCount ? `${issueCount} structural issue${issueCount === 1 ? "" : "s"}` : "Changes and execution remain host-owned"}</span>
      </footer>
    </div>
  );
}
