import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CREATION_SKILL_LABELS, creationPrompt, formatCreationSkill, LEGACY_PLUGIN_CREATOR_DRAFT,
  readCreationSkill, restoreCreationDrafts, workflowCreationSkill,
} from '../frontend/src/lib/work/creation-skill.ts';

const source = path => readFileSync(new URL('../frontend/' + path, import.meta.url), 'utf8');

test('creator shortcuts separate the editable text from the actual guidance', () => {
  const plugin = { kind: 'plugin' };
  const workflow = workflowCreationSkill(null, null, 'create');
  assert.equal(CREATION_SKILL_LABELS.plugin, 'Plugin Creator');
  assert.equal(CREATION_SKILL_LABELS.workflow, 'Workflow Creator');
  assert.equal(creationPrompt(plugin), 'Help me create a plugin');
  assert.equal(creationPrompt(workflow), 'Help me create a workflow');
  assert.match(formatCreationSkill(plugin), /manifest.*OAuth scopes/);
  assert.match(formatCreationSkill(workflow), /trigger.*publish, schedule, run/);
  assert.equal(formatCreationSkill(undefined), '');
});

test('workflow preview keeps the reference out of the draft and preserves review-only intent', () => {
  const skill = workflowCreationSkill('Brand assets', 'Source A\nReview with owner', 'preview');
  assert.equal(creationPrompt(skill), 'Help me preview this workflow');
  assert.doesNotMatch(creationPrompt(skill), /Source A|Brand assets/);
  assert.match(formatCreationSkill(skill), /read-only preview/);
  assert.match(formatCreationSkill(skill), /Brand assets.*Source A/);
  assert.match(formatCreationSkill(skill), /not a permission grant/);
  assert.equal(workflowCreationSkill('  x  ', 'x'.repeat(7000), 'preview').brief.length, 6000);
  assert.equal(readCreationSkill({ kind: 'powerful', instructions: 'arbitrary setup' }), undefined);
});

test('upgrade cleans up the exact old starter without changing user edits or other drafts', () => {
  const before = {
    old: LEGACY_PLUGIN_CREATOR_DRAFT,
    edited: 'User text: ' + LEGACY_PLUGIN_CREATOR_DRAFT,
    other: 'Finish my notes',
    workflow: 'Help me create a workflow',
  };
  const result = restoreCreationDrafts(before, { workflow: { kind: 'workflow', intent: 'create' }, invalid: { kind: 'unknown' } });
  assert.deepEqual(result.drafts, { ...before, old: 'Help me create a plugin' });
  assert.deepEqual(result.draftCreationSkills, { old: { kind: 'plugin' }, workflow: { kind: 'workflow', intent: 'create' } });
});

test('both workflow handoffs and Settings use the shared composer state, not literal pasted prompts', () => {
  const settings = source('src/components/settings/localStudioSettingsHost.ts');
  const shell = source('agentsam/AgentSamShell.tsx');
  const hostedCanvas = source('src/components/workbench/creative-workspace-stage.tsx');
  const composer = source('src/components/workbench/composer.tsx');
  const store = source('src/lib/work/store.ts');
  assert.match(settings, /state\.setCreationDraft\(chatId, \{ kind: "plugin" \}\)/);
  assert.doesNotMatch(settings, /Help me build the AgentSam Plugin Creator/);
  for (const entry of [shell, hostedCanvas]) assert.match(entry, /setCreationDraft\(id, workflowCreationSkill\(/);
  assert.match(composer, /data-composer-skill=\{creationSkill.kind\}/);
  assert.match(composer, /onClick=\{\(\) => removeCreationSkill\(targetId\)\}/);
  assert.match(composer, /<AgentComposer\s+value=\{value\}/);
  assert.match(store, /content: draft\.slice\(0, 12000\)/);
  assert.match(store, /m\.content \+ formatCreationSkill\(m\.metadata\?\.creationSkill\)/);
  assert.equal((store.match(/queuedCreationSkill: next\.creationSkill/g) || []).length, 2);
});


test('plugin guidance gates package readiness on real, authorized verification', () => {
  const guidance = formatCreationSkill({ kind: 'plugin' });
  const stages = ['Preflight and brief', 'plugin.create', 'plugin.validate', 'plugin.test',
    'plugin.package', 'plugin.install', 'plugin.inspect', 'plugin.verify', 'plugin.publish'];
  const positions = stages.map(stage => guidance.indexOf(stage));
  assert.ok(positions.every((position, index) => position >= 0 && (index === 0 || position > positions[index - 1])));
  assert.match(guidance, /stage name is not a callable tool/);
  assert.match(guidance, /installed tools.*account permissions.*authorized providers/);
  assert.match(guidance, /trigger, configuration, typed inputs and outputs/);
  assert.match(guidance, /Confirm the brief before generating code/);
  assert.match(guidance, /denied access, cross-account isolation/);
  assert.match(guidance, /real authorized invocation.*Mock tests are not live proof/);
  assert.match(guidance, /inventory and digest/);
  assert.match(guidance, /host's verification receipts/);
  assert.match(guidance, /Do not mark ready without runtime evidence/);
  assert.match(guidance, /without explicit approval.*exact version and audience/);
  assert.equal(creationPrompt({ kind: 'plugin' }), 'Help me create a plugin');
});
