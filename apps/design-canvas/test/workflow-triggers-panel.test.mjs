import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const panel = await readFile(new URL('../src/WorkflowTriggersPanel.tsx', import.meta.url), 'utf8');
const workspace = await readFile(new URL('../src/WorkflowWorkspace.tsx', import.meta.url), 'utf8');
const stage = await readFile(new URL('../../local-studio/frontend/src/components/workbench/creative-workspace-stage.tsx', import.meta.url), 'utf8');

test('workflow trigger controls expose only the event types implemented by the existing hook runtime', () => {
  assert.match(panel, /workflow\.started/);
  assert.match(panel, /workflow\.completed/);
  assert.match(panel, /workflow\.failed/);
  assert.match(panel, /handlerType:'workflow'/);
  assert.match(panel, /workflowId:graph\.id/);
  assert.match(panel, /does not filter by a specific source workflow/);
  assert.match(panel, /previewMode/);
  assert.match(workspace, /<WorkflowTriggersPanel/);
  assert.match(workspace, /onOpenTriggers/);
});

test('local preview deep link selects the workflow editor without writing to the live workflow API', () => {
  assert.match(stage, /workflowPreview/);
  assert.match(stage, /view = workflowPreviewParam \? "workflows" : params\.get\("view"\)/);
  assert.match(workspace, /if\(localPreview\)[\s\S]*?return saved/);
});

test('Stripe triggers come from the server event catalog and payment templates name real events', async () => {
  const templates = await readFile(new URL('../src/payment-workflows.ts', import.meta.url), 'utf8');
  // Read as text: one app must not import another.
  const server = await readFile(new URL('../../local-studio/backend/worker/studio-hook-events.js', import.meta.url), 'utf8');
  const list = server.match(/STRIPE_HOOK_EVENTS = Object\.freeze\(\[([\s\S]*?)\]\);/)[1];
  const catalog = new Set([...list.matchAll(/\['([a-z_.]+)',/g)].map(match => 'stripe.' + match[1]));
  const suggested = [...templates.matchAll(/triggerEvent:'([^']+)'/g)].map(match => match[1]);
  assert.equal(suggested.length, 3);
  for (const event of suggested) assert.ok(catalog.has(event), event);
  assert.match(panel, /startsWith\('stripe\.'\)/);
  assert.doesNotMatch(panel, /'stripe\.[a-z]/);
});
