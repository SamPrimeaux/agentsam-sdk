import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readWorkflowPath,
  selectWorkflowEdge,
  validateWorkflowEdge,
  validateWorkflowOutgoingEdges,
} from './workflow-edge-routing.js';

const edge = (fromNodeKey, toNodeKey, conditionType, condition = {}, priority = 0, extra = {}) => ({
  fromNodeKey, toNodeKey, conditionType, condition, priority, ...extra,
});

test('reads bounded JSON paths used by saved workflow conditions', () => {
  const context = { prior_outputs: { plan: { parsed: { reference_required: true } } } };
  assert.equal(readWorkflowPath(context, '$.prior_outputs.plan.parsed.reference_required'), true);
  assert.equal(readWorkflowPath({ rows: [{ state: 'ready' }] }, '$.rows[0].state'), 'ready');
  assert.equal(readWorkflowPath(context, '$.__proto__.constructor'), undefined);
  assert.equal(readWorkflowPath(context, '$.prior_outputs.missing'), undefined);
});

test('routes true/false field branches using prior step outputs', () => {
  const node = { nodeKey: 'reference_gate', kind: 'branch' };
  const graph = { edges: [
    edge('reference_gate', 'reference', 'field', { path: '$.prior_outputs.plan.parsed.reference_required', operator: 'eq', value: true }, 0),
    edge('reference_gate', 'generate', 'field', { path: '$.prior_outputs.plan.parsed.reference_required', operator: 'eq', value: false }, 1),
  ] };
  const context = { prior_outputs: { plan: { parsed: { reference_required: true } } } };
  assert.equal(selectWorkflowEdge(graph, node, context)?.toNodeKey, 'reference');
  assert.equal(selectWorkflowEdge(graph, node, { prior_outputs: { plan: { parsed: { reference_required: false } } } })?.toNodeKey, 'generate');
  assert.equal(validateWorkflowOutgoingEdges(graph, node), null);
});

test('routes status conditions and uses an always edge only as fallback', () => {
  const node = { nodeKey: 'agent', kind: 'agent' };
  const graph = { edges: [
    edge('agent', 'retry', 'status', { from_status: 'failed' }, 0),
    edge('agent', 'done', 'always', {}, 10),
  ] };
  assert.equal(selectWorkflowEdge(graph, node, {}, 'failed')?.toNodeKey, 'retry');
  assert.equal(selectWorkflowEdge(graph, node, {}, 'success')?.toNodeKey, 'done');
  assert.equal(validateWorkflowOutgoingEdges(graph, node), null);
});

test('rejects unsafe or incomplete conditions and ambiguous outgoing routes', () => {
  const node = { nodeKey: 'branch', kind: 'branch' };
  assert.match(validateWorkflowEdge(edge('branch', 'a', 'field', { path: '$.__proto__.x', value: true }), node), /valid field path/);
  assert.match(validateWorkflowEdge(edge('branch', 'a', 'field', { path: '$.x', operator: 'run' }), node), /comparison/);
  assert.match(validateWorkflowOutgoingEdges({ edges: [
    edge('branch', 'a', 'field', { path: '$.x', value: 'a' }, 0),
    edge('branch', 'b', 'field', { path: '$.x', value: 'b' }, 0),
  ] }, node), /fallback|true and false/);
});

test('rejected approvals never follow an unconditional fallback', () => {
  const node = { nodeKey: 'approval', kind: 'approval' };
  const graph = { edges: [
    edge('approval', 'next', 'always'),
  ] };
  assert.equal(selectWorkflowEdge(graph, node, {}, 'rejected'), null);
  assert.equal(selectWorkflowEdge(graph, node, {}, 'success')?.toNodeKey, 'next');
});
