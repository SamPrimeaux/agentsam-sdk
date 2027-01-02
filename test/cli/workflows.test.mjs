import assert from 'node:assert/strict';
import test from 'node:test';
import { ago, resolveWorkflow, reviewWorkflow, runWorkflows } from '../../src/commands/workflows.js';

const node = (nodeKey, kind = 'action', extra = {}) => ({ nodeKey, kind, title: nodeKey.toUpperCase(), capabilityKey: kind === 'action' ? 'x.y' : null, ...extra });
const wf = (over = {}) => ({ id: 'wf_aaaaaaaa11', workflowKey: 'nightly', displayName: 'Nightly deploy', revision: 3, lifecycle: 'draft', entryNodeKey: 'a', nodes: [node('a'), node('b'), node('c', 'output')], edges: [{ fromNodeKey: 'a', toNodeKey: 'b', priority: 0 }, { fromNodeKey: 'b', toNodeKey: 'c', priority: 0 }], updatedAt: 1000, ...over });

test('review orders steps from the entry and reports problems in plain words', () => {
  assert.deepEqual(reviewWorkflow(wf()).steps.map((n) => n.nodeKey), ['a', 'b', 'c']);
  assert.equal(reviewWorkflow(wf()).problems.length, 0);
  const bad = reviewWorkflow(wf({ entryNodeKey: null }));
  assert.match(bad.problems[0], /No starting step/);
  const dead = reviewWorkflow(wf({ edges: [{ fromNodeKey: 'a', toNodeKey: 'b', priority: 0 }], nodes: [node('a'), node('b'), node('z')] }));
  assert.ok(dead.problems.some((p) => /"Z" is never reached/.test(p)));
  assert.ok(dead.problems.some((p) => /"B" leads nowhere/.test(p)));
  assert.match(reviewWorkflow(wf({ nodes: [], edges: [] })).problems[0], /no steps yet/);
});

test('names resolve by id, key, exact then partial name; ambiguity is explained', () => {
  const list = [wf(), wf({ id: 'wf_bbbbbbbb22', workflowKey: 'weekly', displayName: 'Weekly deploy' })];
  assert.equal(resolveWorkflow(list, 'wf_bbbbbbbb22').workflow.workflowKey, 'weekly');
  assert.equal(resolveWorkflow(list, 'nightly').workflow.id, 'wf_aaaaaaaa11');
  assert.equal(resolveWorkflow(list, 'nightly deploy').workflow.id, 'wf_aaaaaaaa11');
  assert.match(resolveWorkflow(list, 'deploy').error, /More than one/);
  assert.match(resolveWorkflow(list, 'zzz').error, /No workflow matches/);
  assert.equal(ago(1000, 1000 * 1000 + 7200_000), '2 h ago');
});

function harness(list, runs = []) {
  const calls = [];
  const request = async (path, o = {}) => {
    calls.push({ path, ...o });
    if (o.method === 'PUT') return { ...o.body, revision: (o.body.revision || 0) + 1 };
    return path.includes('/runs') ? runs : list;
  };
  const out = [];
  return { calls, out, opts: { request, write: (v) => out.push(v), env: {} } };
}

test('list, review and runs print human wording', async () => {
  const h = harness([wf(), wf({ id: 'wf_cccccccc33', displayName: 'Live one', workflowKey: 'live', lifecycle: 'active' })], [{ id: 'wrun_1', workflowName: 'Live one', status: 'failed', error: { message: 'deploy timed out' }, createdAt: 1 }]);
  assert.equal(await runWorkflows(['list', '--all'], h.opts), 0);
  assert.match(h.out.join(''), /Nightly deploy\s+draft\s+3 steps/);
  assert.match(h.calls[0].path, /lifecycle=all/);
  h.out.length = 0;
  assert.equal(await runWorkflows(['review', 'Live', 'one'], h.opts), 0);
  assert.match(h.out.join(''), /FAILED — deploy timed out/);
  h.out.length = 0;
  assert.equal(await runWorkflows(['runs'], h.opts), 0);
  assert.match(h.out.join(''), /Live one\s+FAILED/);
});

