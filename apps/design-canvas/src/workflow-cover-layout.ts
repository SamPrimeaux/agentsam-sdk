import type { WorkflowGraph } from '@inneranimalmedia/agentsam-workbench/workflows';

export type WorkflowCoverGraph = Pick<WorkflowGraph, 'entryNodeKey' | 'nodes' | 'edges'>;
const width = 256;
const height = 128;
const maxColumns = 5;
const maxRows = 3;
const maxNodes = 9;

/** Project real workflow topology into a bounded cover, not an editable canvas. */
export function workflowCoverLayout({ nodes, edges, entryNodeKey }: WorkflowCoverGraph) {
  const index = new Map(nodes.map(node => [node.nodeKey, node]));
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!index.has(edge.fromNodeKey) || !index.has(edge.toNodeKey)) continue;
    const targets = outgoing.get(edge.fromNodeKey) ?? [];
    targets.push(edge.toNodeKey);
    outgoing.set(edge.fromNodeKey, targets);
  }
  const visited = new Set<string>();
  const columns: typeof nodes[] = Array.from({ length: maxColumns }, () => []);
  let shown = 0;
  function visit(root: string) {
    if (visited.has(root)) return;
    visited.add(root);
    const queue = [{ key: root, depth: 0 }];
    for (let i = 0; i < queue.length; i++) {
      const { key, depth } = queue[i];
      const column = columns[depth];
      if (column && column.length < maxRows && shown < maxNodes) {
        column.push(index.get(key)!);
        shown++;
      }
      for (const target of outgoing.get(key) ?? []) {
        if (!visited.has(target)) {
          visited.add(target);
          queue.push({ key: target, depth: depth + 1 });
        }
      }
    }
  }
  // A draft need not have an entry, and disconnected steps are still real.
  if (entryNodeKey && index.has(entryNodeKey)) visit(entryNodeKey);
  for (const node of nodes) if (columns[0].length < maxRows) visit(node.nodeKey);

  const groups = columns.filter(column => column.length);
  const stepW = groups.length <= 3 ? 42 : 32;
  const columnGap = Math.min(66, (width - 58) / Math.max(1, groups.length - 1));
  const positioned = groups.flatMap((column, x) => column.map((node, y) => ({
    node,
    x: width / 2 + (x - (groups.length - 1) / 2) * columnGap,
    y: height / 2 + (y - (column.length - 1) / 2) * 33,
  })));
  const byId = new Map(positioned.map(item => [item.node.nodeKey, item]));
  const pairs = new Set<string>();
  const lines = edges.flatMap(edge => {
    const from = byId.get(edge.fromNodeKey), to = byId.get(edge.toNodeKey);
    const key = JSON.stringify([edge.fromNodeKey, edge.toNodeKey]);
    if (!from || !to || pairs.has(key)) return [];
    pairs.add(key);
    return [{ key, from, to }];
  });
  return { positioned, lines, hidden: nodes.length - positioned.length, width, height, stepW };
}
