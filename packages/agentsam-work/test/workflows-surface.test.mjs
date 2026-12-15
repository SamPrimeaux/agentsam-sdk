import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Work package exports the host-driven workflow library surface', async () => {
  const source = await readFile(new URL('../dist/frontend/index.js', import.meta.url), 'utf8');
  assert.match(source, /WorkflowsSurface/);
});

test('workflow library surface does not define routes, fetch, or fixture records', async () => {
  const source = await readFile(new URL('../src/frontend/surfaces/WorkflowsSurface.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /fetch\s*\(/);
  assert.doesNotMatch(source, /href\s*=/);
  assert.doesNotMatch(source, /\/api\//);
  assert.doesNotMatch(source, /fixture|mockWorkflow|sampleWorkflow/i);
  assert.match(source, /onOpen\?/);
  assert.match(source, /onRun\?/);
});

test('WorkProduct mounts workflows through the existing Work surface and host callbacks', async () => {
  const product = await readFile(new URL('../src/frontend/WorkProduct.tsx', import.meta.url), 'utf8');
  const shell = await readFile(new URL('../src/frontend/WorkShell.tsx', import.meta.url), 'utf8');
  const contracts = await readFile(new URL('../src/contracts/index.ts', import.meta.url), 'utf8');
  assert.match(product, /surface === "workflows"/);
  assert.match(product, /items=\{snapshot\.workflows \?\? \[\]\}/);
  assert.match(product, /host\.createWorkflowDraft/);
  assert.match(product, /host\.openWorkflow/);
  assert.match(product, /host\.runWorkflow/);
  assert.match(shell, /workflows: Workflow/);
  assert.match(shell, /surface === "workflows"\) return "workflows"/);
  assert.match(contracts, /\| "workflows"/);
  assert.match(contracts, /workflows\?: WorkWorkflowSummary\[\]/);
  assert.doesNotMatch(product, /"\/workflows"|`\/workflows/);
});

test('project detail owns a first-class workflow tab and mounts the reusable canvas', async () => {
  const detail = await readFile(new URL('../src/frontend/surfaces/ProjectDetailSurface.tsx', import.meta.url), 'utf8');
  const panel = await readFile(new URL('../src/frontend/surfaces/ProjectWorkflowsPanel.tsx', import.meta.url), 'utf8');
  const contracts = await readFile(new URL('../src/contracts/index.ts', import.meta.url), 'utf8');
  const graphTypes = await readFile(new URL('../../agentsam-workbench/src/workflows/types.ts', import.meta.url), 'utf8');
  assert.match(detail, /setTab\("workflows"\)\}>Workflows/);
  assert.match(detail, /setTab\("files"\)\}>Files/);
  assert.match(detail, /<ArtifactsSurface[\s\S]*title=\{project\.name \+ " · Files"\}/);
  assert.match(detail, /<ProjectTimelineCalendar/);
  assert.match(detail, /<ProjectWorkflowsPanel project=\{project\} host=\{chatHost\?\.workflowProjects\}/);
  assert.match(panel, /<WorkflowStudio/);
  assert.match(panel, /host\.list\(project\.id, accountId\)/);
  assert.match(panel, /host\.create\(project\.id, accountId, project\.name\)/);
  assert.match(panel, /host\.load\(item\.id, project\.id, accountId\)/);
  assert.match(panel, /host\.editor\(accountId\)/);
  assert.match(panel, /host\.run\(graph, accountId\)/);
  assert.match(panel, /Execution boundary/);
  assert.match(contracts, /workflowProjects\?: WorkflowProjectHost/);
  assert.match(graphTypes, /projectId\?: string \| null/);
});

test('project workflow panel never opens a project workflow without verified account ownership', async () => {
  const panel = await readFile(new URL('../src/frontend/surfaces/ProjectWorkflowsPanel.tsx', import.meta.url), 'utf8');
  const api = await readFile(new URL('../../../apps/local-studio/backend/worker/work-workflows.js', import.meta.url), 'utf8');
  assert.match(panel, /if \(!accountId\)/);
  assert.match(panel, /verified account owner/);
  assert.match(api, /getAccountProject\(db, accountId, projectId\)/);
  assert.match(api, /project not found in this account/i);
});


test('project workflow canvas receives live action catalogs, durable run receipts and approval controls', async () => {
  const panel = await readFile(new URL('../src/frontend/surfaces/ProjectWorkflowsPanel.tsx', import.meta.url), 'utf8');
  const host = await readFile(new URL('../../../apps/local-studio/frontend/src/components/work/LocalStudioWorkPage.tsx', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../../agentsam-workbench/src/workflows/WorkflowStudio.tsx', import.meta.url), 'utf8');
  assert.match(panel, /capabilities=\{actionCatalog\.capabilities\}/);
  assert.match(panel, /tools=\{actionCatalog\.tools\}/);
  assert.match(panel, /canRun=\{actionCatalog\.permissions\?\.canRun === true\}/);
  assert.match(panel, /getRun: base\.getRun/);
  assert.match(panel, /controlRun: base\.controlRun/);
  assert.match(panel, /decideApproval: base\.decideApproval/);
  assert.match(panel, /actionCatalog\.permissions\?\.canApprove/);
  assert.match(panel, /actionCatalog\.permissions\?\.canEdit/);
  assert.match(host, /canEdit: result\.permissions\?\.canEdit === true/);
  assert.match(host, /canRun: result\.permissions\?\.canRun === true/);
  assert.match(host, /canApprove: result\.permissions\?\.canApprove === true/);
  assert.match(studio, /host\?\.getRun/);
  assert.match(studio, /host\?\.controlRun/);
  assert.match(studio, /host\?\.decideApproval/);
  assert.match(studio, /pendingApproval/);
});
