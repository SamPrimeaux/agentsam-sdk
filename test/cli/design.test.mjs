import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveAccountSession } from '../../src/lib/account-session.js';
import { runDesign } from '../../src/commands/design.js';
import { createDesignClient } from '../../src/design/client.js';
import { studioRequest } from '../../src/remote-control/studio-client.js';
import { handleCanvasRequest, blankCanvasDocument } from '../../apps/local-studio/backend/worker/work-canvas.js';
import { handleSamSketchSceneRequest } from '../../apps/local-studio/backend/worker/work-samsketch-scenes.js';
import { canvasStorageFixture } from '../../apps/local-studio/backend/worker/test/canvas-storage-fixture.mjs';

const canvasId = 'canvas_aaaaaaaaaaaa';
const sceneId = 'sketch_bbbbbbbbbbbb';
const hash = 'a'.repeat(64);
const getPayload = { ok: true, canvas: { id: canvasId, name: 'Slides', revision: 2, contentHash: hash, creativeType: 'slides' }, document: { provenance: { projectId: 'p1' } } };

test('CLI and GUI read the same saved Canvas document through the existing Worker handler', async t => {
  const fixture = canvasStorageFixture(); t.after(fixture.close);
  const origin = 'https://studio.test';
  const document = { ...blankCanvasDocument(), name: 'Design brief', provenance: { projectId: 'project_1' } };
  const scopes = { owner_a: { accountId: 'account_a', accountRole: 'owner' }, owner_b: { accountId: 'account_b', accountRole: 'owner' } };
  const write = await handleCanvasRequest(new Request(origin + '/api/work/canvases', {
    method: 'POST', body: JSON.stringify({ id: canvasId, document }),
  }), fixture.env, 'owner_a', scopes.owner_a);
  assert.equal(write.status, 201);
  const saved = await write.json();
  const sceneDocument = { version: 1, name: 'Working scene', brand: 'agentsam', chapter: 0, items: [] };
  const sceneWrite = await handleSamSketchSceneRequest(new Request(origin + '/api/work/samsketch/scenes', {
    method: 'POST', body: JSON.stringify({ id: sceneId, document: sceneDocument }),
  }), fixture.env, 'owner_a');
  assert.equal(sceneWrite.status, 201);
  const sceneSaved = await sceneWrite.json();
  const fetchImpl = (url, init) => {
    const request = new Request(url, init);
    // Stand-in for the Worker's verified auth boundary; storage predicates are real SQLite.
    const owner = request.headers.get('authorization')?.replace('Bearer ', '');
    return url.pathname.startsWith('/api/work/canvases')
      ? handleCanvasRequest(request, fixture.env, owner, scopes[owner])
      : handleSamSketchSceneRequest(request, fixture.env, owner);
  };
  const clientRequest = owner => path => studioRequest(path, {
    fetchImpl, authorityLoader: async () => ({ session: { host_origin: origin }, value: owner }),
  });
  let out = '';
  const options = { request: clientRequest('owner_a'), write: chunk => { out += chunk; } };
  assert.equal(await runDesign(['list', '--json'], options), 0);
  assert.deepEqual(JSON.parse(out).map(x => x.resource.id).sort(), [canvasId, sceneId]);
  out = '';
  assert.equal(await runDesign(['list', '--kind', 'samsketch-v1', '--json'], options), 0);
  assert.deepEqual(JSON.parse(out).map(x => x.resource.id), [sceneId]);
  out = '';
  assert.equal(await runDesign(['get', sceneId, '--json'], options), 0);
  assert.deepEqual(JSON.parse(out), { source: 'scene', kind: 'samsketch-v1', resource: sceneSaved.scene, document: sceneDocument });
  out = '';
  assert.equal(await runDesign(['get', canvasId, '--revision', '1', '--json', '--expect-hash', saved.canvas.contentHash], options), 0);
  assert.deepEqual(JSON.parse(out), { source: 'canvas', kind: 'canvas', resource: saved.canvas, document });
  out = '';
  assert.equal(await runDesign(['get', canvasId], options), 0);
  assert.match(out, /Linked Work project: project_1/);
  const client = createDesignClient({ request: clientRequest('owner_b') });
  assert.deepEqual(await client.list(), []);
  await assert.rejects(client.get({ id: canvasId }), { status: 404 });
  await assert.rejects(client.get({ id: sceneId }), { status: 404 });
  await assert.rejects(client.history(canvasId), { status: 404 });
});

test('typed lookup stays in its own store and does not guess formats or revisions', async () => {
  const paths = [];
  const client = createDesignClient({ request: async path => {
    paths.push(path);
    if (path.includes('/scenes/')) return { ok: true, scene: { id: sceneId, revision: 3 }, document: { format: 'iamscene', formatVersion: '1.0.0' } };
    return getPayload;
  } });
  await assert.rejects(client.get({ id: 'cad-project-1' }), /local CAD/);
  await assert.rejects(client.get({ id: sceneId, revision: 1 }), /current saved scene/);
  await assert.rejects(client.history(sceneId), /does not expose revision history/);
  assert.deepEqual(paths, []);
  const scene = await client.get({ id: sceneId });
  assert.equal(scene.kind, 'iamscene');
  assert.equal(scene.document.formatVersion, '1.0.0');
  await assert.rejects(client.get({ id: canvasId, revision: 1 }), /did not return the requested design revision/);
  await assert.rejects(client.get({ id: canvasId, expectedContentHash: 'b'.repeat(64) }), /did not match/);
  assert.deepEqual(paths, [
    '/api/work/samsketch/scenes/' + sceneId,
    '/api/work/canvases/' + canvasId + '?revision=1',
    '/api/work/canvases/' + canvasId,
  ]);
});

test('CLI reports structured usage errors before making a request', async () => {
  let err = '';
  assert.equal(await runDesign(['get', canvasId, '--revision', '01'], {
    error: text => { err += text; },
    request() { assert.fail('unexpected request'); },
  }), 2);
  assert.match(err, /positive integer/);
  assert.equal(await runDesign(['unknown'], { error: text => { err += text; } }), 2);
  assert.match(err, /Unknown design command/);
  assert.equal(await runDesign(['get'], { error: text => { err += text; } }), 2);
  assert.match(err, /design --help/);
});


test('Local Studio requests use the logged-in session when a platform API key is also set', async t => {
  const home = await mkdtemp(join(tmpdir(), 'agentsam-design-auth-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const origin = 'https://studio.test';
  saveAccountSession({ host_origin: origin, access_token: 'local-test-session' }, { home });
  const payload = await studioRequest('/api/work/canvases', {
    home, env: { AGENTSAM_API_KEY: 'aak_' + 'a'.repeat(40) },
    fetchImpl: async (url, init) => {
      assert.equal(url.origin, origin);
      assert.equal(init.headers.authorization, 'Bearer local-test-session');
      return Response.json({ ok: true, canvases: [] });
    },
  });
  assert.deepEqual(payload.canvases, []);
});