test('plain list shows active workflows and says how many retired ones it left out', async () => {
  const h = harness([wf(), wf({ id: 'wf_cccccccc33', displayName: 'Live one', lifecycle: 'active' }), wf({ id: 'wf_dddddddd44', displayName: 'Old one', lifecycle: 'retired' })]);
  assert.equal(await runWorkflows([], h.opts), 0);
  const text = h.out.join('');
  assert.match(h.calls[0].path, /lifecycle=all/);
  assert.ok(text.indexOf('Live one') < text.indexOf('Nightly deploy'));
  assert.doesNotMatch(text, /Old one/);
  assert.match(text, /1 active · 1 draft\n\s+1 retired not shown/);
  h.out.length = 0;
  await runWorkflows(['--all'], h.opts);
  assert.match(h.out.join(''), /Old one\s+retired/);
});

test('create sends a draft at revision 0; edit saves with the current revision; active workflows refuse editing', async () => {
  const h = harness([wf(), wf({ id: 'wf_cccccccc33', displayName: 'Live one', workflowKey: 'live', lifecycle: 'active' })]);
  assert.equal(await runWorkflows(['create', 'My New Flow', '--describe', 'for tests'], h.opts), 0);
  const put = h.calls.find((c) => c.method === 'PUT').body;
  assert.match(put.id, /^wf_[0-9a-f]{16}$/);
  assert.equal(put.revision, 0); assert.equal(put.workflowKey, 'my-new-flow'); assert.equal(put.description, 'for tests');

  h.calls.length = 0;
  const rc = await runWorkflows(['edit', 'nightly', '--rename', 'Nightly deploy v2'], h.opts); assert.equal(rc, 0, h.out.join(''));
  const edit = h.calls.find((c) => c.method === 'PUT').body;
  assert.equal(edit.displayName, 'Nightly deploy v2'); assert.equal(edit.revision, 3); assert.equal(edit.nodes.length, 3);

  h.calls.length = 0; h.out.length = 0;
  assert.equal(await runWorkflows(['edit', 'Live one', '--rename', 'x'], h.opts), 1);
  assert.match(h.out.join(''), /only drafts can be edited/);
  assert.equal(h.calls.some((c) => c.method === 'PUT'), false);
});

test('editor flow: unchanged text saves nothing; invalid JSON saves nothing', async () => {
  const h = harness([wf()]);
  h.opts.editor = (text) => text;
  await runWorkflows(['edit', 'nightly'], h.opts);
  assert.match(h.out.join(''), /No changes/);
  assert.equal(h.calls.some((c) => c.method === 'PUT'), false);
  h.out.length = 0; h.opts.editor = () => '{ nope';
  assert.equal(await runWorkflows(['edit', 'nightly'], h.opts), 1);
  assert.match(h.out.join(''), /not valid JSON/);
});

test('built-in eval template imports the packaged graph and avoids duplicate workflow keys', async () => {
  const h = harness([]);
  assert.equal(await runWorkflows(['create','Agent trace and evaluation','--template','agent-trace-evaluation'], h.opts),0);
  const created=h.calls.find(c=>c.method==='PUT').body;
  assert.equal(created.entryNodeKey,'classify');
  assert.equal(created.nodes.length,4);
  assert.equal(created.nodes.filter(n=>n.kind==='approval').length,2);
  const existing=harness([{...created,lifecycle:'draft'}]);
  assert.equal(await runWorkflows(['create','Agent trace and evaluation','--template','agent-trace-evaluation'], existing.opts),1);
  assert(!existing.calls.some(c=>c.method==='PUT'));
  assert.equal(await runWorkflows(['create','X','--template','../../secret'], existing.opts),1);
  assert.equal(await runWorkflows(['create','X','--template','agent-trace-evaluation','--from','file'], existing.opts),1);
});

test('Superbash template routes the registered terminal operation and cannot auto-approve', async () => {
  const h = harness([]);
  assert.equal(await runWorkflows(['create','Superbash job','--template','superbash-job'], h.opts), 0);
  const graph = h.calls.find(c => c.method === 'PUT').body;
  assert.equal(graph.nodes[0].capabilityKey, 'terminal.execute');
  assert.equal(graph.nodes[0].config.authorized_operation, 'sam.superbash');
  assert.equal(graph.nodes[0].config.requires_approval, true);
  assert.deepEqual(graph.inputSchema.required, ['connection_id','cwd','script','timeout_ms']);
});
