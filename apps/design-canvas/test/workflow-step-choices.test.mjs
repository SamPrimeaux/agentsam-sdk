import test from 'node:test';
import assert from 'node:assert/strict';
import { workflowStepChoices } from '../../../packages/agentsam-workbench/src/workflows/step-choices.ts';

test('email drafting is a plain-language step and never binds a send tool', () => {
  const choices = workflowStepChoices([], []);
  const draft = choices.find(s => s.label === 'Draft an email');
  assert.equal(draft.kind, 'agent');
  assert.equal(draft.bind, undefined);
  assert.match(draft.hint, /Does not send it/);
  assert.equal(choices.some(s => s.label === 'Send an email'), false);
});

test('the picker binds exactly what the host supplied and cannot select unavailable tools', () => {
  const steps = workflowStepChoices(
    [{ key:'project.read', label:'Read a project', ready:true }],
    [
      { id:'registered-tool', label:'Send an email', capabilityKey:'email.send', ready:true, requiresApproval:true },
      { id:'disconnected', label:'Send to Teams', capabilityKey:'teams.send', ready:false },
      { id:'orphan', label:'Publish publicly', ready:true },
    ],
  );
  const find = label => steps.find(s => s.label === label);
  assert.equal(find('Read a project').bind.resolutionMode, 'routed');
  assert.deepEqual(find('Send an email').bind, {
    resolutionMode:'pinned', capabilityKey:'email.send', pinnedToolId:'registered-tool', config:{ requires_approval:true },
  });
  assert.equal(find('Publish publicly').disabled, true);
  assert.equal(find('Send to Teams').disabled, true);
});
