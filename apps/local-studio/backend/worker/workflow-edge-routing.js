const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const operators = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'truthy']);

function pathParts(path) {
  if (typeof path !== 'string' || !path.trim() || path.length > 512) return null;
  let source = path.trim();
  if (source.startsWith('$')) source = source.slice(1);
  const parts = [];
  let index = 0;
  while (index < source.length) {
    if (source[index] === '.') { index += 1; continue; }
    if (source[index] === '[') {
      const end = source.indexOf(']', index + 1);
      if (end < 0) return null;
      const raw = source.slice(index + 1, end).trim();
      const quoted = /^(?:'([^']+)'|"([^"]+)")$/.exec(raw);
      const part = quoted ? (quoted[1] || quoted[2]) : raw;
      if (!/^(?:\d{1,6}|[A-Za-z0-9_-]{1,100})$/.test(part) || forbidden.has(part)) return null;
      parts.push(part);
      index = end + 1;
      continue;
    }
    const start = index;
    while (index < source.length && source[index] !== '.' && source[index] !== '[') index += 1;
    const part = source.slice(start, index);
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(part) || forbidden.has(part)) return null;
    parts.push(part);
    if (parts.length > 24) return null;
  }
  return parts;
}

export function readWorkflowPath(root, path) {
  const parts = pathParts(path);
  if (!parts) return undefined;
  let value = root;
  for (const part of parts) {
    if (value === null || value === undefined) return undefined;
    if (Array.isArray(value)) {
      if (!/^\d+$/.test(part)) return undefined;
      value = value[Number(part)];
    } else if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, part)) {
      value = value[part];
    } else {
      return undefined;
    }
  }
  return value;
}

function compare(actual, operator, expected) {
  switch (operator) {
    case 'eq': return actual === expected;
    case 'neq': return actual !== expected;
    case 'gt': return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
    case 'gte': return typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
    case 'lt': return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
    case 'lte': return typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
    case 'contains': return Array.isArray(actual) ? actual.includes(expected) : typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected);
    case 'exists': return actual !== undefined && actual !== null;
    case 'truthy': return Boolean(actual);
    default: return false;
  }
}

function branchPath(edge, node) {
  const condition = edge.condition && typeof edge.condition === 'object' ? edge.condition : {};
  if (typeof condition.path === 'string') return condition.path;
  const field = typeof condition.branch_field === 'string' ? condition.branch_field : node?.config?.branch_field;
  const source = typeof condition.source === 'string' ? condition.source : node?.config?.source;
  if (!field || !/^[A-Za-z0-9_-]{1,100}$/.test(field)) return null;
  const normalizedSource = String(source || 'prior_output').replace(/^\$\.?/, '').replace(/^\.+|\.+$/g, '');
  return '$.' + [normalizedSource, field].filter(Boolean).join('.');
}

export function validateWorkflowEdge(edge, node) {
  const type = edge?.conditionType || 'always';
  if (!['always', 'status', 'field', 'branch'].includes(type)) return 'Choose a supported connection condition.';
  if (edge?.isFallback && type !== 'always') return 'A fallback connection must use the default condition.';
  if (type === 'status') {
    const condition = edge.condition && typeof edge.condition === 'object' ? edge.condition : {};
    if (!['success', 'failed', 'rejected', 'skipped'].includes(condition.from_status || 'success')) return 'Choose a supported step status.';
  }
  if (type === 'field' || type === 'branch') {
    const condition = edge.condition && typeof edge.condition === 'object' ? edge.condition : {};
    const path = type === 'branch' ? branchPath(edge, node) : condition.path;
    if (!pathParts(path)) return 'Add a valid field path for this connection.';
    const operator = condition.operator || 'eq';
    if (!operators.has(operator)) return 'Choose a supported field comparison.';
    if (!['exists', 'truthy'].includes(operator) && !Object.prototype.hasOwnProperty.call(condition, 'value') && !Object.prototype.hasOwnProperty.call(condition, 'branch_key')) {
      return 'Add a comparison value for this connection.';
    }
  }
  return null;
}

export function selectWorkflowEdge(graph, node, context, status = 'success') {
  const outgoing = graph.edges.filter(edge => edge.fromNodeKey === node.nodeKey);
  if (!outgoing.length) return null;
  const fallback = outgoing.filter(edge => edge.isFallback === true || edge.conditionType === 'always');
  const conditional = outgoing.filter(edge => !fallback.includes(edge)).sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0));
  for (const edge of conditional) {
    const condition = edge.condition && typeof edge.condition === 'object' ? edge.condition : {};
    let matched = false;
    if (edge.conditionType === 'status') {
      matched = status === (condition.from_status || 'success');
    } else if (edge.conditionType === 'field' || edge.conditionType === 'branch') {
      const path = edge.conditionType === 'branch' ? branchPath(edge, node) : condition.path;
      const actual = readWorkflowPath(context, path);
      const expected = Object.prototype.hasOwnProperty.call(condition, 'value') ? condition.value : condition.branch_key;
      matched = compare(actual, condition.operator || 'eq', expected);
    }
    if (matched) return edge;
  }
  if (status === 'rejected') return null;
  return fallback.sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0))[0] || null;
}

export function validateWorkflowOutgoingEdges(graph, node) {
  const outgoing = graph.edges.filter(edge => edge.fromNodeKey === node.nodeKey);
  if (node.kind === 'parallel') return null; // fan-out rules live in workflow-parallel.js
  if (node.kind === 'output') return outgoing.length ? 'An output step cannot have outgoing connections.' : null;
  if (!outgoing.length) return 'Connect every non-output step to another step.';
  const fallback = outgoing.filter(edge => edge.isFallback === true || edge.conditionType === 'always');
  if (fallback.length > 1) return 'Use only one fallback connection from each step.';
  if (outgoing.length > 1 && fallback.length === 0) {
    const conditions = outgoing.map(edge => edge.condition || {});
    const booleanPair = conditions.length === 2 &&
      outgoing.every(edge => edge.conditionType === 'field' && (edge.condition?.operator || 'eq') === 'eq') &&
      conditions[0].path === conditions[1].path &&
      new Set(conditions.map(condition => condition.value)).size === 2 &&
      conditions.some(condition => condition.value === true) &&
      conditions.some(condition => condition.value === false);
    if (!booleanPair) return 'Add one fallback connection or cover both true and false outcomes.';
  }
  const priorities = outgoing.map(edge => Number(edge.priority || 0));
  if (new Set(priorities).size !== priorities.length) return 'Give each outgoing connection a different priority.';
  return null;
}
