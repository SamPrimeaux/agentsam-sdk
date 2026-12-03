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
