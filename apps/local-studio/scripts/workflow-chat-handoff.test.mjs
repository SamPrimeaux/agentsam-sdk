import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const canvas = readFileSync(new URL('../../design-canvas/src/main.tsx', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../frontend/agentsam/AgentSamShell.tsx', import.meta.url), 'utf8');

test('Design Canvas and AgentSam share the same workflow chat handoff contract', () => {
  assert.match(canvas, /target\.searchParams\.set\('workflowChat',\s*nonce\)/);
  assert.match(canvas, /sessionStorage\.setItem\('agentsam:workflow-chat:'\s*\+\s*nonce,\s*JSON\.stringify\(\{\s*title,\s*comment,\s*intent\s*\}\)\)/);
  assert.match(shell, /const \{\s*title,\s*comment\s*\} = JSON\.parse\(raw\)/);
  assert.match(shell, /work\.setDraft\(id,\s*\[previousDraft,\s*'Workflow: '/);
  assert.doesNotMatch(shell, /workflowCreationSkill|setCreationDraft/);
});
