import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

test('Agents and Subagents share the inline companion picker and live Side Stage', () => {
  const manifest = read('apps/local-studio/frontend/src/components/settings/localStudioSettingsManifest.ts');
  const page = read('apps/local-studio/frontend/src/components/settings/LocalStudioSettingsPage.tsx');
  const settings = read('packages/agentsam-settings/src/frontend/index.tsx');
  const identity = read('packages/agentsam-settings/src/frontend/agent-identity-surface.tsx');
  const stage = read('apps/local-studio/frontend/agentsam/CompanionStage.tsx');
  const catalog = read('apps/local-studio/frontend/agentsam/companions.ts');

  assert.match(manifest, /\{ id: "subagents", label: "Subagents" \}/);
  assert.doesNotMatch(manifest, /\{ id: "companions", label: "Companions" \}/);
  const directory = read('packages/agentsam-settings/src/frontend/agents/agent-directory.tsx');
  assert.match(settings, /<AgentsWorkspace snapshot=\{snapshot\}/);
  assert.match(directory, /onClick=\{\(\) => onOpen\(agent\)\}/);
  assert.match(directory, /New agent/);
  assert.match(manifest, /\{ id: "agents", label: "Agents" \}/);
  assert.match(identity, /agent-companion-picker/);
  assert.match(identity, /changeAppearance\(\{companionId:c.id,avatarDataUrl:null\}\)/);
  assert.doesNotMatch(page, /openCompanionStudio/);
  assert.match(stage, /streamingIds.includes\(chat.id\)/);
  assert.ok(stage.includes('motion.surface === chat?.id ? motion.state'));
  assert.match(stage, /href="\/admin\/settings\/agents"/);
  for (const file of ['avatar', 'geaux-idle', 'geaux-working']) {
    assert.ok(existsSync(resolve(root, `assets/brand/inneranimal-companions/v1/geaux/workstation/v4/${file}.png`)));
  }
  assert.ok(catalog.includes('src: states.communicating'));
  for (const id of ['architect','bella','bruneaux','coder','engineer','geaux','meaux','nyra','py','roux','toro']) {
    assert.ok(existsSync(resolve(root, `assets/brand/inneranimal-companions/v1/${id}/animations/${id}-communicating.png`)), `missing communicating artwork for ${id}`);
  }
});

test('welcome companion opens the existing four-tab stage and the New Tab keeps only purposeful controls', () => {
  const page=read('apps/local-studio/frontend/agentsam/AgentSamPage.tsx');
  const stage=read('apps/local-studio/frontend/agentsam/CompanionStage.tsx');
  const newTab=read('apps/local-studio/frontend/src/components/workbench/new-tab-stage.tsx');
  const approval=read('apps/local-studio/frontend/src/components/workbench/code-approval-menu.tsx');
  assert.match(page, /<button type="button" className="agentsam-work-welcome-art"[\s\S]*?onClick=\{toggleCompanionStage\}/);
  assert.match(page, /state\.openSideTab\('companion'\)/);
  assert.ok(stage.includes("[['Activity', List], ['Approvals', ShieldCheck], ['Identity', Fingerprint], ['Mail', Mail]]"));
  assert.match(stage, /<CodeApprovalMenu inline \/>/);
  assert.match(stage, /<CompanionIdentityCards \/>/);
  assert.ok(stage.includes("import { CompanionMail } from './CompanionMail';"));
  assert.ok(read('apps/local-studio/frontend/agentsam/CompanionMail.tsx').includes('/api/mail/threads?addressId='));
  assert.ok(approval.includes('setItems(inline ? approvalBody : approvalBody.filter'));
  assert.ok(approval.includes('if (inline) return panel'));
  assert.doesNotMatch(newTab, /START_CHIPS|Start something, open a tool/);
  assert.match(newTab, /<NewTabWidgets/);
  assert.match(newTab, /aria-label="Customize workspace"/);
});
