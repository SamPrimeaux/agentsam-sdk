import test from 'node:test';
import assert from 'node:assert/strict';
import { workflowCoverLayout } from '../src/workflow-cover-layout.ts';

const node = (nodeKey, kind = 'action') => ({ nodeKey, title: nodeKey, kind });
const edge = (fromNodeKey, toNodeKey) => ({ fromNodeKey, toNodeKey, conditionType: 'always' });

test('draft cover draws real branches and joins without linking disconnected steps', () => {
  const nodes = [node('isolated'), node('decision', 'branch'), node('yes'), node('no'), node('done', 'output')];
  const edges = [edge('decision','yes'),edge('decision','no'),edge('yes','done'),edge('no','done'),edge('missing','yes')];
  const cover = workflowCoverLayout({ nodes, edges, entryNodeKey: 'decision' });
  const at = key => cover.positioned.find(p => p.node.nodeKey === key);
  assert.ok(at('decision').x < at('yes').x && at('yes').x < at('done').x);
  assert.equal(at('yes').x, at('no').x);
  assert.notEqual(at('yes').y, at('no').y);
  assert.deepEqual(cover.lines.map(({from,to}) => [from.node.nodeKey,to.node.nodeKey]), [
    ['decision','yes'],['decision','no'],['yes','done'],['no','done'],
  ]);
  assert.ok(at('isolated'));
  assert.equal(cover.hidden, 0);
});

test('covers are bounded, preserve cycles and gracefully handle an empty draft', () => {
  const nodes = Array.from({length: 40}, (_, i) => node('s' + i));
  const edges = nodes.slice(1).map((n, i) => edge(nodes[i].nodeKey, n.nodeKey));
  const cover = workflowCoverLayout({ nodes, edges: [...edges,edge('s2','s0'),edge('s0','s0')], entryNodeKey:'s0' });
  assert.equal(cover.positioned.length, 5);
  assert.equal(cover.hidden, 35);
  assert.ok(cover.lines.some(({from,to}) => from.node.nodeKey === 's2' && to.node.nodeKey === 's0'));
  assert.ok(cover.lines.some(({from,to}) => from === to));
  assert.equal(workflowCoverLayout({nodes:[],edges:[]}).positioned.length,0);
});
