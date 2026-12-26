// Structured fork/join for workflow graphs: parallel -> isolated paths -> one join.
// Engine independent: no Cloudflare or D1 here. The host supplies how a path runs,
// so another executor can reuse the same graph rules and fan-out behaviour.

// Returns the graph problems, the fork/join blocks and a stable dependency order.
export function planParallel(graph) {
  const nodes = new Map(graph.nodes.map(node => [node.nodeKey, node]));
  const outgoing = key => graph.edges.filter(edge => edge.fromNodeKey === key);
  const errors = [];
  const blocks = new Map();
  const branchNodeKeys = new Set();
  const owner = new Map(); // node key -> "parallelKey/startKey"
  const claimedJoins = new Set();

  for (const node of graph.nodes.filter(item => item.kind === 'parallel')) {
    const starts = outgoing(node.nodeKey);
    const fail = message => errors.push(node.title + ': ' + message);
    if (starts.length < 2) { fail('connect at least two paths.'); continue; }
    if (starts.some(edge => edge.conditionType !== 'always' || edge.isFallback)) {
      fail('every parallel path must be an unconditional connection.');
      continue;
    }
    if (new Set(starts.map(edge => edge.toNodeKey)).size !== starts.length) { fail('each path needs its own first step.'); continue; }
    const max = node.config?.max_concurrency;
    if (max !== undefined && !(Number.isSafeInteger(max) && max >= 1)) fail('max_concurrency must be a positive whole number.');

    const joins = new Set();
    const branches = [];
    let valid = true;
    for (const { toNodeKey: startKey } of starts) {
      const label = node.nodeKey + '/' + startKey;
      const members = new Set();
      const queue = [startKey];
      while (queue.length) {
        const key = queue.shift();
        if (members.has(key)) continue;
        const step = nodes.get(key);
        if (!step) { valid = false; continue; }
        if (step.kind === 'join') {
          if (key === startKey) { fail('each path needs at least one step before the join.'); valid = false; }
          joins.add(key);
          continue;
        }
        if (['parallel', 'output', 'approval'].includes(step.kind)) {
          fail((step.kind === 'output' || step.kind === 'approval' ? 'a parallel path cannot contain an ' : 'a parallel path cannot contain a ') + step.kind + ' step.');
          valid = false;
          continue;
        }
        if (owner.has(key)) { fail('parallel paths cannot share a step before the join.'); valid = false; continue; }
        members.add(key);
        const next = outgoing(key);
        if (!next.length) { fail('every path must end at a join.'); valid = false; }
        queue.push(...next.map(edge => edge.toNodeKey));
      }
      for (const key of members) { owner.set(key, label); branchNodeKeys.add(key); }
      branches.push({ startKey, nodeKeys: members });
    }
    if (!valid) continue;
    if (joins.size !== 1) { fail('all paths must meet at the same join.'); continue; }
    const [joinKey] = joins;
    if (claimedJoins.has(joinKey)) { fail('a join can close only one parallel step.'); continue; }
    claimedJoins.add(joinKey);
    blocks.set(node.nodeKey, { joinKey, branches, maxConcurrency: max });

    for (const edge of graph.edges) {
      const into = owner.get(edge.toNodeKey);
      const isEntry = edge.fromNodeKey === node.nodeKey;
      if (into?.startsWith(node.nodeKey + '/') && !isEntry && owner.get(edge.fromNodeKey) !== into) {
        fail('connections cannot enter a parallel path from outside it.');
      }
      if (edge.toNodeKey === joinKey && !owner.get(edge.fromNodeKey)?.startsWith(node.nodeKey + '/')) {
        fail('only its own parallel paths can lead into the join.');
      }
    }
  }
  for (const node of graph.nodes.filter(item => item.kind === 'join')) {
    if (!claimedJoins.has(node.nodeKey)) errors.push(node.title + ': a join must close a parallel step.');
  }
  if (branchNodeKeys.has(graph.entryNodeKey)) errors.push('Start the workflow before the parallel paths.');

  return { errors: [...new Set(errors)], blocks, branchNodeKeys, order: dependencyOrder(graph) };
}

// Unique per node and identical on every replay, so receipts and call indexes do
// not depend on which path happens to finish first.
function dependencyOrder(graph) {
  const waiting = new Map(graph.nodes.map(node => [node.nodeKey, 0]));
  for (const edge of graph.edges) waiting.set(edge.toNodeKey, (waiting.get(edge.toNodeKey) || 0) + 1);
  const ready = graph.nodes.map(node => node.nodeKey).filter(key => !waiting.get(key));
  const order = new Map();
  while (ready.length) {
    const key = ready.shift();
    order.set(key, order.size);
    for (const edge of graph.edges.filter(item => item.fromNodeKey === key)) {
      waiting.set(edge.toNodeKey, waiting.get(edge.toNodeKey) - 1);
      if (!waiting.get(edge.toNodeKey)) ready.push(edge.toNodeKey);
    }
  }
  return order;
}

// Runs every path, at most `limit` at a time. A failed path does not abandon its
// siblings: all of them settle first, then the first failure is raised.
export async function runBranches(branches, limit, run) {
  const results = new Array(branches.length);
  const failures = [];
  let next = 0;
  async function worker() {
    while (next < branches.length) {
      const index = next++;
      try { results[index] = await run(branches[index]); }
      catch (error) { failures.push(error); }
    }
  }
  const width = Math.min(limit || branches.length, branches.length);
  await Promise.all(Array.from({ length: width }, worker));
  if (failures.length) throw failures[0];
  return results;
}
