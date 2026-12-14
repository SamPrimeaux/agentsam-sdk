import { validateWorkflowGraph } from "../../../packages/agentsam-workbench/dist/workflows/model.js";

export function slugifyWorkflowKey(value) {
  return String(value ?? "workflow")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "workflow";
}

export function createBlankWorkflow(name = "Untitled workflow") {
  const suffix = Date.now().toString(36);
  return {
    id: `wf_local_${suffix}`,
    workflowKey: `local-workflow-${suffix}`,
    revision: 0,
    scopeType: "account",
    displayName: name,
    description: "A local workflow workspace. Add steps, connect them, and check the graph before running a dry-run.",
    lifecycle: "draft",
    entryNodeKey: null,
    nodes: [],
    edges: [],
    metadata: { origin: "workflow-lab", executionMode: "local-dry-run" },
  };
}

export function validateLocalWorkflow(graph, options = {}) {
  return validateWorkflowGraph(graph, options);
}

/**
 * A deterministic graph dry-run for local UI development.
 * It does not invoke agent models, capabilities, tools, providers, approvals,
 * remote APIs, or the durable AgentSam workflow runtime.
 */
export function simulateWorkflow(graph, input = {}) {
  const validation = validateWorkflowGraph(graph, { forActivation: true });
  if (!validation.ok) {
    const details = validation.issues.filter((issue) => issue.severity === "error").map((issue) => issue.message);
    throw new Error(`Workflow structure is not ready:\n${details.join("\n")}`);
  }

  const startedAt = Date.now();
  const nodeByKey = new Map(graph.nodes.map((node) => [node.nodeKey, node]));
  const outgoing = new Map(graph.nodes.map((node) => [node.nodeKey, []]));
  for (const edge of graph.edges) {
    if (outgoing.has(edge.fromNodeKey)) outgoing.get(edge.fromNodeKey).push(edge);
  }
  for (const edges of outgoing.values()) {
    edges.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
  }

  const queue = graph.entryNodeKey ? [graph.entryNodeKey] : [];
  const visited = new Set();
  const ordered = [];
  while (queue.length) {
    const nodeKey = queue.shift();
    if (visited.has(nodeKey)) continue;
    const node = nodeByKey.get(nodeKey);
    if (!node) continue;
    visited.add(nodeKey);
    ordered.push(node);
    for (const edge of outgoing.get(nodeKey) ?? []) queue.push(edge.toNodeKey);
  }

  const skipped = graph.nodes.filter((node) => !visited.has(node.nodeKey));
  const steps = [
    ...ordered.map((node, index) => ({
      id: `localstep_${startedAt.toString(36)}_${index}`,
      nodeKey: node.nodeKey,
      kind: node.kind,
      stepType: node.kind,
      status: "success",
      attempt: 1,
      startedAt: startedAt + index,
      completedAt: startedAt + index + 1,
      durationMs: 1,
      outputSummary: node.kind === "branch"
        ? "Dry-run traversed outgoing paths; branch conditions were not evaluated."
        : "Graph step reached. No model, tool, or provider was invoked.",
      input: { testInput: input },
      output: { simulated: true, nodeKey: node.nodeKey, kind: node.kind },
      metadata: { executionMode: "local-dry-run", sideEffects: false },
    })),
    ...skipped.map((node, index) => ({
      id: `localstep_${startedAt.toString(36)}_skipped_${index}`,
      nodeKey: node.nodeKey,
      kind: node.kind,
      stepType: node.kind,
      status: "skipped",
      attempt: 0,
      outputSummary: "Not reachable from the configured entry step in this graph trace.",
      metadata: { executionMode: "local-dry-run", sideEffects: false },
    })),
  ];

  const completedAt = Date.now();
  const summary = {
    id: `localrun_${startedAt.toString(36)}`,
    status: "completed",
    triggerKind: "local_simulation",
    createdAt: startedAt,
    startedAt,
    completedAt,
    durationMs: Math.max(1, completedAt - startedAt),
  };

  return {
    summary,
    steps,
    trace: ordered.map((node) => ({ nodeKey: node.nodeKey, kind: node.kind, title: node.title })),
    note: "Local graph dry-run only. No agent, capability, tool, provider, approval, or remote workflow was executed. All outgoing branches are traversed; branch conditions are not evaluated.",
  };
}
