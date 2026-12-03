import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { handleWorkflowCanvasRequest, loadAccountWorkflow } from './work-workflows.js';
import { executeCanvasWorkflow } from './work-workflow-runtime.js';

function fixture(t) {
  const DB = createSqliteD1();
  DB.exec(readFileSync(new URL('../../scripts/workflow-canvas-schema.sql', import.meta.url), 'utf8'));
  t.after(() => DB.close());
  const instances = new Map();
  const env = { DB, AGENTSAM_WAI: { run: async () => ({ response: { message: 'done' } }) }, CANVAS_WORKFLOW: {
    async create({ id, params }) {
      assert(!instances.has(id));
      const state = { status: 'queued' };
      const instance = { params, status: async () => ({ ...state }),
        pause: async () => { state.status = 'paused'; },
        resume: async () => { state.status = 'running'; },
        terminate: async () => { state.status = 'terminated'; } };
      instances.set(id, instance);
      return instance;
    },
    async get(id) { if (!instances.has(id)) throw new Error('missing instance'); return instances.get(id); },
  } };
  const id = 'wf_canvas_test_0001';
  const graph = { id, workflowKey: 'canvas.test', revision: 0, displayName: 'Workflow', entryNodeKey: 'write',
    inputSchema: { type: 'object', required: ['evidence'] },
    outputSchema: { type: 'object', required: ['message'] },
    nodes: [{ nodeKey: 'write', kind: 'agent', title: 'Summarize', config: { system_prompt: 'Summarize evidence' } },
      { nodeKey: 'done', kind: 'output', title: 'Return' }],
    edges: [{ fromNodeKey: 'write', toNodeKey: 'done', conditionType: 'always' }] };
  const invoke = (path, method, body, { account = 'acct_a', key, origin } = {}) => handleWorkflowCanvasRequest(
    new Request('https://studio.example/api/work/workflows' + path, {
      method, headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}), ...(origin ? { origin } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, account, 'user_a');
  return { DB, env, id, graph, invoke, instances };
}

test('analyze and publish gate the exact saved revision and reject unsupported graphs', async t => {
  const f = fixture(t);
  const { id, invoke, graph } = f;
  const blocked = { ...graph, nodes: [{ nodeKey: 'write', kind: 'approval', title: 'Review' }, graph.nodes[1]] };
  assert.equal((await invoke('', 'PUT', blocked)).status, 200);
  const report = await (await invoke('/'+id+'/analyze', 'POST', {})).json();
  assert.equal(report.runnable, false);
  assert.match(report.errors.join(' '), /approval steps/);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 1 })).status, 422);
  const saved = await (await invoke('', 'PUT', { ...graph, revision: 1 })).json();
  assert.equal(saved.revision, 2);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 1 })).status, 409);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 2 }, { account: 'acct_b' })).status, 404);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 2 }, { origin: 'https://other.example' })).status, 403);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 2 })).status, 200);
  assert.equal((await (await invoke('', 'GET')).json())[0].lifecycle, 'active');
  assert.equal((await invoke('', 'PUT', saved)).status, 409);
});

test('runs require valid input; repeated starts use one native instance; execution persists real output', async t => {
  const { id, invoke, graph, instances, env } = fixture(t);
  const start = '/'+id+'/start';
  const req = { input: { evidence: ['checked'] } };
  const options = { key: 'stable-request' };
  await invoke('', 'PUT', graph);
  assert.equal((await invoke(start, 'POST', req, options)).status, 409);
  await invoke('/'+id+'/publish', 'POST', { revision: 1 });
  assert.equal((await invoke(start, 'POST', {}, options)).status, 400);
  const a = await (await invoke(start, 'POST', req, options)).json();
  const b = await (await invoke(start, 'POST', req, options)).json();
  assert.equal(a.run.id, b.run.id);
  assert.equal(instances.size, 1);
  assert.equal((await invoke(start, 'POST', { input: { evidence: [] } }, options)).status, 409);
  const instance = instances.get(a.run.id);
  await executeCanvasWorkflow(env, instance.params, { do: async (...args) => args.at(-1)() }, loadAccountWorkflow);
  const url = '/'+id+'/runs/'+a.run.id;
  const result = await (await invoke(url, 'GET')).json();
  assert.equal(result.run.status, 'completed');
  assert.deepEqual(result.run.output, { message: 'done' });
  const analyzed = await (await invoke('/'+id+'/analyze', 'POST', {})).json();
  assert.equal(analyzed.history.total, 1);
  assert.equal(analyzed.history.byStatus.completed, 1);
  assert.equal((await invoke(url, 'GET', undefined, { account: 'acct_b' })).status, 404);
  assert.equal((await invoke(url+'/stop', 'POST', {})).status, 409);
});

test('schedule uses a future native wake; pause, resume and stop are provider controls', async t => {
  const { id, invoke, graph, instances } = fixture(t);
  const options = { key: 'schedule-request' };
  await invoke('', 'PUT', graph);
  await invoke('/'+id+'/publish', 'POST', { revision: 1 });
  const path = '/'+id+'/schedule';
  assert.equal((await invoke(path, 'POST', { at: '2000-01-01T00:00:00Z', input: { evidence: [] } }, options)).status, 400);
  const at = new Date(Date.now() + 60_000).toISOString();
  const result = await (await invoke(path, 'POST', { at, input: { evidence: [] } }, options)).json();
  const instance = instances.get(result.run.id);
  assert.equal(instance.params.scheduledAt, at);
  const url = '/'+id+'/runs/'+result.run.id;
  assert.equal((await (await invoke(url+'/pause', 'POST', {})).json()).run.status, 'paused');
  assert.equal((await (await invoke(url+'/resume', 'POST', {})).json()).run.status, 'running');
  assert.equal((await (await invoke(url+'/stop', 'POST', {})).json()).run.status, 'cancelled');
  assert.equal((await (await invoke(url, 'GET')).json()).run.status, 'cancelled');
});

test('invalid model output marks the run failed without returning model contents', async t => {
  const { id, invoke, graph, instances, env } = fixture(t);
  env.AGENTSAM_WAI.run = async () => ({ response: 'not-json' });
  await invoke('', 'PUT', graph);
  await invoke('/'+id+'/publish', 'POST', { revision: 1 });
  const response = await (await invoke('/'+id+'/start', 'POST', { input: { evidence: [] } }, { key: 'failure-request' })).json();
  const instance = instances.get(response.run.id);
  await assert.rejects(executeCanvasWorkflow(env, instance.params, { do: async (...args) => args.at(-1)() }, loadAccountWorkflow));
  const result = await (await invoke('/'+id+'/runs/'+response.run.id, 'GET')).json();
  assert.equal(result.run.status, 'failed');
  assert(!JSON.stringify(result).includes('not-json'));
});
