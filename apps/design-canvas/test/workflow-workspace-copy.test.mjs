import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/WorkflowWorkspace.tsx', import.meta.url), 'utf8');
const runPanel = await readFile(new URL('../src/WorkflowRunPanel.tsx', import.meta.url), 'utf8');

test('workflow library shows real graph covers and saved drafts plus published workflows', () => {
  assert.match(source, /Workflow storage is unavailable/);
  assert.match(source, /import \{ WorkflowCover \}/);
  assert.match(source, /pt-wf-gallery/);
  assert.match(source, /lifecycle=all/);
  assert.match(source, /Published/);
  assert.match(source, /Create a draft/);
  assert.match(source, /canApprove=\{membership\?\.canManageGrants===true\}/);
  assert.match(runPanel, /pendingApproval/);
  assert.match(runPanel, />Approve</);
  assert.match(runPanel, />Reject</);
  assert.doesNotMatch(source, /Local workflow storage is unavailable|on this device/);
});


test('local workflow preview keeps editing in memory and disables live execution', () => {
  assert.match(source, /LOCAL PREVIEW/);
  assert.match(source, /if\(localPreview\)/);
  assert.match(source, /accountId:'local-preview'/);
  assert.match(source, /setDrafts\(current=>\[saved/);
  assert.match(runPanel, /if\(previewMode\) return/);
  assert.match(runPanel, /Publishing, scheduling, approvals and runtime controls remain disconnected/);
});


test('workflow editor delegates live validation and publishing to the canonical runtime', () => {
  assert.match(source, /import \{ WorkflowRunPanel, workflowCommand \}/);
  assert.match(source, /validationUsesSavedDraft: true/);
  assert.match(source, /validate: async \(saved\) =>/);
  assert.match(source, /saved\.id, 'analyze', \{\}/);
  assert.match(source, /activate: async \(next: WorkflowGraph\)/);
  assert.match(source, /saved\.id, 'publish', \{ revision: saved\.revision \}/);
  assert.match(source, /!localPreview/);
  assert.match(source, /onOpenRuns=\{\(\)=>/);
});
